//! The learner's work: goals, decks and reviews, answers and quiz results,
//! feedback, and the record of the learner themselves. The operations of
//! `KeatingStorage` in `web/src/keating/storage.ts`; the rules behind them are in
//! `keating_contracts::learning`.
//!
//! The web app keeps this in the database `keating-db` of its page. Here every
//! store of that database is one of the learner's store, under the name
//! `keating-db/<store>` and with the same records.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
};

pub use keating_contracts::learning::{
    CARD_REVIEWS, DECKS, FEEDBACK, GOALS, LEARNER_STATE, LESSON_PLANS, META, PAPERS, QUESTION_CHECKS, QUIZ_RESULTS,
};
use keating_contracts::{
    activity::{Receipt, Refusal, Work, work},
    document::Document,
    json,
    learning::{
        cards::{Deck, Outcome, Schedule},
        deeds,
        forget::{self, Thing},
        goals,
        homework::{self, PRESENTATIONS},
        merge::{self, Merged},
        state::{self, Belief},
        words::{self, Signal},
    },
    message::{Message, Role},
    question::Grade,
    srs::Rating,
    text, time, topic,
};
use keating_core::failure::{Failure, Result, told};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Mutex, watch};

use crate::{
    activities, join_all, tasks,
    writer::{Change, Writer},
};

pub(crate) const PREFIX: &str = "keating-db/";

/// Checks that a lesson left open.
pub const VERIFICATIONS: &str = "verifications";

/// The stores of `keating-db`, and what learners did with papers. The web app keeps that in a database of its own.
pub const KINDS: [&str; 22] = [
    GOALS,
    QUIZ_RESULTS,
    QUESTION_CHECKS,
    DECKS,
    CARD_REVIEWS,
    FEEDBACK,
    LEARNER_STATE,
    LESSON_PLANS,
    "lesson-maps",
    "animations",
    VERIFICATIONS,
    "benchmarks",
    "evolutions",
    "policies",
    "prompt-evolutions",
    "improvements",
    PRESENTATIONS,
    "teaching-draft-receipts",
    "turn-judgements",
    "judgement-labels",
    META,
    PAPERS,
];
/// What the learner's record is made from.
const EVIDENCE: [&str; 5] = [FEEDBACK, QUIZ_RESULTS, QUESTION_CHECKS, CARD_REVIEWS, LEARNER_STATE];
/// Where it shows what a conversation was about.
const TOPICS: [&str; 6] = [LESSON_PLANS, "lesson-maps", DECKS, QUIZ_RESULTS, QUESTION_CHECKS, CARD_REVIEWS];
/// What goes with a conversation when the learner removes it.
const OF_SESSIONS: [&str; 3] = ["turn-judgements", "judgement-labels", "teaching-draft-receipts"];
/// How the name of a deed in `_meta` begins. The web app keeps all deeds of a document in one record, each with the
/// whole document. Here everything that was ever written stays on the disk, so a deed leaves its name only.
const DEED: &str = "openui-action:v1:";
const DEEDS_OF_THE_WEB_APP: &str = "openui-action-journal:v1:";

/// The records of one store by their names.
type Shelf = BTreeMap<String, Value>;

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Learning {
    /// The stores that were needed so far.
    shelves: Arc<Mutex<HashMap<String, Shelf>>>,
    writer: Writer,
    changes: watch::Sender<u64>,
    /// Milliseconds since 1970.
    clock: Clock,
    /// Held while a deed is taken, so that the same one is not taken twice at once.
    taking: Arc<Mutex<()>>,
    /// Whether a change is done as soon as it holds here, before it is on the disk.
    is_at_once: bool,
}

pub(crate) type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// The learner's work while it is changed. The changes are written together, or
/// none of them.
pub struct Desk<'a> {
    shelves: &'a HashMap<String, Shelf>,
    changed: BTreeMap<(String, String), Value>,
    /// What else is written in the same step.
    beside: Vec<Change>,
    /// The moment of the change, in milliseconds since 1970.
    pub now: i64,
}

/// A record that was removed leaves a mark, so that no import brings it back.
pub(crate) fn is_removed(record: &Value) -> bool {
    record.get("removedAt").is_some()
}

/// The name of a record in its store.
pub(crate) fn name_of(kind: &str, record: &Value) -> Option<String> {
    record[name_field(kind)].as_str().map(str::to_owned)
}

/// A short name for how a record is now.
pub(crate) fn sum(record: &Value) -> String {
    text::hash(&json::canonical(record))
}

fn name_field(kind: &str) -> &'static str {
    if [META, PAPERS].contains(&kind) { "key" } else { "id" }
}

