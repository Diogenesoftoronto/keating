//! How a quiz or an exam goes, from the first question to handing in: what the
//! web app keeps inside `Quiz` in `web/src/keating/openui/shared-renderer.tsx`
//! and in `web/src/components/exam`. All times are in milliseconds, from any
//! clock that never goes back, and for an exam from the clock on the wall.

use std::{collections::BTreeMap, sync::Arc};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::action::{Deed, QuizAnswer, QuizResult, QuizTiming};
use crate::{
    document::{Quiz, citation::encoded},
    json,
    question::{Answer, Draft, Grade, Outcome, Question, Response, result_id},
    text,
};

/// Without a clock, a check of what one remembers is none. A tutor can set
/// another time, or none, for a quiz and for each question.
const QUESTION_SECONDS: f64 = 120.0;
const EXAM_SECONDS: u64 = 30 * 60;

/// How long each question was on the screen. Looking over the answers counts for the whole only.
#[derive(Debug, Clone, PartialEq)]
struct Clock {
    started_at: u64,
    /// The question on the screen, and since when.
    open: Option<(String, u64)>,
    spent: BTreeMap<String, u64>,
}

impl Clock {
    fn visit(&mut self, question: Option<&str>, now: u64) {
        if self.open.as_ref().map(|(id, _)| id.as_str()) == question {
            return;
        }
        if let Some((id, since)) = self.open.take() {
            *self.spent.entry(id).or_default() += now.saturating_sub(since);
        }
        self.open = question.map(|id| (id.to_owned(), now));
    }

    fn spent_on(&self, question: &str, now: u64) -> u64 {
        let running =
            self.open.as_ref().filter(|(id, _)| id == question).map_or(0, |(_, since)| now.saturating_sub(*since));
        self.spent.get(question).copied().unwrap_or(0) + running
    }

    fn has_seen(&self, question: &str) -> bool {
        self.spent.contains_key(question) || self.open.as_ref().is_some_and(|(id, _)| id == question)
    }

    fn timing(&self, now: u64) -> QuizTiming {
        let mut closed = self.clone();
        closed.visit(None, now);
        QuizTiming { total_ms: now.saturating_sub(self.started_at), per_question_ms: closed.spent }
    }
}

/// A quiz while the learner works on it: one question after the other, then a look at all of them.
#[derive(Debug, Clone, PartialEq)]
pub struct QuizRun {
    quiz: Arc<Quiz>,
    drafts: Vec<Draft>,
    clock: Clock,
    place: usize,
    is_reviewing: bool,
    skipped: Vec<String>,
    flagged: Vec<String>,
    timed_out: Vec<String>,
}

impl Quiz {
    /// Seconds for the question at this place, or nothing when there is no limit.
    pub fn seconds_for(&self, place: usize) -> Option<f64> {
        let own = self.questions.get(place)?.time_limit.map(|seconds| seconds as f64);
        Some(own.or(self.time_limit).unwrap_or(QUESTION_SECONDS)).filter(|seconds| *seconds > 0.0)
    }

    /// Seconds for the whole exam.
    pub fn exam_seconds(&self) -> u64 {
        self.exam_time_limit.unwrap_or(EXAM_SECONDS)
    }
}

impl QuizRun {
    pub fn new(quiz: Arc<Quiz>, now: u64) -> Self {
        let mut clock = Clock { started_at: now, open: None, spent: BTreeMap::new() };
        clock.visit(quiz.questions.first().map(|question| question.id.as_str()), now);
        Self {
            drafts: quiz.questions.iter().map(Draft::new).collect(),
            quiz,
            clock,
            place: 0,
            is_reviewing: false,
            skipped: vec![],
            flagged: vec![],
            timed_out: vec![],
        }
    }

    pub fn quiz(&self) -> &Arc<Quiz> {
        &self.quiz
    }

    pub fn place(&self) -> usize {
        self.place
    }

    /// Whether all answers are shown, before they are handed in.
    pub fn is_reviewing(&self) -> bool {
        self.is_reviewing
    }

    pub fn question(&self) -> Option<&Question> {
        self.quiz.questions.get(self.place)
    }

    pub fn draft(&self, place: usize) -> &Draft {
        &self.drafts[place]
    }

