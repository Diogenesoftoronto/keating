//! Work that the learner does away from the lesson and hands in.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{MAX_MARKDOWN, MAX_TEXT, Progress, diagram::Spec};
use crate::fields::{Fields, amount, any_text, are_distinct, id, list, moment, one_of, record, text, within};

#[derive(Debug, Clone, PartialEq)]
pub struct Task {
    pub id: String,
    pub kind: TaskKind,
    pub title: String,
    /// The task itself, as Markdown.
    pub brief: String,
    /// What the work is judged by. For a person, these are the sources about them.
    pub criteria: Vec<String>,
    /// Steps, exercises or questions, depending on the kind.
    pub items: Option<Vec<TaskItem>>,
    pub estimated_minutes: Option<f64>,
    /// Late work is still accepted.
    pub due_at: Option<String>,
    /// Before this moment the task can be read, but not handed in.
    pub available_from: Option<String>,
    /// Which draft this is, counted from one.
    pub round: Option<f64>,
    pub submission: Option<Submission>,
    /// The diagram to draw, when the task is one.
    pub diagram: Option<Spec>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskKind {
    /// One piece of work.
    Assignment,
    Practice,
    /// A longer text, revised in rounds.
    Draft,
    /// Evidence to collect from the world.
    Fieldwork,
    /// An idea to take to other people.
    Connect,
    /// A person to learn from.
    Person,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    pub detail: Option<String>,
    pub status: Option<Progress>,
    /// What the learner wrote down while doing it.
    pub note: Option<String>,
}

/// How the work is handed in.
#[derive(Debug, Clone, PartialEq)]
pub struct Submission {
    pub format: SubmissionFormat,
    pub label: Option<String>,
    pub placeholder: Option<String>,
    /// How long a draft should be. It is advice and no rule.
    pub target_words: Option<f64>,
    pub capture: Option<Capture>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SubmissionFormat {
    Text,
    Link,
    /// Nothing is handed in. The items show what is done.
    None,
}

/// A recording to make.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Capture {
    pub kind: CaptureKind,
    pub time_limit_seconds: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CaptureKind {
    Audio,
    Video,
}

impl Task {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let item = |value: &Value| {
            record(value, |fields| {
                Some(TaskItem {
                    id: fields.get("id", id)?,
                    title: fields.get("title", text(512))?,
                    detail: fields.maybe("detail", any_text(MAX_TEXT))?,
                    status: fields.maybe("status", one_of)?,
                    note: fields.maybe("note", any_text(MAX_TEXT))?,
                })
            })
        };
        let task = Self {
            id: fields.get("id", id)?,
            kind: fields.get("kind", one_of)?,
            title: fields.get("title", text(512))?,
            brief: fields.get("brief", text(MAX_MARKDOWN))?,
            criteria: fields.maybe("criteria", list(32, text(2048)))?.unwrap_or_default(),
            items: fields.maybe("items", list(64, item))?,
            estimated_minutes: fields.maybe("estimatedMinutes", amount(100_000.0))?,
            due_at: fields.maybe("dueAt", moment)?,
            available_from: fields.maybe("availableFrom", moment)?,
            round: fields.maybe("round", amount(1000.0))?,
            submission: fields.maybe("submission", Submission::read)?,
            diagram: fields.maybe("diagram", Spec::read)?,
        };
        let is_written =
            |submission: &Submission| submission.format == SubmissionFormat::Text && submission.capture.is_none();
        let is_whole = are_distinct(task.items.iter().flatten().map(|item| item.id.as_str()))
            && (task.diagram.is_none() || task.submission.as_ref().is_some_and(is_written));
        is_whole.then_some(task)
    }
}

impl Submission {
    fn read(value: &Value) -> Option<Self> {
        let capture = |value: &Value| {
            record(value, |fields| {
                Some(Capture {
                    kind: fields.get("kind", one_of)?,
                    time_limit_seconds: fields.maybe("timeLimitSeconds", within(1, 180))?,
                })
            })
        };
        let submission = record(value, |fields| {
            Some(Self {
                format: fields.get("format", one_of)?,
                label: fields.maybe("label", any_text(512))?,
                placeholder: fields.maybe("placeholder", any_text(4096))?,
                target_words: fields.maybe("targetWords", amount(100_000.0))?,
                capture: fields.maybe("capture", capture)?,
            })
        })?;
        (submission.capture.is_none() || submission.format == SubmissionFormat::Text).then_some(submission)
    }
}