impl Desk<'_> {
    pub fn get(&self, kind: &str, id: &str) -> Option<&Value> {
        self.saved(kind, id).filter(|record| !is_removed(record))
    }

    /// The record, or the mark that it was removed.
    pub(crate) fn saved(&self, kind: &str, id: &str) -> Option<&Value> {
        let changed = self.changed.get(&(kind.to_owned(), id.to_owned()));
        changed.or_else(|| self.shelves.get(kind)?.get(id))
    }

    /// All records of a kind, in the order of their names.
    pub fn all(&self, kind: &str) -> Vec<&Value> {
        let saved = self.shelves.get(kind).into_iter().flatten();
        let mut records: BTreeMap<&str, &Value> = saved.map(|(id, record)| (id.as_str(), record)).collect();
        records.extend(
            self.changed.iter().filter(|((of, _), _)| of == kind).map(|((_, id), record)| (id.as_str(), record)),
        );
        records.into_values().filter(|record| !is_removed(record)).collect()
    }

    fn cloned(&self, kind: &str) -> Vec<Value> {
        self.all(kind).into_iter().cloned().collect()
    }

    /// Tells whether that changes something.
    pub fn put(&mut self, kind: &str, record: Value) -> bool {
        let Some(id) = name_of(kind, &record) else { return false };
        // Every write makes the store larger for ever, so what is there already is not written again.
        let is_new = self.saved(kind, &id) != Some(&record);
        if is_new {
            self.changed.insert((kind.to_owned(), id), record);
        }
        is_new
    }

    /// Adds a record from another app. When there is one with the same name,
    /// they become one, or stand side by side. Tells whether that changes something.
    pub(crate) fn join(&mut self, kind: &str, mut theirs: Value) -> bool {
        let Some(id) = name_of(kind, &theirs) else { return false };
        if let Some(ours) = self.get(kind, &id) {
            match merge::records(kind, ours, &theirs) {
                Merged::Ours => return false,
                Merged::One(record) => theirs = record,
                Merged::Both => theirs["id"] = format!("{id}~{}", sum(&theirs)).into(),
            }
        }
        self.put(kind, theirs)
    }

    pub fn remove(&mut self, kind: &str, id: &str) {
        if self.get(kind, id).is_some() {
            let mark = json!({ name_field(kind): id, "removedAt": self.now });
            self.changed.insert((kind.to_owned(), id.to_owned()), mark);
        }
    }

    /// A name for a new record, as the web app makes them.
    pub fn new_id(&self) -> String {
        let id = crate::new_id().replace('-', "");
        format!("{}-{}", self.now, &id[..9])
    }

    /// The learner's record as it is saved, without its name in the store.
    fn saved_state(&self) -> Value {
        let mut state = state::normalize(self.get(LEARNER_STATE, state::ID).unwrap_or(&Value::Null));
        state.as_object_mut().and_then(|state| state.shift_remove("id"));
        state
    }

    /// The learner's record with everything that follows from the work.
    fn state(&self, change: impl FnOnce(&mut Value)) -> Value {
        let mut state = self.saved_state();
        change(&mut state);
        let [feedback, quizzes, checks, reviews] =
            [FEEDBACK, QUIZ_RESULTS, QUESTION_CHECKS, CARD_REVIEWS].map(|kind| self.cloned(kind));
        let work = state::Work { feedback: &feedback, quizzes: &quizzes, checks: &checks, reviews: &reviews };
        state::refresh(&state, work)
    }

    /// Changes the learner's record and brings it up to date.
    pub(crate) fn update_state(&mut self, change: impl FnOnce(&mut Value)) {
        let mut state = self.state(change);
        if state != self.saved_state() {
            state["id"] = state::ID.into();
            self.put(LEARNER_STATE, state);
        }
    }

    /// What a conversation was about by a given time: the last topic that was planned, answered or reviewed in it.
    fn topic_of(&self, session: &str, by: f64) -> Option<String> {
        let work = TOPICS.iter().flat_map(|kind| self.all(kind));
        let work = work.filter(|entry| {
            let topic = entry["topic"].as_str().unwrap_or_default();
            entry["sessionId"] == session && made_at(entry) <= by && !topic.trim().is_empty() && topic != "general"
        });
        work.reduce(|last, entry| if made_at(entry) >= made_at(last) { entry } else { last })
            .and_then(|entry| entry["topic"].as_str())
            .map(str::to_owned)
    }
}

fn made_at(record: &Value) -> f64 {
    record["createdAt"].as_f64().unwrap_or_default()
}

/// What the learner answered in a quiz.
#[derive(Debug, Clone, Default)]
pub struct Quiz {
    /// The quiz has given the result a name already.
    pub id: Option<String>,
    pub topic: Option<String>,
    pub score: f64,
    pub partial_credit: Option<f64>,
    pub questions: usize,
    /// The other fields of a result: `answers`, `partialCredits`, `timing`, `pendingGradeQuestionIds` …
    pub details: serde_json::Map<String, Value>,
}

