//! Questions, the learner's answers to them, and what an answer is worth.

mod answer;
mod draft;
mod grade;
pub mod math;
mod typed;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    document::citation::{self, Citation},
    fields::{Fields, any_text, are_distinct, flag, id, list, number, one_of, record, some, text, whole},
};
pub use answer::{Answer, Piece, Response, Row, pieces};
pub use draft::Draft;
pub use grade::{Grade, Outcome, Summary, Verdict, result_id};
use math::Problem;

pub(crate) const MAX_CHOICES: usize = 32;
pub(crate) const MAX_QUESTIONS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Choice,
    Text,
    Blanks,
    Classification,
    Matching,
    MultipleChoice,
    MultiSelect,
    TrueFalse,
    FillIn,
    ShortAnswer,
    Transfer,
    Slider,
    Dropdown,
    Ordering,
}

/// What an answer shows about the learner when it is right.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Recall,
    Comprehension,
    Application,
    Analysis,
    Transfer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Blank {
    pub placeholder: Option<String>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Question {
    pub id: String,
    pub prompt: String,
    pub kind: Option<Kind>,
    pub level: Option<Level>,
    pub header: Option<String>,
    pub hint: Option<String>,
    pub choices: Option<Vec<Choice>>,
    /// The rows to classify, to match or to put in order.
    pub items: Option<Vec<String>>,
    pub blanks: Option<Vec<Blank>>,
    /// Whether the learner may write an answer beside the choices.
    pub allow_text: Option<bool>,
    pub multi_select: Option<bool>,
    pub require_reasons: Option<bool>,
    /// Whether a choice belongs to one row only. It does when nothing is said.
    pub unique_matches: Option<bool>,
    pub item_label: Option<String>,
    pub choice_label: Option<String>,
    pub reason_label: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    /// Seconds for this question. Zero means that there is no limit.
    pub time_limit: Option<u64>,
    pub correct_answer: Option<String>,
    pub correct_answers: Option<Vec<String>>,
    pub correct_matches: Option<Vec<String>>,
    pub explanation: Option<String>,
    pub rubric: Option<String>,
    pub math_problem: Option<Problem>,
    /// Lines of source code that settle the answer. They are shown after it, because a path can give it away.
    pub citations: Vec<Citation>,
}

impl Choice {
    pub(crate) fn read(value: &Value) -> Option<Self> {
        record(value, |fields| Some(Self { id: fields.get("id", id)?, label: fields.get("label", text(512))? }))
    }
}

impl Question {
    /// Reads a question of a quiz or a group, or nothing when it breaks a rule.
    pub fn read(value: &Value) -> Option<Self> {
        record(value, Self::read_fields)
    }

    pub(crate) fn read_fields(fields: &Fields) -> Option<Self> {
        let long = || any_text(4096);
        let blank = |value: &Value| {
            record(value, |fields| {
                Some(Blank {
                    placeholder: fields.maybe("placeholder", any_text(512))?,
                    hint: fields.maybe("hint", any_text(1024))?,
                })
            })
        };
        let question = Self {
            id: fields.get("id", id)?,
            prompt: fields.get("prompt", text(4096))?,
            kind: fields.maybe("kind", one_of)?,
            level: fields.maybe("level", one_of)?,
            header: fields.maybe("header", long())?,
            hint: fields.maybe("hint", long())?,
            choices: fields.maybe("choices", some(MAX_CHOICES, Choice::read))?,
            items: fields.maybe("items", some(MAX_CHOICES, text(2048)))?,
            blanks: fields.maybe("blanks", list(MAX_CHOICES, blank))?,
            allow_text: fields.maybe("allowText", flag)?,
            multi_select: fields.maybe("multiSelect", flag)?,
            require_reasons: fields.maybe("requireReasons", flag)?,
            unique_matches: fields.maybe("uniqueMatches", flag)?,
            item_label: fields.maybe("itemLabel", long())?,
            choice_label: fields.maybe("choiceLabel", long())?,
            reason_label: fields.maybe("reasonLabel", long())?,
            min: fields.maybe("min", number)?,
            max: fields.maybe("max", number)?,
            step: fields.maybe("step", number)?,
            time_limit: fields.maybe("timeLimit", whole)?,
            correct_answer: fields.maybe("correctAnswer", long())?,
            correct_answers: fields.maybe("correctAnswers", list(MAX_CHOICES, long()))?,
            correct_matches: fields.maybe("correctMatches", list(MAX_CHOICES, long()))?,
            explanation: fields.maybe("explanation", any_text(8192))?,
            rubric: fields.maybe("rubric", any_text(8192))?,
            math_problem: fields.maybe("mathProblem", Problem::read)?,
            citations: fields.maybe("citations", list(citation::MAX, Citation::read))?.unwrap_or_default(),
        };
        question.fits_together().then_some(question)
    }

    fn fits_together(&self) -> bool {
        use Kind::*;
        let has_choices = self.choices.is_some();
        let has_what_it_needs = match self.kind {
            Some(Classification | Matching) => has_choices && self.items.is_some(),
            Some(Ordering) => self.items.is_some(),
            Some(Choice | MultipleChoice | MultiSelect | Dropdown) => has_choices || self.allow_text == Some(true),
            _ => true,
        };
        let matches_exist = || {
            let Some(matches) = self.correct_matches.as_ref().filter(|_| self.kind == Some(Matching)) else {
                return true;
            };
            Some(matches.len()) == self.items.as_ref().map(Vec::len) && matches.iter().all(|id| self.has_choice(id))
        };
        // A key that the verifier does not accept is the author's mistake. The question must not be asked.
        let is_solved = self.math_problem.as_ref().is_none_or(|problem| {
            self.prompt == problem.prompt() && problem.accepts_key(self.correct_answer.as_deref().unwrap_or_default())
        });
        has_what_it_needs
            && matches_exist()
            && is_solved
            && are_distinct(self.choices.iter().flatten().map(|choice| choice.id.as_str()))
            && (self.multi_select != Some(true) || has_choices)
            && self.min.zip(self.max).is_none_or(|(min, max)| min < max)
            && self.step.is_none_or(|step| step > 0.0)
    }

    pub fn has_choice(&self, id: &str) -> bool {
        self.choices.iter().flatten().any(|choice| choice.id == id)
    }
}