    /// Changes the answer to the question on the screen. A skipped question that has an answer now is no longer skipped.
    pub fn edit(&mut self, change: impl FnOnce(&Question, &mut Draft)) {
        if let Some(question) = self.quiz.questions.get(self.place) {
            let draft = &mut self.drafts[self.place];
            change(question, draft);
            if draft.is_ready(question) {
                self.skipped.retain(|id| *id != question.id);
            }
        }
    }

    /// Whether a question has a whole answer. Rows to put in order are one as they stand, once the learner has seen them.
    pub fn is_ready(&self, place: usize) -> bool {
        self.quiz
            .questions
            .get(place)
            .is_some_and(|question| self.clock.has_seen(&question.id) && self.drafts[place].is_ready(question))
    }

    fn has(ids: &[String], question: Option<&Question>) -> bool {
        question.is_some_and(|question| ids.contains(&question.id))
    }

    pub fn is_skipped(&self, place: usize) -> bool {
        Self::has(&self.skipped, self.quiz.questions.get(place))
    }

    pub fn is_flagged(&self, place: usize) -> bool {
        Self::has(&self.flagged, self.quiz.questions.get(place))
    }

    pub fn has_run_out(&self, place: usize) -> bool {
        Self::has(&self.timed_out, self.quiz.questions.get(place))
    }

    /// Marks the question to be looked at again, or takes the mark away.
    pub fn flag(&mut self) {
        let Some(question) = self.quiz.questions.get(self.place) else { return };
        if self.flagged.contains(&question.id) {
            self.flagged.retain(|id| *id != question.id);
        } else {
            self.flagged.push(question.id.clone());
        }
    }

    /// Whole seconds left for this question, or nothing when it has no limit or its time is over.
    pub fn seconds_left(&self, now: u64) -> Option<u64> {
        let (question, limit) = (self.question()?, self.quiz.seconds_for(self.place)?);
        if self.is_reviewing || self.has_run_out(self.place) {
            return None;
        }
        let left = limit - self.clock.spent_on(&question.id, now) as f64 / 1000.0;
        Some(left.ceil().max(0.0) as u64)
    }

    /// Ends the visit to the question on the screen. When its time is over, the
    /// question is charged with its limit and not with a slow clock.
    fn leave(&mut self, now: u64) {
        let expired = self.question().zip(self.quiz.seconds_for(self.place)).and_then(|(question, limit)| {
            let limit = (limit * 1000.0) as u64;
            let late = self.clock.spent_on(&question.id, now).checked_sub(limit)?;
            (!self.timed_out.contains(&question.id)).then(|| (question.id.clone(), now.saturating_sub(late)))
        });
        match expired {
            Some((id, ended_at)) => {
                self.timed_out.push(id);
                self.clock.visit(None, ended_at);
            }
            None => self.clock.visit(None, now),
        }
    }

    pub fn go_to(&mut self, place: usize, now: u64) {
        self.leave(now);
        self.place = place.min(self.quiz.questions.len().saturating_sub(1));
        self.is_reviewing = false;
        self.clock.visit(self.quiz.questions.get(self.place).map(|question| question.id.as_str()), now);
    }

    /// Goes to the next question, and after the last one to the review. A
    /// question whose time is over ends like this too; what is answered is kept.
    pub fn next(&mut self, now: u64) {
        if self.place + 1 < self.quiz.questions.len() {
            self.go_to(self.place + 1, now);
        } else {
            self.leave(now);
            self.is_reviewing = true;
        }
    }

    pub fn skip(&mut self, now: u64) {
        if let Some(id) = self.question().map(|question| &question.id).filter(|id| !self.skipped.contains(id)) {
            self.skipped.push(id.clone());
        }
        self.next(now);
    }

    /// How many questions are answered or skipped.
    pub fn settled(&self) -> usize {
        (0..self.quiz.questions.len()).filter(|place| self.is_ready(*place) || self.is_skipped(*place)).count()
    }

    pub fn can_be_handed_in(&self) -> bool {
        self.settled() == self.quiz.questions.len()
    }

    /// Whether anything would be lost if the quiz were closed now.
    pub fn is_touched(&self) -> bool {
        self.quiz.questions.iter().zip(&self.drafts).any(|(question, draft)| draft.is_touched(question))
    }