/// How the learner found a reply.
#[derive(Debug, Clone, Default)]
pub struct Reaction<'a> {
    pub topic: &'a str,
    /// Somebody named the topic. Otherwise it is the title of the conversation.
    pub is_named: bool,
    /// What they wrote with it.
    pub comment: Option<&'a str>,
    pub message: Option<&'a str>,
    /// The reply itself, to know later what was meant.
    pub reply: Option<Value>,
}

impl Learning {
    pub(crate) fn new(writer: Writer, clock: Clock) -> Self {
        Self {
            shelves: Arc::default(),
            writer,
            changes: watch::Sender::default(),
            clock,
            taking: Arc::default(),
            is_at_once: false,
        }
    }

    /// The same records, for a screen that does not wait for the disk. What cannot be written now is kept and tried
    /// again, and the window says so for as long as it lasts. So a learner must not be asked to do it a second time.
    pub fn at_once(&self) -> Self {
        Self { is_at_once: true, ..self.clone() }
    }

    /// Counts the changes, for whoever shows something of it.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    /// Reads and changes records. Whatever `work` changes is written together
    /// when it is done, and nothing of it when it fails. `kinds` names every
    /// store that it uses.
    pub async fn change<T>(&self, kinds: &[&str], work: impl FnOnce(&mut Desk) -> Result<T>) -> Result<T> {
        let shelves = &mut *self.shelves.lock().await;
        let missing = kinds.iter().filter(|kind| !shelves.contains_key(**kind)).map(|kind| async move {
            let records: Vec<Value> = self.writer.read_all(&format!("{PREFIX}{kind}")).await?;
            let shelf: Shelf =
                records.into_iter().filter_map(|record| Some((name_of(kind, &record)?, record))).collect();
            Ok::<_, Failure>(((*kind).to_owned(), shelf))
        });
        for shelf in join_all(missing.collect()).await {
            shelves.extend([shelf?]);
        }
        let mut desk = Desk { shelves, changed: BTreeMap::new(), beside: Vec::new(), now: (self.clock)() };
        let result = work(&mut desk)?;
        let (changed, mut changes) = (desk.changed, desk.beside);
        for ((kind, id), record) in &changed {
            changes.push(Change::put(format!("{PREFIX}{kind}"), id.as_str(), record)?);
        }
        if changes.is_empty() {
            return Ok(result);
        }
        // Handed in while nobody else can change anything, so the order on the disk is the order here.
        let written = self.writer.write(changes);
        for ((kind, id), record) in changed {
            if let Some(shelf) = shelves.get_mut(&kind) {
                shelf.insert(id, record);
            }
        }
        self.changes.send_modify(|count| *count += 1);
        if !self.is_at_once {
            written.await?;
        }
        Ok(result)
    }

    /// Gives back the memory of everything that was read. It is read again when it is needed.
    pub(crate) async fn rest(&self) {
        self.shelves.lock().await.clear();
    }

    /// What the clock of the learner's work says, in milliseconds since 1970.
    pub fn now(&self) -> i64 {
        (self.clock)()
    }

    /// All records of a kind.
    pub async fn all(&self, kind: &str) -> Result<Vec<Value>> {
        self.some(kind, |_| true).await
    }

    /// The records of a kind that are wanted.
    pub(crate) async fn some(&self, kind: &str, is_wanted: impl Fn(&Value) -> bool) -> Result<Vec<Value>> {
        let wanted = |desk: &mut Desk| desk.all(kind).into_iter().filter(|record| is_wanted(record)).cloned().collect();
        self.change(&[kind], |desk| Ok(wanted(desk))).await
    }

    pub async fn get(&self, kind: &str, id: &str) -> Result<Option<Value>> {
        self.change(&[kind], |desk| Ok(desk.get(kind, id).cloned())).await
    }

    pub async fn put(&self, kind: &str, record: Value) -> Result<()> {
        self.change(&[kind], |desk| {
            desk.put(kind, record);
            Ok(())
        })
        .await
    }

    pub async fn remove(&self, kind: &str, id: &str) -> Result<()> {
        self.change(&[kind], |desk| {
            desk.remove(kind, id);
            Ok(())
        })
        .await
    }

    /// Changes something that says how well the learner knows their topics, and brings their record up to date.
    async fn change_evidence<T>(&self, others: &[&str], work: impl FnOnce(&mut Desk) -> Result<T>) -> Result<T> {
        self.change(&[&EVIDENCE, others].concat(), |desk| {
            let result = work(desk)?;
            desk.update_state(|_| {});
            Ok(result)
        })
        .await
    }

