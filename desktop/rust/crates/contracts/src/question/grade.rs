//! What an answer is worth. The Rust version of
//! `packages/learner-contracts/src/objective-quiz.ts` and of
//! `web/src/keating/openui/quiz-progress.ts`.
//!
//! A key that cannot belong to its question (a choice that does not exist, other
//! rows, too few gaps) is the author's mistake. The answer then stays ungraded,
//! so that no learner is called wrong for it.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{Answer, Kind, Question, Row, math::Verdict as MathVerdict};
use crate::{number, text};

/// What the tutor says of an open answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Correct,
    Partial,
    Incorrect,
}

impl Verdict {
    pub fn credit(self) -> f64 {
        match self {
            Self::Correct => 1.0,
            Self::Partial => 0.5,
            Self::Incorrect => 0.0,
        }
    }
}

/// The tutor's grade for one question of a quiz.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grade {
    pub question_id: String,
    pub verdict: Verdict,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Question {
    /// Whether the answer is a free text. The key then helps a reader; it is no text to match.
    pub fn is_open(&self) -> bool {
        match self.kind {
            Some(Kind::ShortAnswer | Kind::Transfer | Kind::Text) => true,
            Some(Kind::FillIn) => self.blanks.as_ref().is_none_or(Vec::is_empty),
            // A choice that offers nothing to choose takes the learner's own words.
            None | Some(Kind::Choice | Kind::MultipleChoice | Kind::MultiSelect | Kind::Dropdown) => {
                self.choices.as_ref().is_none_or(Vec::is_empty)
            }
            _ => false,
        }
    }

    /// What the author wrote down as the answer. Several gaps or accepted answers stand one in a line.
    pub fn reference_answer(&self) -> Option<String> {
        let one = self.correct_answer.as_ref().filter(|answer| !text::is_blank(answer)).cloned();
        one.or_else(|| self.correct_answers.as_ref().map(|answers| answers.join("\n")).filter(|text| !text.is_empty()))
    }

    /// Whether there is something to judge an open answer by. Questions about
    /// wishes and goals have nothing, so they get no grade.
    pub fn is_judged_by_meaning(&self) -> bool {
        let has_rubric = self.rubric.as_ref().is_some_and(|rubric| !text::is_blank(rubric));
        self.math_problem.is_none() && self.is_open() && (has_rubric || self.reference_answer().is_some())
    }

    /// From 0 to 1, or nothing when only the tutor can decide.
    pub fn credit(&self, answer: &Answer) -> Option<f64> {
        if let Some(problem) = &self.math_problem {
            if !problem.accepts_key(self.correct_answer.as_deref().unwrap_or_default()) {
                return None;
            }
            return match problem.verify(&self.number_in(answer)).verdict {
                MathVerdict::Right => Some(1.0),
                MathVerdict::Wrong => Some(0.0),
                MathVerdict::Unknown => None,
            };
        }
        if self.is_open() {
            return None;
        }
        match answer {
            Answer::Text { answer } => self.text_credit(answer),
            Answer::Choice { option_ids, text } => self.choice_is_right(option_ids, text.as_deref()).map(credit),
            Answer::Blanks { answers } => self.blanks_are_right(answers).map(credit),
            Answer::Rows { rows } => self.rows_are_right(rows).map(credit),
            Answer::Order { items } => self.order_is_right(items).map(credit),
        }
    }

    /// The credit of an answer as a quiz saves it.
    pub fn saved_credit(&self, saved: &str) -> Option<f64> {
        self.credit(&self.read_answer(saved))
    }

    /// The credit with which an answer is saved when it arrives. An open answer
    /// waits for a reader, unless it is blank or repeats the key word for word.
    pub fn first_credit(&self, answer: &Answer) -> Option<f64> {
        self.credit(answer).or_else(|| {
            if !self.is_judged_by_meaning() {
                return None;
            }
            if !answer.is_given() {
                return Some(0.0);
            }
            let given = match answer {
                Answer::Blanks { answers } => answers.clone(),
                answer => vec![answer.saved()],
            };
            let key = self.key();
            let repeats = match &given[..] {
                [given] => key.iter().any(|answer| is_same(given, answer)),
                given => {
                    given.len() == key.len() && given.iter().zip(key).all(|(given, answer)| is_same(given, answer))
                }
            };
            repeats.then_some(1.0)
        })
    }

    fn key(&self) -> &[String] {
        match &self.correct_answers {
            Some(answers) if !answers.is_empty() => answers,
            _ => self.correct_answer.as_ref().filter(|answer| !answer.is_empty()).map_or(&[], std::slice::from_ref),
        }
    }

    /// The names of choices mean nothing to the verifier. The learner chose the number on the label.
    fn number_in(&self, answer: &Answer) -> String {
        let Answer::Choice { option_ids, text } = answer else { return answer.saved() };
        let choice = |id: &String| self.choices.iter().flatten().find(|choice| choice.id == *id);
        let labels = option_ids.iter().map(|id| choice(id).map_or(id.as_str(), |choice| &choice.label));
        let labels = labels.collect::<Vec<_>>().join(",");
        if labels.is_empty() { text.clone().unwrap_or_default() } else { labels }
    }

    fn text_credit(&self, answer: &str) -> Option<f64> {
        let first = || self.correct_answers.as_ref().and_then(|answers| answers.first());
        let key =
            self.correct_answer.as_ref().filter(|key| !key.is_empty()).or_else(first).filter(|key| !key.is_empty())?;
        if text::is_blank(answer) {
            return Some(0.0);
        }
        if self.kind != Some(Kind::Slider) {
            return Some(credit(is_same(answer, key)));
        }
        let (value, key) = (number::read(answer), number::read(key));
        if value == key {
            return Some(1.0);
        }
        let (min, max, step) = (self.min.unwrap_or(0.0), self.max.unwrap_or(100.0), self.step.unwrap_or(1.0));
        let steps = (key - min) / step;
        let can_be_reached = (min..=max).contains(&key) && (steps - number::round(steps)).abs() < 1e-6;
        can_be_reached.then_some(0.0)
    }

    fn choice_is_right(&self, chosen: &[String], text: Option<&str>) -> Option<bool> {
        let several = self.takes_several();
        let single = self.correct_answer.as_ref().filter(|answer| !several && !answer.is_empty());
        // One choice cannot meet two keys at once, so each of them is right for a single choice.
        let key: HashSet<_> = match single {
            Some(answer) => std::iter::once(answer).chain(self.correct_answers.iter().flatten()).collect(),
            None => self.key().iter().collect(),
        };
        let is_unknown = key.is_empty() || !key.iter().all(|id| self.has_choice(id));
        if is_unknown || (chosen.is_empty() && !text::is_blank(text.unwrap_or_default())) {
            return None;
        }
        let count = chosen.iter().collect::<HashSet<_>>().len();
        Some(count == if several { key.len() } else { 1 } && chosen.iter().all(|id| key.contains(id)))
    }

    fn blanks_are_right(&self, answers: &[String]) -> Option<bool> {
        let key = self.key();
        let count = self.blanks.as_ref().map_or(answers.len(), Vec::len);
        (!key.is_empty() && key.len() == count)
            .then(|| answers.len() == key.len() && answers.iter().zip(key).all(|(answer, key)| is_same(answer, key)))
    }

    fn rows_are_right(&self, rows: &[Row]) -> Option<bool> {
        let matches = self.correct_matches.as_ref().filter(|matches| !matches.is_empty());
        let key = matches.or(self.correct_answers.as_ref()).filter(|key| !key.is_empty())?;
        let fits = Some(key.len()) == self.items.as_ref().map(Vec::len) && key.iter().all(|id| self.has_choice(id));
        fits.then(|| rows.len() == key.len() && rows.iter().zip(key).all(|(row, id)| row.option_id == *id))
    }

    /// Right as a whole or not at all: what a near miss is worth, nobody could say.
    fn order_is_right(&self, items: &[String]) -> Option<bool> {
        let plain = |items: &[String]| items.iter().map(|item| text::trim(item).to_owned()).collect::<Vec<_>>();
        let sorted = |mut items: Vec<String>| {
            items.sort_unstable();
            items
        };
        let key = plain(self.correct_answers.as_deref().filter(|key| !key.is_empty())?);
        let fits = sorted(key.clone()) == sorted(plain(self.items.as_deref().unwrap_or_default()));
        fits.then(|| plain(items) == key)
    }
}

