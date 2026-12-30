//! What a learner does with an activity, in the form in which all of Keating's
//! apps save it. The Rust version of the actions in
//! `packages/learner-contracts/src/ui.ts`.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::diagram;
use crate::{
    document::{
        Document, Lifecycle, MAX_RESOURCE, MAX_TEXT, Node, Simulation,
        interactive::{InteractiveKind, Share},
        lab::{Adapter, Check, Checkpoint},
        manipulative::State,
        plan::Card,
        practice::LanguagePractice,
        task::SubmissionFormat,
    },
    fields::{
        Fields, amount, any_text, are_distinct, flag, id, list, number, one_of, record, some, text, whole, within,
    },
    json,
    question::{Answer, Kind, MAX_CHOICES, MAX_QUESTIONS, Question, Response, Row},
    text,
};

const MAX_ANSWER: usize = 8192;

/// One thing that a learner did.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Deed {
    /// The answer to one question that has no choices, or the learner's own words instead of a choice.
    SubmitAnswer {
        answer: Submitted,
    },
    ChooseOption {
        option_ids: Vec<String>,
    },
    SubmitQuestionGroup {
        responses: Vec<Response>,
    },
    CompleteQuiz(QuizResult),
    CompleteGoalStep {
        step_id: String,
    },
    CompletePlanItem {
        item_id: String,
        completed: bool,
    },
    UpdateNotes {
        value: String,
    },
    RateCard {
        card_id: String,
        rating: u8,
    },
    CompleteDeck {
        ratings: Vec<CardRating>,
        summary: DeckSummary,
    },
    SaveArtifact,
    /// Asks for a failed activity again.
    Retry,
    OpenHandoff,
    CompleteTaskItem {
        item_id: String,
        completed: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
    },
    SubmitTask(TaskWork),
    ObserveLab {
        attempt_id: String,
        checkpoint_id: String,
        passed: bool,
        evidence: String,
        observation: Observation,
    },
    RunCodingChallenge {
        run_id: String,
        code: String,
        cases: Vec<TestResult>,
        duration_ms: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        timing: Option<CodingTiming>,
    },
    CompleteLanguagePractice(PracticeResult),
    ShareSimulation(SimulationShare),
    ShareManipulative {
        state: State,
    },
    ShareInteractive {
        kind: InteractiveKind,
        share: Share,
    },
}