    /// Turns what the learner did in an activity into their records: answers
    /// with their grades, goals, plans and notes, cards. The same deed counts
    /// once, however often and in whichever app it arrives.
    ///
    /// `source` is the document in which they did it, and `receipt` what
    /// `Work::after` made of the deed. With `work`, the state of the activity
    /// after it is kept in the same step: both are on the disk, or neither is.
    /// So is work that they hand in for a task: see `Tasks::open`.
    ///
    /// A failure to write means that this is not on the disk yet. Like every
    /// change it is kept in memory and tried again, see `Store::trouble`.
    pub async fn take(
        &self,
        source: &Document,
        receipt: &Receipt,
        work: Option<&Work>,
        session: Option<&str>,
    ) -> Result<()> {
        let _alone = self.taking.lock().await;
        let is_known = self.has_taken(receipt).await?;
        let kept = work.map(activities::keeps).transpose()?;
        let handed_in = if is_known { Vec::new() } else { tasks::handed_in(&self.writer, receipt).await? };
        self.change(&[&EVIDENCE[..], &[GOALS, LESSON_PLANS, DECKS]].concat(), |desk| {
            desk.beside.extend(kept.into_iter().chain(handed_in));
            if is_known {
                return Ok(());
            }
            let records = deeds::records(source, receipt, session, |kind, id| desk.get(kind, id).cloned());
            for (kind, record) in records.ok_or_else(|| told(Refusal::DoesNotFit.to_string()))? {
                desk.put(kind, record);
            }
            desk.put(
                META,
                json!({ "key": format!("{DEED}{}", receipt.id()), "createdAt": time::parse(&receipt.created_at) }),
            );
            desk.update_state(|_| {});
            Ok(())
        })
        .await
    }

    /// Whether a deed has left its records already, here or in the Electron app.
    async fn has_taken(&self, receipt: &Receipt) -> Result<bool> {
        let store = format!("{PREFIX}{META}");
        if self.writer.read::<Value>(&store, &format!("{DEED}{}", receipt.id())).await?.is_some() {
            return Ok(true);
        }
        let journal = format!("{DEEDS_OF_THE_WEB_APP}{}", receipt.action.document_id);
        let journal: Value = self.writer.read(&store, &journal).await?.unwrap_or_default();
        let has_it =
            list(&journal["journal"], "receipts").any(|known| known["action"]["idempotencyKey"] == receipt.action.key);
        Ok(has_it)
    }

    /// What Keating knows of the learner, with the topics as their work shows them now.
    pub async fn learner_state(&self) -> Result<Value> {
        self.change(&EVIDENCE, |desk| Ok(desk.state(|_| {}))).await
    }

    /// Goals, the one that was changed last first.
    pub async fn goals(&self) -> Result<Vec<Value>> {
        let mut goals = self.all(GOALS).await?;
        let changed = |goal: &Value| goal["updatedAt"].as_f64().unwrap_or_default();
        goals.sort_by(|left, right| changed(right).total_cmp(&changed(left)));
        Ok(goals)
    }

    pub async fn save_goal(&self, mut goal: Value, session: Option<&str>) -> Result<Value> {
        self.change(&[GOALS], |desk| {
            if goal["sessionId"].is_null() {
                set(&mut goal, "sessionId", session);
            }
            goal["updatedAt"] = desk.now.into();
            desk.put(GOALS, goal.clone());
            Ok(goal)
        })
        .await
    }

    /// Moves a step of a goal as it is saved now. `status` is `not_started`, `in_progress` or `done`.
    pub async fn set_goal_step(&self, goal: &str, step: &str, status: &str) -> Result<Value> {
        self.change(&[GOALS], |desk| {
            let mut goal = desk.get(GOALS, goal).cloned().ok_or_else(|| told("This goal does not exist any more."))?;
            goals::advance(&mut goal, step, status, desk.now);
            desk.put(GOALS, goal.clone());
            Ok(goal)
        })
        .await
    }

    pub async fn save_quiz(&self, quiz: Quiz, session: Option<&str>) -> Result<Value> {
        self.change_evidence(&[], |desk| {
            let id = quiz.id.unwrap_or_else(|| desk.new_id());
            let topic = quiz.topic.filter(|topic| !topic.is_empty()).unwrap_or_else(|| "general".to_owned());
            let number = keating_contracts::json::number;
            let mut record = json!({ "id": id, "topic": topic, "createdAt": desk.now, "score": number(quiz.score) });
            set(&mut record, "partialCreditPoints", quiz.partial_credit.map(number));
            record["totalQuestions"] = quiz.questions.into();
            for (name, value) in quiz.details {
                record[&name] = value;
            }
            set(&mut record, "sessionId", session);
            desk.put(QUIZ_RESULTS, record.clone());
            Ok(record)
        })
        .await
    }