fn credit(is_right: bool) -> f64 {
    f64::from(u8::from(is_right))
}

/// Whether two texts are the same but for case and the space around them.
fn is_same(left: &str, right: &str) -> bool {
    text::trim(left).to_lowercase() == text::trim(right).to_lowercase()
}

/// What is known about one question once a quiz is handed in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Unanswered,
    Skipped,
    /// Settled by the key.
    Checked {
        is_correct: bool,
    },
    /// Waits for the tutor. It does not count as wrong.
    Pending,
    Graded {
        verdict: Verdict,
        note: Option<String>,
    },
}

impl Outcome {
    pub fn of(question: &Question, answer: Option<&str>, is_skipped: bool, grades: &[Grade]) -> Self {
        let checked = |credit: Option<f64>| credit.map(|credit| Self::Checked { is_correct: credit == 1.0 });
        let Some(answer) = answer.filter(|answer| !is_skipped && !text::is_blank(answer)) else {
            return if is_skipped { Self::Skipped } else { Self::Unanswered };
        };
        let known = checked(question.saved_credit(answer));
        // Nobody overrules the calculator.
        if let (Some(known), Some(_)) = (&known, &question.math_problem) {
            return known.clone();
        }
        match grades.iter().find(|grade| grade.question_id == question.id) {
            Some(Grade { verdict, note, .. }) => {
                Self::Graded { verdict: *verdict, note: note.clone().filter(|note| !note.is_empty()) }
            }
            None => known.unwrap_or(Self::Pending),
        }
    }