    /// The deed that hands the quiz in. Keep it when it could not be saved, so that a second try is the same deed.
    pub fn result(&self, document_id: &str, now: u64) -> Deed {
        Deed::CompleteQuiz(QuizResult::new(
            document_id,
            &self.quiz,
            self.quiz.questions.iter().zip(&self.drafts).map(|(question, draft)| draft.answer(question)),
            self.skipped.clone(),
            self.flagged.clone(),
            self.timed_out.clone(),
            self.clock.timing(now),
        ))
    }
}

impl QuizResult {
    /// A quiz as it is handed in, from one answer for each question. The answer to
    /// a skipped question is left out: the contract refuses a quiz that has one.
    pub fn new(
        document_id: &str,
        quiz: &Quiz,
        answers: impl IntoIterator<Item = Answer>,
        skipped: Vec<String>,
        flagged: Vec<String>,
        timed_out: Vec<String>,
        timing: QuizTiming,
    ) -> Self {
        let mut result = Self {
            result_id: result_id(document_id, &quiz.id),
            answers: vec![],
            score: 0.0,
            partial_credit_points: 0.0,
            partial_credits: BTreeMap::new(),
            timing,
            flagged_question_ids: flagged,
            pending_grade_question_ids: vec![],
            skipped_question_ids: skipped,
            timed_out_question_ids: Some(timed_out).filter(|ids| !ids.is_empty()),
            exam_timed_out: None,
        };
        for (question, answer) in quiz.questions.iter().zip(answers) {
            let is_skipped = result.skipped_question_ids.contains(&question.id);
            let answer = if is_skipped { String::new() } else { answer.saved() };
            match question.saved_credit(&answer) {
                Some(credit) => _ = result.partial_credits.insert(question.id.clone(), credit),
                None if is_skipped => {}
                None => result.pending_grade_question_ids.push(question.id.clone()),
            }
            if !is_skipped {
                result.answers.push(QuizAnswer { question_id: question.id.clone(), answer });
            }
        }
        result.score = result.partial_credits.values().filter(|credit| **credit == 1.0).count() as f64;
        result.partial_credit_points = result.partial_credits.values().sum();
        result
    }

    /// What became of a question, with the grades that the tutor has given since.
    pub fn outcome(&self, question: &Question, grades: &[Grade]) -> Outcome {
        let answer = self.answers.iter().find(|answer| answer.question_id == question.id);
        let is_skipped = self.skipped_question_ids.contains(&question.id);
        Outcome::of(question, answer.map(|answer| answer.answer.as_str()), is_skipped, grades)
    }

    /// Whether a question is worth another look: marked, skipped, or not right.
    pub fn is_worth_a_look(&self, question: &Question, grades: &[Grade]) -> bool {
        use crate::question::Verdict::Correct;
        self.flagged_question_ids.contains(&question.id)
            || match self.outcome(question, grades) {
                Outcome::Skipped => true,
                Outcome::Checked { is_correct } => !is_correct,
                Outcome::Graded { verdict, .. } => verdict != Correct,
                Outcome::Unanswered | Outcome::Pending => false,
            }
    }

    /// Whether an answer took at most a quarter of its time. That says nothing about whether it is right.
    pub fn was_quick(&self, quiz: &Quiz, place: usize) -> bool {
        let Some(question) = quiz.questions.get(place) else { return false };
        let id = &question.id;
        let is_answered =
            self.answers.iter().any(|answer| answer.question_id == *id && !text::is_blank(&answer.answer));
        let has_run_out = self.timed_out_question_ids.as_ref().is_some_and(|ids| ids.contains(id));
        let spent = self.timing.per_question_ms.get(id).zip(quiz.seconds_for(place));
        is_answered
            && !has_run_out
            && !self.skipped_question_ids.contains(id)
            && spent.is_some_and(|(millis, limit)| *millis as f64 <= limit * 1000.0 * 0.25)
    }
}

/// An exam while the learner works on it. It has one time limit for all
/// questions, goes on while the app is closed, and shows no grade before the end.
#[derive(Debug, Clone, PartialEq)]
pub struct ExamRun {
    quiz: Arc<Quiz>,
    clock: ExamClock,
    pub place: usize,
    pub is_reviewing: bool,
    drafts: Vec<Draft>,
    flagged: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExamClock {
    started_at: u64,
    deadline_at: u64,
    entered_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_question_id: Option<String>,
    per_question_ms: BTreeMap<String, u64>,
}

impl ExamClock {
    fn has_seen(&self, question: &str) -> bool {
        self.per_question_ms.contains_key(question) || self.active_question_id.as_deref() == Some(question)
    }