    /// Saves the tutor's grades for open answers of a quiz, and gives back those
    /// that reached one. A score that was worked out from the key is never replaced.
    pub async fn grade_quiz(&self, result: &str, grades: &[Grade], session: Option<&str>) -> Result<Vec<Grade>> {
        self.change_evidence(&[], |desk| {
            if let Some(quiz) = desk.get(QUIZ_RESULTS, result).cloned() {
                let quiz = with_grades(quiz, grades);
                let reached = |grade: &&Grade| {
                    list(&quiz, "openEndedGrades").any(|saved| saved["questionId"] == grade.question_id)
                };
                let reached = grades.iter().filter(reached).cloned().collect();
                desk.put(QUIZ_RESULTS, quiz);
                return Ok(reached);
            }
            // A quiz in a lesson keeps every answer as a check of its own.
            let grade_of = |check: &Value| {
                let question = quiz_answer(check, result, session)?;
                grades.iter().rev().find(|grade| grade.question_id == question).cloned()
            };
            let answers = desk.cloned(QUESTION_CHECKS).into_iter().filter_map(|check| Some((grade_of(&check)?, check)));
            let mut answers: Vec<_> = answers.collect();
            answers.sort_by(|(_, left), (_, right)| made_at(right).total_cmp(&made_at(left)));
            let Some((_, newest)) = answers.first().cloned() else { return Ok(Vec::new()) };
            let is_same_try = |check: &Value| {
                made_at(check) == made_at(&newest) && check["source"]["documentId"] == newest["source"]["documentId"]
            };
            let mut reached = Vec::new();
            for (grade, check) in answers {
                if is_same_try(&check) && check["grading"] != "auto" {
                    desk.put(QUESTION_CHECKS, graded(check, grade.verdict.credit(), None));
                    reached.push(grade);
                }
            }
            Ok(reached)
        })
        .await
    }

    /// Keeps the answer to a single question. `check` has the topic, the question, the answer and how it was graded.
    pub async fn save_check(&self, mut check: Value, session: Option<&str>) -> Result<Value> {
        self.change_evidence(&[], |desk| {
            if check["id"].is_null() {
                check["id"] = desk.new_id().into();
            }
            if let Some(score) = check["score"].as_f64() {
                check["score"] = keating_contracts::json::number(score.clamp(0.0, 1.0));
            }
            if check["createdAt"].is_null() {
                check["createdAt"] = desk.now.into();
            }
            if check["sessionId"].is_null() {
                set(&mut check, "sessionId", session);
            }
            desk.put(QUESTION_CHECKS, check.clone());
            Ok(check)
        })
        .await
    }

    /// Saves the tutor's grade for an answer. Nothing when the answer is not there.
    pub async fn grade_check(&self, id: &str, score: f64, misconception: Option<&str>) -> Result<Option<Value>> {
        self.change_evidence(&[], |desk| {
            let check = desk.get(QUESTION_CHECKS, id).cloned().map(|check| graded(check, score, misconception));
            if let Some(check) = &check {
                desk.put(QUESTION_CHECKS, check.clone());
            }
            Ok(check)
        })
        .await
    }

    /// Decks as they are on the screen. One that this version cannot read is left out.
    pub async fn decks(&self) -> Result<Vec<Deck>> {
        Ok(self.all(DECKS).await?.into_iter().filter_map(|deck| Deck::deserialize(deck).ok()).collect())
    }

    pub async fn save_deck(&self, mut deck: Deck) -> Result<Deck> {
        self.change(&[DECKS], |desk| {
            deck.updated_at = desk.now;
            desk.put(DECKS, json!(deck));
            Ok(deck)
        })
        .await
    }

    /// The learner rated a card. The schedule that is saved now counts, not the one on the screen.
    pub async fn review_card(&self, deck: &str, card: &str, rating: Rating, session: Option<&str>) -> Result<Outcome> {
        self.change_evidence(&[DECKS], |desk| {
            let now = desk.now;
            let gone = || told("This card does not exist any more.");
            let mut deck = Deck::deserialize(desk.get(DECKS, deck).ok_or_else(gone)?).map_err(Failure::hidden)?;
            let outcome = deck.cards.iter().find(|known| known.id == card).ok_or_else(gone)?.srs.review(rating, now);
            let review = deck.take_review(card, &desk.new_id(), rating, &outcome, now, session);
            desk.put(DECKS, json!(deck));
            desk.put(CARD_REVIEWS, review);
            Ok(outcome)
        })
        .await
    }