/// An answer to one question as it is saved: a text, one text for each gap or row, or a choice for each row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Submitted {
    Text(String),
    Texts(Vec<String>),
    Rows(Vec<Row>),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizResult {
    /// The name under which the tutor grades it: `question::result_id`.
    pub result_id: String,
    pub answers: Vec<QuizAnswer>,
    /// How many answers the key calls right.
    pub score: f64,
    pub partial_credit_points: f64,
    pub partial_credits: BTreeMap<String, f64>,
    pub timing: QuizTiming,
    pub flagged_question_ids: Vec<String>,
    /// Answers that wait for the tutor.
    pub pending_grade_question_ids: Vec<String>,
    pub skipped_question_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timed_out_question_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exam_timed_out: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizAnswer {
    pub question_id: String,
    /// `Answer::saved`.
    pub answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizTiming {
    pub total_ms: u64,
    /// Only questions that the learner looked at.
    pub per_question_ms: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardRating {
    pub card_id: String,
    pub rating: u8,
    pub applied_interval_days: f64,
    pub ease_after: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DeckSummary {
    pub reviewed: u64,
    pub lapses: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TaskWork {
    pub submission: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Attachment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<f64>,
}

/// A file that belongs to a piece of work. The file itself stays on this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Observation {
    Output {
        stdout: String,
        exit_code: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        truncated: Option<bool>,
    },
    Notes {
        notes: Vec<u64>,
        input: Input,
    },
    Range {
        value: f64,
        input: Input,
    },
}

/// Where a note or a reading came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Input {
    Device,
    /// The keyboard on the screen.
    Screen,
    /// Notes from both.
    Mixed,
    /// A reading that the learner typed.
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub test_id: String,
    pub passed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Time at work in the open exercise, without pauses and without the runs themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingTiming {
    pub working_ms: u64,
    pub since_last_run_ms: u64,
    pub run_number: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeResult {
    pub rounds: Vec<RoundResult>,
    pub correct: u64,
    pub objective_total: u64,
    pub pronunciation_practiced: u64,
    pub total_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundResult {
    pub round_id: String,
    pub outcome: RoundOutcome,
    pub attempts: u64,
    pub time_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundOutcome {
    Correct,
    Retry,
    /// Spoken. Nobody listened, so it has no grade.
    Practiced,
    Skipped,
}

/// The settings at which a learner left a simulation, and what it showed there.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulationShare {
    pub parameters: Vec<SharedParameter>,
    pub readouts: Vec<SharedReadout>,
    pub changed_parameter_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_parameter_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_readout_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedParameter {
    pub parameter_id: String,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedReadout {
    pub readout_id: String,
    /// Nothing where the simulation has no finite value.
    pub value: Option<f64>,
}

/// A deed together with the document it belongs to.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    json: Value,
    pub document_id: String,
    pub document_revision: u64,
    /// Made from everything else in the action. The same deed never counts twice.
    pub key: String,
    /// The node, or the question of a quiz. Empty for `Retry`.
    pub node_id: String,
    pub deed: Deed,
}

impl Action {
    /// Nothing when the deed breaks a rule, for example a text that is too long.
    pub fn new(document: &Document, node_id: &str, deed: &Deed) -> Option<Self> {
        let mut action = deed.intent(node_id);
        let key = Self::key(&document.id, document.revision, &action);
        action["schemaVersion"] = 1.into();
        action["documentId"] = document.id.as_str().into();
        action["documentRevision"] = document.revision.into();
        action["idempotencyKey"] = key.into();
        Self::read(action)
    }

    fn key(document_id: &str, revision: u64, intent: &Value) -> String {
        let made_from = json!({"documentId": document_id, "documentRevision": revision, "intent": intent});
        format!("web-ui-{}", text::hash(&json::stable(&made_from)))
    }

    pub fn read(json: Value) -> Option<Self> {
        let action = record(&json, |fields| {
            fields.get("schemaVersion", within(1, 1))?;
            let kind = fields.raw("type")?.as_str()?;
            Some(Self {
                json: Value::Null,
                document_id: fields.get("documentId", id)?,
                document_revision: fields.get("documentRevision", whole)?,
                key: fields.get("idempotencyKey", id)?,
                node_id: if kind == "retry" { String::new() } else { fields.get("nodeId", id)? },
                deed: Deed::read(kind, fields)?,
            })
        })?;
        Some(Self { json, ..action })
    }

    pub fn json(&self) -> &Value {
        &self.json
    }

    /// The text that shows whether two actions are the same one.
    pub fn fingerprint(&self) -> String {
        json::canonical(&self.json)
    }

    /// The same action for the same document under another name.
    pub(super) fn renamed(&self, document_id: &str) -> Option<Self> {
        let mut intent = self.json.clone();
        let fields = intent.as_object_mut()?;
        for base in ["schemaVersion", "documentId", "documentRevision", "idempotencyKey"] {
            fields.shift_remove(base);
        }
        let mut json = self.json.clone();
        json["idempotencyKey"] = Self::key(document_id, self.document_revision, &intent).into();
        json["documentId"] = document_id.into();
        Self::read(json)
    }
}

impl Deed {
    /// The deed on a node as the web app keeps it before it is done.
    pub fn intent(&self, node_id: &str) -> Value {
        let Value::Object(mut fields) = json::plain(serde_json::to_value(self).unwrap_or_default()) else {
            return Value::Null;
        };
        if *self != Self::Retry {
            fields.shift_insert(1, "nodeId".to_owned(), node_id.into());
        }
        fields.into()
    }

    /// Reads a deed that was kept, with the node it is for.
    pub fn read_intent(intent: &Value) -> Option<(String, Self)> {
        record(intent, |fields| {
            let kind = fields.raw("type")?.as_str()?;
            let node_id = if kind == "retry" { String::new() } else { fields.get("nodeId", id)? };
            Some((node_id, Self::read(kind, fields)?))
        })
    }

    fn read(kind: &str, fields: &Fields) -> Option<Self> {
        let ids = |limit: usize| move |value: &Value| list(limit, id)(value).filter(|ids| are_distinct(ids));
        Some(match kind {
            "submit-answer" => Self::SubmitAnswer { answer: fields.get("answer", Submitted::read)? },
            "choose-option" => Self::ChooseOption {
                option_ids: fields.get("optionIds", ids(MAX_CHOICES)).filter(|ids| !ids.is_empty())?,
            },
            "submit-question-group" => {
                Self::SubmitQuestionGroup { responses: fields.get("responses", some(MAX_QUESTIONS, Response::read))? }
            }
            "complete-quiz" => {
                let ids = || ids(MAX_QUESTIONS);
                let answer = |value: &Value| {
                    record(value, |fields| {
                        Some(QuizAnswer {
                            question_id: fields.get("questionId", id)?,
                            answer: fields.get("answer", any_text(MAX_ANSWER))?,
                        })
                    })
                };
                let timing = |value: &Value| {
                    record(value, |fields| {
                        Some(QuizTiming {
                            total_ms: fields.get("totalMs", whole)?,
                            per_question_ms: fields.get("perQuestionMs", by_id(whole))?,
                        })
                    })
                };
                let result = QuizResult {
                    result_id: fields.get("resultId", id)?,
                    answers: fields.get("answers", list(MAX_QUESTIONS, answer))?,
                    score: fields.get("score", amount(f64::MAX))?,
                    partial_credit_points: fields.get("partialCreditPoints", amount(f64::MAX))?,
                    partial_credits: fields.get("partialCredits", by_id(amount(1.0)))?,
                    timing: fields.get("timing", timing)?,
                    flagged_question_ids: fields.get("flaggedQuestionIds", ids())?,
                    pending_grade_question_ids: fields.get("pendingGradeQuestionIds", ids())?,
                    skipped_question_ids: fields.get("skippedQuestionIds", ids())?,
                    timed_out_question_ids: fields.maybe("timedOutQuestionIds", ids())?,
                    exam_timed_out: fields.maybe("examTimedOut", flag)?,
                };
                are_distinct(result.answers.iter().map(|answer| &answer.question_id))
                    .then_some(Self::CompleteQuiz(result))?
            }
            "complete-goal-step" => Self::CompleteGoalStep { step_id: fields.get("stepId", id)? },
            "complete-plan-item" => {
                Self::CompletePlanItem { item_id: fields.get("itemId", id)?, completed: fields.get("completed", flag)? }
            }
            "update-notes" => Self::UpdateNotes { value: fields.get("value", any_text(MAX_RESOURCE))? },
            "rate-card" => Self::RateCard { card_id: fields.get("cardId", id)?, rating: fields.get("rating", rating)? },
            "complete-deck" => {
                let card = |value: &Value| {
                    record(value, |fields| {
                        Some(CardRating {
                            card_id: fields.get("cardId", id)?,
                            rating: fields.get("rating", rating)?,
                            applied_interval_days: fields.get("appliedIntervalDays", amount(f64::MAX))?,
                            ease_after: fields.get("easeAfter", amount(f64::MAX))?,
                        })
                    })
                };
                let summary = |value: &Value| {
                    record(value, |fields| {
                        Some(DeckSummary {
                            reviewed: fields.get("reviewed", whole)?,
                            lapses: fields.get("lapses", whole)?,
                        })
                    })
                };
                let ratings = fields.get("ratings", list(256, card))?;
                are_distinct(ratings.iter().map(|rating| &rating.card_id)).then_some(())?;
                Self::CompleteDeck { ratings, summary: fields.get("summary", summary)? }
            }
            "save-artifact" => Self::SaveArtifact,
            "retry" => Self::Retry,
            "open-handoff" => Self::OpenHandoff,
            "complete-task-item" => Self::CompleteTaskItem {
                item_id: fields.get("itemId", id)?,
                completed: fields.get("completed", flag)?,
                note: fields.maybe("note", any_text(MAX_TEXT))?,
            },
            "submit-task" => Self::SubmitTask(TaskWork {
                submission: fields.get("submission", any_text(MAX_RESOURCE))?,
                attachments: fields.maybe("attachments", list(10, Attachment::read))?,
                round: fields.maybe("round", amount(1000.0))?,
            }),
            "observe-lab" => Self::ObserveLab {
                attempt_id: fields.get("attemptId", id)?,
                checkpoint_id: fields.get("checkpointId", id)?,
                passed: fields.get("passed", flag)?,
                evidence: fields.get("evidence", text(4096))?,
                observation: fields.get("observation", Observation::read)?,
            },
            "run-coding-challenge" => {
                let cases = fields.get("cases", some(24, TestResult::read))?;
                are_distinct(cases.iter().map(|case| &case.test_id)).then_some(())?;
                Self::RunCodingChallenge {
                    run_id: fields.get("runId", id)?,
                    code: fields.get("code", text(32_768))?,
                    cases,
                    duration_ms: fields.get("durationMs", amount(f64::MAX))?,
                    timing: fields.maybe("timing", CodingTiming::read)?,
                }
            }
            "complete-language-practice" => Self::CompleteLanguagePractice(PracticeResult::read(fields)?),
            "share-simulation" => Self::ShareSimulation(SimulationShare::read(fields)?),
            "share-manipulative" => Self::ShareManipulative { state: fields.get("state", State::read)? },
            "share-interactive" => {
                Self::ShareInteractive { kind: fields.get("kind", one_of)?, share: fields.get("share", Share::read)? }
            }
            _ => return None,
        })
    }
}

fn rating(value: &Value) -> Option<u8> {
    within(0, 3)(value).map(|rating| rating as u8)
}

/// A record whose fields are named after questions.
fn by_id<T>(read: impl Fn(&Value) -> Option<T>) -> impl Fn(&Value) -> Option<BTreeMap<String, T>> {
    move |value| {
        let entry = |(name, value): (&String, &Value)| Some((id(&Value::from(name.as_str()))?, read(value)?));
        value.as_object()?.iter().map(entry).collect()
    }
}

impl Submitted {
    fn read(value: &Value) -> Option<Self> {
        let words = || any_text(MAX_ANSWER);
        if value.is_string() {
            return words()(value).map(Self::Text);
        }
        let texts = some(MAX_CHOICES, words())(value).map(Self::Texts);
        texts.or_else(|| some(MAX_CHOICES, Row::read)(value).map(Self::Rows))
    }
}

impl From<Answer> for Deed {
    /// The deed that hands in the answer to a question which stands alone.
    fn from(answer: Answer) -> Self {
        let answer = match answer {
            Answer::Choice { option_ids, text: Some(text) } if option_ids.is_empty() && !text::is_blank(&text) => {
                Submitted::Text(text)
            }
            Answer::Choice { option_ids, .. } => return Self::ChooseOption { option_ids },
            Answer::Text { answer } => Submitted::Text(answer),
            Answer::Blanks { answers } => Submitted::Texts(answers),
            Answer::Order { items } => Submitted::Texts(items),
            Answer::Rows { rows } => Submitted::Rows(rows),
        };
        Self::SubmitAnswer { answer }
    }
}

impl Deed {
    /// The answer in a deed on this question.
    pub fn answer(&self, question: &Question) -> Option<Answer> {
        Some(match self {
            Self::ChooseOption { option_ids } => Answer::Choice { option_ids: option_ids.clone(), text: None },
            Self::SubmitAnswer { answer } => match answer.clone() {
                Submitted::Text(answer) if question.choices.is_some() => {
                    Answer::Choice { option_ids: vec![], text: Some(answer) }
                }
                Submitted::Text(answer) => Answer::Text { answer },
                Submitted::Rows(rows) => Answer::Rows { rows },
                Submitted::Texts(items) if question.kind == Some(Kind::Ordering) => Answer::Order { items },
                Submitted::Texts(answers) => Answer::Blanks { answers },
            },
            _ => return None,
        })
    }
}

impl Attachment {
    /// The most that one file can have, in bytes.
    pub const MAX_SIZE: u64 = 25 * 1024 * 1024;
    /// The longest name of a file, in the units of JavaScript.
    pub const MAX_NAME: usize = 255;

    pub fn read(value: &Value) -> Option<Self> {
        let attachment = record(value, |fields| {
            Some(Self {
                id: fields.get("id", id)?,
                name: fields.get("name", text(Self::MAX_NAME))?,
                mime_type: fields.get("mimeType", text(160))?,
                size_bytes: fields.get("sizeBytes", within(1, Self::MAX_SIZE))?,
            })
        })?;
        Self::is_id(&attachment.id).then_some(attachment)
    }

    /// Whether Keating gives such names. They are safe as the name of a file.
    pub fn is_id(text: &str) -> bool {
        text.strip_prefix("attachment_")
            .is_some_and(|name| name.len() == 32 && name.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
    }
}

impl Observation {
    fn read(value: &Value) -> Option<Self> {
        let input = |fields: &Fields, allowed: &[Input]| {
            fields.get("input", one_of).filter(|input: &Input| allowed.contains(input))
        };
        record(value, |fields| {
            Some(match fields.raw("kind")?.as_str()? {
                "output" => Self::Output {
                    stdout: fields.get("stdout", any_text(8194))?,
                    exit_code: fields.get("exitCode", within(0, 255))?,
                    truncated: fields.maybe("truncated", flag)?,
                },
                "notes" => Self::Notes {
                    notes: fields.get("notes", some(64, within(0, 127)))?,
                    input: input(fields, &[Input::Device, Input::Screen, Input::Mixed])?,
                },
                "range" => Self::Range {
                    value: fields.get("value", number)?,
                    input: input(fields, &[Input::Device, Input::Manual])?,
                },
                _ => return None,
            })
        })
    }

    /// Whether an attempt meets a checkpoint of a lab.
    pub fn meets(&self, adapter: &Adapter, checkpoint: &Checkpoint) -> bool {
        fn line(text: &str) -> &str {
            text.strip_suffix('\n').map_or(text, |text| text.strip_suffix('\r').unwrap_or(text))
        }
        match (adapter, &checkpoint.check, self) {
            (
                Adapter::Program { .. } | Adapter::WebAssembly { .. },
                Check::Output { stdout, exit_code },
                Self::Output { stdout: found, exit_code: code, truncated },
            ) => *truncated != Some(true) && exit_code == code && line(stdout) == line(found),
            (Adapter::Midi { require_device }, Check::Notes(wanted), Self::Notes { notes, input }) => {
                (!require_device || *input == Input::Device) && wanted == notes
            }
            (Adapter::Serial { require_device, .. }, Check::Range { min, max }, Self::Range { value, input }) => {
                (!require_device || *input == Input::Device) && (min..=max).contains(&value)
            }
            _ => false,
        }
    }

    fn is_for(&self, check: &Check) -> bool {
        matches!(
            (self, check),
            (Self::Output { .. }, Check::Output { .. })
                | (Self::Notes { .. }, Check::Notes(_))
                | (Self::Range { .. }, Check::Range { .. })
        )
    }
}

impl TestResult {
    fn read(value: &Value) -> Option<Self> {
        let result = record(value, |fields| {
            Some(Self {
                test_id: fields.get("testId", id)?,
                passed: fields.get("passed", flag)?,
                actual: fields.maybe("actual", any_text(4096))?,
                error: fields.maybe("error", text(400))?,
            })
        })?;
        (result.error.is_none() || !result.passed).then_some(result)
    }
}

impl CodingTiming {
    fn read(value: &Value) -> Option<Self> {
        let timing = record(value, |fields| {
            Some(Self {
                working_ms: fields.get("workingMs", whole)?,
                since_last_run_ms: fields.get("sinceLastRunMs", whole)?,
                run_number: fields.get("runNumber", whole)?,
            })
        })?;
        (timing.since_last_run_ms <= timing.working_ms && timing.run_number > 0).then_some(timing)
    }
}

impl PracticeResult {
    fn read(fields: &Fields) -> Option<Self> {
        let round = |value: &Value| {
            let round = record(value, |fields| {
                Some(RoundResult {
                    round_id: fields.get("roundId", id)?,
                    outcome: fields.get("outcome", one_of)?,
                    attempts: fields.get("attempts", within(0, 1000))?,
                    time_ms: fields.get("timeMs", whole)?,
                    answer: fields.maybe("answer", any_text(4096))?,
                })
            })?;
            (round.outcome == RoundOutcome::Skipped || round.attempts > 0).then_some(round)
        };
        let result = Self {
            rounds: fields.get("rounds", some(16, round))?,
            correct: fields.get("correct", whole)?,
            objective_total: fields.get("objectiveTotal", whole)?,
            pronunciation_practiced: fields.get("pronunciationPracticed", whole)?,
            total_ms: fields.get("totalMs", whole)?,
        };
        let count = |outcome| result.rounds.iter().filter(|round| round.outcome == outcome).count() as u64;
        let is_whole = are_distinct(result.rounds.iter().map(|round| &round.round_id))
            && result.correct <= result.objective_total
            && result.objective_total.saturating_add(result.pronunciation_practiced) <= result.rounds.len() as u64
            && result.correct == count(RoundOutcome::Correct)
            && result.pronunciation_practiced == count(RoundOutcome::Practiced)
            && result.rounds.iter().map(|round| round.time_ms).fold(0, u64::saturating_add) <= result.total_ms;
        is_whole.then_some(result)
    }

    fn fits(&self, practice: &LanguagePractice) -> bool {
        let checked = practice.rounds.iter().filter(|round| !round.is_spoken()).count() as u64;
        self.rounds.len() == practice.rounds.len()
            && self.objective_total == checked
            && self.rounds.iter().zip(&practice.rounds).all(|(result, round)| {
                let is_right = || result.answer.as_ref().map(|answer| round.accepts(answer));
                let fits = match result.outcome {
                    _ if round.is_spoken() && result.answer.is_some() => false,
                    RoundOutcome::Skipped => true,
                    RoundOutcome::Practiced => round.is_spoken(),
                    RoundOutcome::Correct => is_right() == Some(true),
                    RoundOutcome::Retry => is_right() == Some(false),
                };
                result.round_id == round.id && fits
            })
    }
}

impl SimulationShare {
    fn read(fields: &Fields) -> Option<Self> {
        let parameter = |value: &Value| {
            record(value, |fields| {
                Some(SharedParameter {
                    parameter_id: fields.get("parameterId", id)?,
                    value: fields.get("value", number)?,
                })
            })
        };
        let readout = |value: &Value| {
            let value_or_none = |value: &Value| if value.is_null() { Some(None) } else { number(value).map(Some) };
            record(value, |fields| {
                Some(SharedReadout {
                    readout_id: fields.get("readoutId", id)?,
                    value: fields.get("value", value_or_none)?,
                })
            })
        };
        let any = |value: &Value| value.as_str().map(ToOwned::to_owned);
        let share = Self {
            parameters: fields.get("parameters", some(8, parameter))?,
            readouts: fields.get("readouts", some(8, readout))?,
            changed_parameter_ids: fields.get("changedParameterIds", list(8, id))?,
            selected_parameter_id: fields.maybe("selectedParameterId", any)?,
            selected_readout_id: fields.maybe("selectedReadoutId", any)?,
        };
        let parameters: HashSet<_> = share.parameters.iter().map(|part| &part.parameter_id).collect();
        let readouts: HashSet<_> = share.readouts.iter().map(|part| &part.readout_id).collect();
        let is_whole = parameters.len() == share.parameters.len()
            && readouts.len() == share.readouts.len()
            && are_distinct(&share.changed_parameter_ids)
            && share.changed_parameter_ids.iter().all(|id| parameters.contains(id))
            && share.selected_parameter_id.as_ref().is_none_or(|id| parameters.contains(id))
            && share.selected_readout_id.as_ref().is_none_or(|id| readouts.contains(id));
        is_whole.then_some(share)
    }

    /// Whether the simulation really shows this at these settings.
    fn fits(&self, simulation: &Simulation) -> bool {
        let Simulation { parameters, readouts, .. } = simulation;
        let values: Vec<_> = self.parameters.iter().map(|shared| shared.value).collect();
        let changed = parameters.iter().zip(&values).filter(|(parameter, value)| parameter.value != **value);
        self.parameters.len() == parameters.len()
            && self.readouts.len() == readouts.len()
            && self.parameters.iter().zip(parameters).all(|(shared, parameter)| {
                shared.parameter_id == parameter.id && (parameter.min..=parameter.max).contains(&shared.value)
            })
            && changed.map(|(parameter, _)| &parameter.id).eq(&self.changed_parameter_ids)
            && self.readouts.iter().zip(readouts).all(|(shared, readout)| {
                shared.readout_id == readout.id && shared.value == readout.expression.value(&values)
            })
    }
}

/// Whether these names stand in the order of the document, none of them twice.
fn is_in_order<'a>(names: impl Iterator<Item = &'a String>, order: impl Iterator<Item = &'a String>) -> bool {
    let places: HashMap<_, _> = order.enumerate().map(|(place, name)| (name, place)).collect();
    let places: Option<Vec<_>> = names.map(|name| places.get(name)).collect();
    places.is_some_and(|places| places.is_sorted_by(|left, right| left < right))
}

fn is_rearranged(items: &[String], question: &Question) -> bool {
    let sorted = |items: &[String]| {
        let mut items = items.to_vec();
        items.sort_unstable();
        items
    };
    question.items.as_ref().is_some_and(|rows| sorted(rows) == sorted(items))
}

/// Whether every row of the question has a choice, and a reason where one is wanted.
fn are_rows_of(rows: &[Row], question: &Question) -> bool {
    let is_single = question.kind == Some(Kind::Matching) && question.unique_matches != Some(false);
    let is_reasoned = |row: &Row| {
        question.require_reasons != Some(true) || row.reason.as_ref().is_some_and(|reason| !text::is_blank(reason))
    };
    question.items.as_ref().is_some_and(|items| {
        rows.len() == items.len()
            && rows
                .iter()
                .zip(items)
                .all(|(row, item)| row.item == *item && question.has_choice(&row.option_id) && is_reasoned(row))
    }) && (!is_single || are_distinct(rows.iter().map(|row| &row.option_id)))
}

/// Whether this can be the answer to a question in a group.
fn is_answer_to(answer: &Answer, question: &Question) -> bool {
    use Kind::*;
    match (answer, question.kind) {
        (Answer::Order { items }, Some(Ordering)) => is_rearranged(items, question),
        (Answer::Rows { rows }, Some(Classification | Matching)) => are_rows_of(rows, question),
        (Answer::Blanks { answers }, Some(Blanks | FillIn)) => {
            question.blanks.as_ref().is_none_or(|blanks| blanks.len() == answers.len())
        }
        (_, Some(Ordering | Classification | Matching | Blanks | FillIn)) => false,
        // One that offers nothing to choose can only be answered in words, whatever its kind says.
        (answer, _) => {
            let has_choices = question.choices.is_some();
            match answer {
                Answer::Text { .. } => !has_choices,
                Answer::Choice { option_ids, text } => {
                    let may_write = question.allow_text == Some(true);
                    has_choices
                        && option_ids.iter().all(|id| question.has_choice(id))
                        && (question.takes_several() || option_ids.len() <= 1)
                        && (may_write || (!option_ids.is_empty() && text.is_none()))
                }
                _ => false,
            }
        }
    }
}

impl Action {
    /// Whether a learner can do this with exactly this document.
    pub fn fits(&self, document: &Document) -> bool {
        if self.document_id != document.id || self.document_revision != document.revision {
            return false;
        }
        if self.deed == Deed::Retry {
            return matches!(document.lifecycle, Lifecycle::Failed | Lifecycle::Cancelled);
        }
        let node = document.node(&self.node_id);
        let quizzes =
            document.nodes.iter().filter_map(|node| if let Node::Quiz(quiz) = node { Some(quiz) } else { None });
        let question = match node {
            Some(Node::Question(question)) => Some(question),
            Some(_) => None,
            None => quizzes.flat_map(|quiz| &quiz.questions).find(|question| question.id == self.node_id),
        };
        document.is_open()
            && match question {
                Some(question) => self.answers(question),
                None => node.is_some_and(|node| self.is_for(node)),
            }
    }

    fn answers(&self, question: &Question) -> bool {
        use Kind::*;
        match (&self.deed, question.kind) {
            (Deed::ChooseOption { option_ids }, _) => {
                (question.takes_several() || option_ids.len() == 1)
                    && option_ids.iter().all(|id| question.has_choice(id))
            }
            (Deed::SubmitAnswer { answer }, kind) => match (answer, kind) {
                (Submitted::Texts(_), Some(Blanks | FillIn)) => true,
                (Submitted::Texts(items), Some(Ordering)) => is_rearranged(items, question),
                (Submitted::Rows(rows), Some(Classification | Matching)) => are_rows_of(rows, question),
                (_, Some(Blanks | FillIn | Ordering | Classification | Matching)) => false,
                (Submitted::Text(_), _) => question.choices.is_none() || question.allow_text == Some(true),
                _ => false,
            },
            _ => false,
        }
    }

    fn is_for(&self, node: &Node) -> bool {
        match (&self.deed, node) {
            (Deed::SubmitQuestionGroup { responses }, Node::QuestionGroup(group)) => {
                responses.len() == group.questions.len()
                    && responses.iter().zip(&group.questions).all(|(response, question)| {
                        response.question_id == question.id && is_answer_to(&response.answer, question)
                    })
            }
            (Deed::CompleteQuiz(result), Node::Quiz(quiz)) => {
                let known: HashSet<_> = quiz.questions.iter().map(|question| &question.id).collect();
                let mut named = (result.partial_credits.keys())
                    .chain(result.timing.per_question_ms.keys())
                    .chain(&result.flagged_question_ids)
                    .chain(&result.pending_grade_question_ids)
                    .chain(&result.skipped_question_ids);
                let answered = || result.answers.iter().map(|answer| &answer.question_id);
                let count = quiz.questions.len() as f64;
                named.all(|id| known.contains(id))
                    && is_in_order(answered(), quiz.questions.iter().map(|question| &question.id))
                    && !answered().any(|id| result.skipped_question_ids.contains(id))
                    && result.score <= count
                    && result.partial_credit_points <= count
            }
            (Deed::CompleteGoalStep { step_id }, Node::Goal(goal)) => {
                goal.steps.iter().any(|step| step.id == *step_id && step.status != crate::document::Progress::Done)
            }
            (Deed::CompletePlanItem { item_id, .. }, Node::StudyPlan(plan)) => {
                plan.all_items().any(|item| item.id == *item_id)
            }
            (Deed::UpdateNotes { .. }, Node::Notes(_)) | (Deed::OpenHandoff, Node::Handoff(_)) => true,
            (Deed::RateCard { card_id, .. }, Node::Deck(deck)) => deck.cards.iter().any(|card| card.id == *card_id),
            (Deed::CompleteDeck { ratings, summary }, Node::Deck(deck)) => {
                summary.reviewed == ratings.len() as u64
                    && summary.lapses <= summary.reviewed
                    && is_in_order(
                        ratings.iter().map(|rating| &rating.card_id),
                        deck.cards.iter().map(|Card { id, .. }| id),
                    )
            }
            (Deed::SaveArtifact, Node::StudyPlan(_) | Node::Artifact(_) | Node::Image(_) | Node::Media(_)) => true,
            (Deed::CompleteTaskItem { item_id, .. }, Node::Task(task)) => {
                task.items.iter().flatten().any(|item| item.id == *item_id)
            }
            (Deed::SubmitTask(work), Node::Task(task)) => {
                let is_wanted =
                    task.submission.as_ref().is_none_or(|submission| submission.format != SubmissionFormat::None);
                let is_drawn = task.diagram.as_ref().is_none_or(|spec| {
                    work.round == task.round
                        && diagram::Submission::read(&work.submission, spec).is_some_and(|drawn| drawn.is_complete())
                });
                is_wanted && is_drawn
            }
            (Deed::ObserveLab { checkpoint_id, passed, observation, .. }, Node::Lab(lab)) => {
                lab.checkpoints.iter().find(|point| point.id == *checkpoint_id).is_some_and(|point| {
                    observation.is_for(&point.check) && observation.meets(&lab.adapter, point) == *passed
                })
            }
            (Deed::RunCodingChallenge { cases, .. }, Node::CodingChallenge(challenge)) => {
                cases.iter().map(|case| &case.test_id).eq(challenge.tests.iter().map(|test| &test.id))
            }
            (Deed::CompleteLanguagePractice(result), Node::LanguagePractice(practice)) => result.fits(practice),
            (Deed::ShareSimulation(share), Node::Simulation(simulation)) => share.fits(simulation),
            (Deed::ShareManipulative { state }, Node::Manipulative(manipulative)) => manipulative.accepts(state),
            (Deed::ShareInteractive { kind, .. }, Node::Interactive(interactive)) => *kind == interactive.kind,
            _ => false,
        }
    }
}