    fn visit(&mut self, question: Option<&str>, now: u64) {
        let now = now.min(self.deadline_at).max(self.entered_at);
        if let Some(id) = self.active_question_id.take() {
            *self.per_question_ms.entry(id).or_default() += now - self.entered_at;
        }
        self.entered_at = now;
        self.active_question_id = question.map(ToOwned::to_owned);
    }
}

/// Under which name an unfinished exam is kept.
pub fn exam_key(document_id: &str, node_id: &str) -> String {
    format!("keating:exam:{}:{}", encoded(document_id), encoded(node_id))
}

impl ExamRun {
    /// Starts the clock. `now` is the time on the wall.
    pub fn new(quiz: Arc<Quiz>, now: u64) -> Self {
        let clock = ExamClock {
            started_at: now,
            deadline_at: now + quiz.exam_seconds() * 1000,
            entered_at: now,
            active_question_id: quiz.questions.first().map(|question| question.id.clone()),
            per_question_ms: BTreeMap::new(),
        };
        Self {
            clock,
            place: 0,
            is_reviewing: false,
            drafts: quiz.questions.iter().map(Draft::new).collect(),
            flagged: vec![],
            quiz,
        }
    }

    pub fn quiz(&self) -> &Arc<Quiz> {
        &self.quiz
    }

    pub fn question(&self) -> Option<&Question> {
        self.quiz.questions.get(self.place)
    }

    pub fn draft(&self, place: usize) -> &Draft {
        &self.drafts[place]
    }

    pub fn millis_left(&self, now: u64) -> u64 {
        self.clock.deadline_at.saturating_sub(now)
    }

    /// Changes the answer to the question on the screen, while there is time.
    pub fn edit(&mut self, now: u64, change: impl FnOnce(&Question, &mut Draft)) {
        if let Some(question) = self.quiz.questions.get(self.place).filter(|_| self.millis_left(now) > 0) {
            change(question, &mut self.drafts[self.place]);
        }
    }

    /// The answer to a question that the learner has seen. Rows to put in order are one as they stand.
    fn given(&self, place: usize) -> Option<Answer> {
        let question = self.quiz.questions.get(place).filter(|question| self.clock.has_seen(&question.id))?;
        Some(self.drafts[place].answer(question)).filter(Answer::is_given)
    }

    /// Whether a question has a whole answer.
    pub fn is_ready(&self, place: usize) -> bool {
        self.given(place).is_some() && self.drafts[place].is_ready(&self.quiz.questions[place])
    }

    /// Whether a question has any answer, also one that is not whole.
    pub fn is_begun(&self, place: usize) -> bool {
        self.given(place).is_some()
    }

    pub fn answered(&self) -> usize {
        (0..self.quiz.questions.len()).filter(|place| self.is_ready(*place)).count()
    }

    pub fn is_flagged(&self, place: usize) -> bool {
        self.quiz.questions.get(place).is_some_and(|question| self.flagged.contains(&question.id))
    }

    /// How many questions the learner wants to look at again.
    pub fn flagged(&self) -> usize {
        self.flagged.len()
    }

    pub fn flag(&mut self) {
        let Some(question) = self.quiz.questions.get(self.place) else { return };
        if self.flagged.contains(&question.id) {
            self.flagged.retain(|id| *id != question.id);
        } else {
            self.flagged.push(question.id.clone());
        }
    }

    /// Shows a question, or all answers. When the time is over there is only the review.
    pub fn go_to(&mut self, place: Option<usize>, now: u64) {
        let place = place.filter(|place| *place < self.quiz.questions.len() && self.millis_left(now) > 0);
        self.is_reviewing = place.is_none();
        self.place = place.unwrap_or(self.place);
        let question = place.map(|place| self.quiz.questions[place].id.as_str());
        self.clock.visit(question, now);
    }

    fn unfinished(&self) -> Vec<String> {
        let open = self.quiz.questions.iter().enumerate().filter(|(place, _)| !self.is_ready(*place));
        open.map(|(_, question)| question.id.clone()).collect()
    }