    /// Takes back the learner's last rating of a card, which had led to `after`. The card gets the schedule `before`
    /// again, and the review is no evidence any more. Not when the card was reviewed since.
    pub async fn undo_review(
        &self,
        deck: &str,
        card: &str,
        before: &Schedule,
        updated_at: i64,
        after: &Schedule,
    ) -> Result<()> {
        self.change_evidence(&[DECKS], |desk| {
            let gone = || told("This card does not exist any more.");
            let mut deck = Deck::deserialize(desk.get(DECKS, deck).ok_or_else(gone)?).map_err(Failure::hidden)?;
            let known = deck.cards.iter_mut().find(|known| known.id == card).ok_or_else(gone)?;
            if known.srs != *after {
                return Err(told("This card was reviewed again in the meantime, so the rating stays."));
            }
            (known.srs, known.updated_at) = (before.clone(), updated_at);
            deck.updated_at = desk.now;
            let is_it = |review: &&Value| {
                review["deckId"] == deck.id.as_str()
                    && review["cardId"] == card
                    && review["createdAt"] == after.last_reviewed_at
            };
            let mut reviews = desk.all(CARD_REVIEWS).into_iter().filter(is_it);
            let review = reviews.next_back().and_then(|review| name_of(CARD_REVIEWS, review));
            desk.put(DECKS, json!(deck));
            if let Some(review) = review {
                desk.remove(CARD_REVIEWS, &review);
            }
            Ok(())
        })
        .await
    }

    /// Remembers that a lesson showed this, so that the learner finds it again without the chat. The first time counts.
    pub async fn present(&self, document: &Document, session: &str) -> Result<()> {
        self.change(&[PRESENTATIONS], |desk| {
            for record in homework::presentations(document, session, desk.now) {
                if name_of(PRESENTATIONS, &record).is_some_and(|id| desk.get(PRESENTATIONS, &id).is_none()) {
                    desk.put(PRESENTATIONS, record);
                }
            }
            Ok(())
        })
        .await
    }

    /// The learner went through an open check, or wants to do it again.
    pub async fn complete_check(&self, id: &str, is_done: bool) -> Result<()> {
        self.change(&[VERIFICATIONS], |desk| {
            let check = desk.get(VERIFICATIONS, id).cloned();
            let mut check = check.ok_or_else(|| told("This check does not exist any more."))?;
            check["completed"] = is_done.into();
            desk.put(VERIFICATIONS, check);
            Ok(())
        })
        .await
    }

    /// The learner rated a reply.
    pub async fn save_feedback(&self, signal: Signal, reaction: Reaction<'_>, session: Option<&str>) -> Result<()> {
        self.change(&EVIDENCE, |desk| {
            let mut entry = json!({
                "id": desk.new_id(),
                "topic": reaction.topic,
                "signal": signal,
                "createdAt": desk.now,
                "source": "explicit",
                "topicSource": if reaction.is_named { "explicit" } else { "session-title" },
            });
            set(&mut entry, "evidence", reaction.comment);
            set(&mut entry, "sessionId", session);
            set(&mut entry, "messageId", reaction.message);
            set(&mut entry, "referent", reaction.reply);
            desk.put(FEEDBACK, entry);
            let now = desk.now;
            desk.update_state(|state| state["lastSessionAt"] = now.into());
            Ok(())
        })
        .await
    }

    /// Reads the learner's remarks in a conversation, such as "I'm lost", as
    /// reactions to what it was teaching. `title` is its title once somebody chose
    /// one. A remark waits while the conversation has no topic: every save reads
    /// all of its messages again. The result counts what was new.
    pub async fn save_remarks(&self, messages: &[Message], session: &str, title: Option<&str>) -> Result<usize> {
        let remarks = messages.iter().filter(|message| message.role() == Role::User).filter_map(|message| {
            let own = words::of_message(message);
            Some((words::signal(&own)?, words::evidence(&own), message.timestamp()))
        });
        let remarks: Vec<_> = remarks.collect();
        if remarks.is_empty() {
            return Ok(0);
        }
        self.change(&[&EVIDENCE[..], &TOPICS].concat(), |desk| {
            let mut known: Vec<Value> = desk.cloned(FEEDBACK);
            known.retain(|entry| entry["source"] == "turn-analysis");
            let state = desk.saved_state();
            let mut count = 0;
            for (signal, evidence, said_at) in remarks {
                let is_known = known.iter().any(|entry| {
                    let is_same_time = said_at.is_some_and(|said_at| made_at(entry) == said_at as f64);
                    entry["evidence"] == evidence
                        && match entry["sessionId"].as_str() {
                            Some(of) => is_same_time || (said_at.is_none() && of == session),
                            // Earlier versions kept neither the conversation nor the time, only when it was saved.
                            None => said_at.is_none_or(|said_at| said_at as f64 <= made_at(entry)),
                        }
                });
                let worked = desk.topic_of(session, said_at.map_or(f64::INFINITY, |said_at| said_at as f64));
                let source = if worked.is_some() { "turn-analysis" } else { "session-title" };
                let topic = worked.or_else(|| Some(title?.trim().to_owned()).filter(|title| !title.is_empty()));
                let (false, Some(topic)) = (is_known, topic) else { continue };
                if forget::is_forgotten(&state, &topic, said_at.map_or(0.0, |said_at| said_at as f64)) {
                    continue;
                }
                let entry = json!({
                    "id": desk.new_id(),
                    "topic": topic,
                    "signal": signal,
                    "createdAt": said_at.unwrap_or(desk.now),
                    "source": "turn-analysis",
                    "evidence": evidence,
                    "sessionId": session,
                    "topicSource": source,
                });
                desk.put(FEEDBACK, entry.clone());
                known.push(entry);
                count += 1;
            }
            if count > 0 {
                let now = desk.now;
                desk.update_state(|state| state["lastSessionAt"] = now.into());
            }
            Ok(count)
        })
        .await
    }