    /// The points, or nothing while nobody has decided.
    pub fn credit(&self) -> Option<f64> {
        match self {
            Self::Checked { is_correct } => Some(credit(*is_correct)),
            Self::Graded { verdict, .. } => Some(verdict.credit()),
            Self::Skipped => Some(0.0),
            Self::Unanswered | Self::Pending => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub total: usize,
    pub answered: usize,
    pub skipped: usize,
    /// Questions with an outcome. The score counts only these.
    pub decided: usize,
    pub pending: usize,
    #[serde(serialize_with = "number::write")]
    pub earned: f64,
    pub correct: usize,
    /// Of the decided questions. Zero while everything waits.
    #[serde(serialize_with = "number::write")]
    pub percentage: f64,
}

impl Summary {
    /// `answers` holds the saved text of each answer under the name of its question.
    pub fn of(questions: &[Question], answers: &HashMap<String, String>, skipped: &[String], grades: &[Grade]) -> Self {
        let mut summary =
            Self { total: questions.len(), skipped: skipped.iter().collect::<HashSet<_>>().len(), ..Self::default() };
        for question in questions {
            let answer = answers.get(&question.id).map(String::as_str);
            let outcome = Outcome::of(question, answer, skipped.contains(&question.id), grades);
            summary.answered += usize::from(!matches!(outcome, Outcome::Unanswered | Outcome::Skipped));
            summary.pending += usize::from(outcome == Outcome::Pending);
            if let Some(credit) = outcome.credit() {
                summary.decided += 1;
                summary.earned += credit;
                summary.correct += usize::from(credit == 1.0);
            }
        }
        if summary.decided > 0 {
            summary.percentage = number::round(summary.earned / summary.decided as f64 * 100.0);
        }
        summary
    }
}

/// The name of one handed-in quiz, for the tool that grades it and for the card
/// that shows the grades. Nearly every lesson calls its quiz `quiz`, so the name
/// of the document is part of it.
pub fn result_id(document: &str, node: &str) -> String {
    format!("{}-{}-result", text::cut(node, 100), text::hash(&format!("{document}:{node}")))
}