    /// The deed that hands the exam in, finished or not.
    pub fn result(&self, document_id: &str, now: u64) -> Deed {
        let has_run_out = self.millis_left(now) == 0;
        let mut clock = self.clock.clone();
        clock.visit(None, now);
        let given = self.quiz.questions.iter().enumerate();
        let given: Vec<_> =
            given.map(|(place, question)| (question, self.given(place).map(|answer| answer.saved()))).collect();
        let credit = |(question, answer): &(&Question, Option<String>)| {
            let credit = answer.as_ref().map_or(Some(0.0), |answer| question.saved_credit(answer))?;
            Some((question.id.clone(), credit))
        };
        let credits: BTreeMap<_, _> = given.iter().filter_map(credit).collect();
        let ids = |wanted: &dyn Fn(&Question, &Option<String>) -> bool| {
            given
                .iter()
                .filter(|(question, answer)| wanted(question, answer))
                .map(|(question, _)| question.id.clone())
                .collect::<Vec<_>>()
        };
        Deed::CompleteQuiz(QuizResult {
            result_id: result_id(document_id, &self.quiz.id),
            answers: given
                .iter()
                .filter_map(|(question, answer)| {
                    Some(QuizAnswer { question_id: question.id.clone(), answer: answer.clone()? })
                })
                .collect(),
            score: credits.values().filter(|credit| **credit == 1.0).count() as f64,
            partial_credit_points: credits.values().sum(),
            timing: QuizTiming {
                total_ms: now.min(self.clock.deadline_at).saturating_sub(self.clock.started_at),
                per_question_ms: clock.per_question_ms,
            },
            flagged_question_ids: ids(&|question, _| self.flagged.contains(&question.id)),
            pending_grade_question_ids: ids(&|question, answer| {
                answer.is_some() && !credits.contains_key(&question.id)
            }),
            skipped_question_ids: ids(&|_, answer| answer.is_none()),
            timed_out_question_ids: Some(if has_run_out { self.unfinished() } else { vec![] }),
            exam_timed_out: Some(has_run_out),
            partial_credits: credits,
        })
    }

    /// The exam as it is kept, so that closing the app costs only time. `node` is the exam as it stands in its document.
    pub fn json(&self, node: &Value) -> Value {
        let seen = self.quiz.questions.iter().enumerate().filter(|(_, question)| self.clock.has_seen(&question.id));
        let response = |(place, question): (usize, &Question)| {
            let mut answer = self.drafts[place].answer(question);
            if let Answer::Rows { rows } = &mut answer {
                // The web app throws the whole exam away when a row has no choice yet.
                rows.retain(|row| !row.option_id.is_empty());
            }
            let response = Response { question_id: question.id.clone(), answer };
            Some((question.id.clone(), serde_json::to_value(response).ok()?))
        };
        let ready = seen.clone().map(|(place, question)| (question.id.clone(), self.is_ready(place).into()));
        json!({
            "version": 1,
            "signature": json::text(node),
            "clock": self.clock,
            "index": self.place,
            "reviewing": self.is_reviewing,
            "responses": seen.filter_map(response).collect::<Map<_, _>>(),
            "ready": ready.collect::<Map<_, _>>(),
            "flagged": self.flagged,
        })
    }