    /// What the learner wants to see more or less of: `focus`, `maintain` or `low`, for a `deck`, `verification` or `topic`.
    pub async fn prioritize(&self, kind: &str, target: &str, priority: &str) -> Result<()> {
        self.change(&EVIDENCE, |desk| {
            let now = desk.now;
            desk.update_state(|state| state::prioritize(state, kind, target, priority, now));
            Ok(())
        })
        .await
    }

    /// Remembers something about the learner that they wrote in this conversation, and gives it back as it is kept.
    pub async fn remember(&self, belief: Belief<'_>, session: Option<&str>) -> Result<Value> {
        self.change(&EVIDENCE, |desk| {
            let (id, now) = (desk.new_id(), desk.now);
            let mut kept = Err("Learner profile belief was not saved.");
            desk.update_state(|state| kept = state::remember(state, belief, session, &id, now));
            kept.map_err(told)
        })
        .await
    }

    /// Forgets what Keating noted about the learner. Evidence of their work is no statement about them, and stays.
    pub async fn forget_beliefs(&self) -> Result<()> {
        self.forget(Thing::Notes).await
    }

    /// Forgets something, with all work that says something about it: of a topic the answers, quiz results, reviews
    /// and remarks. Lessons, goals and flashcards are the learner's own, and stay.
    pub async fn forget(&self, thing: Thing<'_>) -> Result<()> {
        self.change(&EVIDENCE, |desk| {
            let is_about = |record: &Value| match thing {
                Thing::Everything => true,
                Thing::Topic(name) => topic::key(record["topic"].as_str().unwrap_or_default()) == topic::key(name),
                Thing::Notes | Thing::Note(_) => false,
            };
            for kind in EVIDENCE.into_iter().filter(|kind| *kind != LEARNER_STATE) {
                let about = desk.all(kind).into_iter().filter(|record| is_about(record));
                for id in about.filter_map(|record| name_of(kind, record)).collect::<Vec<_>>() {
                    desk.remove(kind, &id);
                }
            }
            let now = desk.now;
            desk.update_state(|state| forget::forget(state, thing, now));
            Ok(())
        })
        .await
    }

    /// The learner opened a conversation.
    pub async fn begin_visit(&self, session: Option<&str>) -> Result<()> {
        self.change(&EVIDENCE, |desk| {
            let now = desk.now;
            desk.update_state(|state| state::begin_visit(state, session, now));
            Ok(())
        })
        .await
    }

    /// The learner left a conversation.
    pub async fn end_visit(&self, session: Option<&str>) -> Result<()> {
        self.change(&[LEARNER_STATE], |desk| {
            let mut state = state::normalize(desk.get(LEARNER_STATE, state::ID).unwrap_or(&Value::Null));
            if state::end_visit(&mut state, session, desk.now) {
                state["id"] = state::ID.into();
                desk.put(LEARNER_STATE, state);
            }
            Ok(())
        })
        .await
    }

    /// Removes judgements only, as in the web app's deleteSessionJudgements.
    pub async fn remove_session(&self, session: &str) -> Result<()> {
        self.change(&OF_SESSIONS, |desk| {
            desk.remove_judgements(|id| id == session);
            Ok(())
        })
        .await
    }