    /// Goes on with an exam that was kept. It counts only for exactly the same exam.
    pub fn read(quiz: Arc<Quiz>, node: &Value, saved: &str) -> Option<Self> {
        #[derive(Deserialize)]
        struct Saved {
            version: u64,
            signature: String,
            clock: ExamClock,
            index: usize,
            reviewing: bool,
            responses: Map<String, Value>,
            flagged: Vec<String>,
        }
        let saved: Saved = serde_json::from_value(json::parse(saved).ok()?).ok()?;
        let clock = &saved.clock;
        let is_known = |id: &String| quiz.questions.iter().any(|question| question.id == *id);
        let is_whole = saved.version == 1
            && saved.signature == json::text(node)
            && saved.index < quiz.questions.len()
            && clock.started_at < clock.deadline_at
            && (clock.started_at..=clock.deadline_at).contains(&clock.entered_at)
            && clock.active_question_id.iter().chain(clock.per_question_ms.keys()).chain(&saved.flagged).all(is_known);
        if !is_whole {
            return None;
        }
        let draft = |question: &Question| {
            let response = saved.responses.get(&question.id).and_then(Response::read);
            response.map_or_else(|| Draft::new(question), |response| Draft::resume(question, &response.answer))
        };
        let drafts = quiz.questions.iter().map(draft).collect();
        Some(Self {
            quiz,
            place: saved.index,
            is_reviewing: saved.reviewing,
            clock: saved.clock,
            drafts,
            flagged: saved.flagged,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::{
        activity::Work,
        document::{Document, Node},
        question::Verdict,
    };

    const AT: &str = "2026-08-25T10:00:00.000Z";

    fn document(questions: Value, more: Value) -> Document {
        let mut quiz = json!({"type": "quiz", "id": "z", "title": "Z", "questions": questions});
        quiz.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        Document::read(json!({
            "schemaVersion": 1, "id": "lesson", "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["web"],
            "nodes": [quiz], "createdAt": AT, "updatedAt": AT,
        }))
        .unwrap()
    }

    fn quiz(document: &Document) -> Arc<Quiz> {
        let Node::Quiz(quiz) = &document.nodes[0] else { panic!() };
        quiz.clone().into()
    }

    fn mixed() -> Document {
        let choices = json!([{"id": "a", "label": "A"}, {"id": "b", "label": "B"}]);
        let questions = json!([
            {"id": "one", "prompt": "1", "kind": "multiple_choice", "choices": choices, "correctAnswer": "a"},
            {"id": "two", "prompt": "2", "kind": "short_answer", "timeLimit": 30},
            {"id": "three", "prompt": "3", "kind": "ordering", "items": ["x", "y"], "correctAnswers": ["y", "x"]},
            {"id": "four", "prompt": "4", "kind": "multiple_choice", "choices": choices, "correctAnswer": "a", "timeLimit": 0},
        ]);
        document(questions, json!({}))
    }

    fn result(run: &QuizRun, now: u64) -> QuizResult {
        let Deed::CompleteQuiz(result) = run.result("lesson", now) else { panic!() };
        result
    }

    #[test]
    fn goes_through_a_quiz_and_hands_it_in() {
        let document = mixed();
        let quiz = quiz(&document);
        let mut run = QuizRun::new(quiz.clone(), 1000);
        assert_eq!((run.settled(), run.seconds_left(1500)), (0, Some(120)));
        run.edit(|question, draft| draft.choose(question, "a"));
        run.flag();
        run.next(3000);
        run.skip(4000);
        // Rows to put in order are an answer as they stand, but only once they were seen.
        assert_eq!(run.settled(), 3);
        run.edit(|_, draft| draft.move_row(0, 1));
        run.next(5000);
        assert_eq!((run.place(), run.seconds_left(5000)), (3, None));
        assert!(!run.can_be_handed_in());
        run.edit(|question, draft| draft.choose(question, "b"));
        run.next(6000);
        assert!(run.is_reviewing() && run.can_be_handed_in() && run.is_touched());

        let deed = run.result("lesson", 9000);
        let handed_in = result(&run, 9000);
        // A skipped question has no answer. The contract refuses a quiz that says otherwise.
        assert_eq!(
            handed_in.answers.iter().map(|answer| answer.answer.as_str()).collect::<Vec<_>>(),
            ["a", "y,x", "b"]
        );
        assert_eq!((handed_in.score, handed_in.partial_credit_points), (2.0, 2.0));
        assert_eq!(handed_in.skipped_question_ids, ["two"]);
        assert_eq!(handed_in.flagged_question_ids, ["one"]);
        assert!(handed_in.pending_grade_question_ids.is_empty() && handed_in.timed_out_question_ids.is_none());
        let spent = [("one", 2000), ("two", 1000), ("three", 1000), ("four", 1000)];
        let spent = spent.map(|(id, millis)| (id.to_owned(), millis)).into();
        assert_eq!(handed_in.timing, QuizTiming { total_ms: 8000, per_question_ms: spent });
        let looks: Vec<_> = quiz
            .questions
            .iter()
            .filter(|question| handed_in.is_worth_a_look(question, &[]))
            .map(|question| &question.id)
            .collect();
        assert_eq!(looks, ["one", "two", "four"]);
        assert_eq!([0, 1, 2, 3].map(|place| handed_in.was_quick(&quiz, place)), [true, false, true, false]);
        assert!(Work::new(document.clone().into()).after("z", &deed, AT, None).is_ok());
    }

    #[test]
    fn a_question_ends_with_its_time_and_keeps_its_answer() {
        let document = mixed();
        let mut run = QuizRun::new(quiz(&document), 0);
        run.next(1000);
        run.edit(|_, draft| draft.text = "Because".into());
        assert_eq!([1000, 1001, 30_999, 31_000, 90_000].map(|now| run.seconds_left(now)), [30, 30, 1, 0, 0].map(Some));
        // The clock of the screen came late. The question is charged with its limit.
        run.next(31_400);
        assert!(run.has_run_out(1) && !run.has_run_out(0));
        run.go_to(1, 40_000);
        assert_eq!((run.seconds_left(40_000), run.draft(1).text.as_str()), (None, "Because"));
        run.go_to(99, 41_000);
        assert_eq!(run.place(), 3);
        run.edit(|question, draft| draft.choose(question, "a"));
        run.go_to(0, 42_000);
        run.skip(43_000);
        run.go_to(0, 44_000);
        run.edit(|question, draft| draft.choose(question, "b"));
        assert!(!run.is_skipped(0) && run.can_be_handed_in());

        let result = result(&run, 45_000);
        assert_eq!(result.timed_out_question_ids.as_deref(), Some(&["two".to_owned()][..]));
        assert_eq!(result.pending_grade_question_ids, ["two"]);
        // Its limit, and one second for each later look.
        assert_eq!(result.timing.per_question_ms["two"], 32_000);
        let question = &quiz(&document).questions[1];
        assert_eq!(result.outcome(question, &[]), Outcome::Pending);
        let grade = Grade { question_id: "two".into(), verdict: Verdict::Partial, note: None };
        assert!(result.is_worth_a_look(question, &[grade]));
    }

    #[test]
    fn a_quiz_can_be_timed_or_not() {
        let questions = json!([{"id": "a", "prompt": "A"}, {"id": "b", "prompt": "B", "timeLimit": 7}]);
        let seconds = |more: Value| {
            let document = document(questions.clone(), more);
            [0, 1, 2].map(|place| quiz(&document).seconds_for(place))
        };
        assert_eq!(seconds(json!({})), [Some(120.0), Some(7.0), None]);
        assert_eq!(seconds(json!({"timeLimit": 0})), [None, Some(7.0), None]);
        assert_eq!(seconds(json!({"timeLimit": 12.5})), [Some(12.5), Some(7.0), None]);
        let empty = document(json!([]), json!({}));
        let mut run = QuizRun::new(quiz(&empty), 0);
        run.edit(|_, _| panic!("there is no question"));
        run.skip(5);
        assert!(run.is_reviewing() && run.question().is_none());
    }

    #[test]
    fn an_exam_goes_on_after_the_app_was_closed() {
        let choices = json!([{"id": "a", "label": "A"}, {"id": "b", "label": "B"}]);
        let questions: Value = (0..20)
            .map(|place| {
                json!({"id": format!("q{place}"), "prompt": "P", "kind": "matching", "items": ["1", "2"], "choices": choices})
            })
            .collect();
        let document = document(questions, json!({"mode": "exam", "examTimeLimit": 60}));
        let (exam, node) = (quiz(&document), &document.json()["nodes"][0]);
        let mut run = ExamRun::new(exam.clone(), 5000);
        run.edit(6000, |question, draft| draft.assign(question, 1, "b"));
        run.flag();
        run.go_to(Some(4), 7000);
        let saved = run.json(node);
        // The web app takes only rows that have a choice.
        assert_eq!(saved["responses"]["q0"]["rows"], json!([{"item": "2", "optionId": "b"}]));
        assert_eq!(saved["ready"], json!({"q0": false, "q4": false}));

        let saved = saved.to_string();
        let mut again = ExamRun::read(exam.clone(), node, &saved).unwrap();
        assert_eq!((&again, again.draft(0).rows[1].option_id.as_str(), again.is_flagged(0)), (&run, "b", true));
        assert_eq!(again.millis_left(64_000), 1000);
        // Time went on. Nothing can be changed any more, only handed in.
        again.edit(65_000, |_, _| panic!("the time is over"));
        again.go_to(Some(5), 65_000);
        assert!(again.is_reviewing);

        for wrong in [
            saved.replace("\"version\":1", "\"version\":2"),
            saved.replace("\"index\":4", "\"index\":20"),
            saved.replace("\"q0\"", "\"gone\""),
            saved.replace("\"deadlineAt\":65000", "\"deadlineAt\":6500"),
            saved.replace("Z", "Y"),
            "{}".to_owned(),
            "null".to_owned(),
        ] {
            assert_eq!(ExamRun::read(exam.clone(), node, &wrong), None, "{wrong}");
        }
    }
}