    /// Queue the chats and their copies of lessons together. A failure reading what belongs to them leaves both intact.
    pub(crate) async fn remove_lessons(&self, gone: &HashSet<String>, chats: Vec<Change>) -> Result<()> {
        let _alone = self.taking.lock().await;
        let activities = activities::Activities::new(self.writer.clone());
        let names = activities.names().await?;
        let prefix = work::key("");
        let unlisted = self
            .change(&[PRESENTATIONS], |desk| {
                let shown = desk
                    .all(PRESENTATIONS)
                    .into_iter()
                    .filter_map(|record| record["documentId"].as_str().map(work::key))
                    .collect::<HashSet<_>>();
                Ok(names
                    .range(prefix.clone()..)
                    .take_while(|name| name.starts_with(&prefix))
                    .filter(|name| !shown.contains(*name))
                    .cloned()
                    .collect::<Vec<_>>())
            })
            .await?;
        let old = activities.old_documents(&unlisted, gone).await?;
        self.change(&[&OF_SESSIONS[..], &[PRESENTATIONS, META]].concat(), |desk| {
            desk.beside = chats;
            desk.remove_judgements(|id| gone.contains(id));
            let documents = desk.remove_presentations(gone, old);
            for id in &documents {
                // An imported journal, unlike a native deed, can hold the entire document.
                desk.remove(META, &format!("{DEEDS_OF_THE_WEB_APP}{id}"));
            }
            desk.beside.extend(activities::removed(&names, gone, &documents)?);
            Ok(())
        })
        .await
    }
}

impl Desk<'_> {
    fn remove_judgements(&mut self, gone: impl Fn(&str) -> bool) {
        for kind in OF_SESSIONS {
            let records = self.all(kind).into_iter().filter(|record| record["sessionId"].as_str().is_some_and(&gone));
            for id in records.filter_map(|record| name_of(kind, record)).collect::<Vec<_>>() {
                self.remove(kind, &id);
            }
        }
    }

    /// Plans and assignments are the learner's own, including the rest of the same document.
    /// Remove saved activity state only after the last presentation of a document goes.
    fn remove_presentations(&mut self, gone: &HashSet<String>, mut documents: HashSet<String>) -> HashSet<String> {
        let records = self.all(PRESENTATIONS);
        let own: HashSet<_> = records
            .iter()
            .filter(|record| matches!(record["component"].as_str(), Some("task" | "study-plan")))
            .filter_map(|record| record["documentId"].as_str())
            .collect();
        let mut remove = Vec::new();
        let mut kept = HashSet::new();
        for record in records {
            let Some(document) = record["documentId"].as_str() else { continue };
            if record["sessionId"].as_str().is_some_and(|id| gone.contains(id)) && !own.contains(document) {
                if let Some(id) = name_of(PRESENTATIONS, record) {
                    remove.push(id);
                    documents.insert(document.to_owned());
                }
            } else {
                kept.insert(document);
            }
        }
        documents.retain(|id| !kept.contains(id.as_str()));
        for id in remove {
            self.remove(PRESENTATIONS, &id);
        }
        documents
    }
}

fn set(record: &mut Value, field: &str, value: Option<impl Into<Value>>) {
    if let Some(value) = value {
        record[field] = value.into();
    }
}

fn list<'a>(record: &'a Value, field: &str) -> impl Iterator<Item = &'a Value> {
    record[field].as_array().into_iter().flatten()
}

fn graded(mut check: Value, score: f64, misconception: Option<&str>) -> Value {
    check["score"] = keating_contracts::json::number(score.clamp(0.0, 1.0));
    check["grading"] = "model".into();
    match misconception.map(str::trim).filter(|misconception| !misconception.is_empty()) {
        Some(misconception) => check["misconception"] = misconception.into(),
        None => drop(check.as_object_mut().and_then(|check| check.shift_remove("misconception"))),
    }
    check
}

fn with_grades(mut quiz: Value, grades: &[Grade]) -> Value {
    let mut saved: Vec<Value> = list(&quiz, "openEndedGrades").cloned().collect();
    for grade in grades.iter().filter(|grade| quiz["partialCredits"].get(&grade.question_id).is_none()) {
        match saved.iter_mut().find(|known| known["questionId"] == grade.question_id) {
            Some(known) => *known = json!(grade),
            None => saved.push(json!(grade)),
        }
    }
    let waits = |id: &&Value| !saved.iter().any(|grade| grade["questionId"] == **id);
    let pending: Vec<_> = list(&quiz, "pendingGradeQuestionIds").filter(waits).cloned().collect();
    quiz["openEndedGrades"] = saved.into();
    quiz["pendingGradeQuestionIds"] = pending.into();
    quiz
}

/// Which question of a quiz a saved answer belongs to. Older answers say it
/// only in their names, and those count within the same conversation.
fn quiz_answer(check: &Value, result: &str, session: Option<&str>) -> Option<String> {
    if check["quiz"].is_object() {
        return (check["quiz"]["resultId"] == result)
            .then(|| check["quiz"]["questionId"].as_str().map(str::to_owned))?;
    }
    let node = check["source"]["nodeId"].as_str()?;
    let is_it = format!("{node}-result") == result && check["sessionId"].as_str() == session;
    is_it.then(|| check["id"].as_str()?.rsplit(':').next().map(str::to_owned))?
}
