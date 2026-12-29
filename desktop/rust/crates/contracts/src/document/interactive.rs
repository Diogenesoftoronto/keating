//! Activities that the learner takes in hand: state machines, constructions,
//! sort boards, labs. All share one node; what is in `config` is the affair of
//! the screen that draws it. The Rust version of
//! `packages/learner-contracts/src/interactive-replies.ts`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{
    fields::{Fields, any_text, id, one_of, record, text},
    json,
};

const MAX_CONFIG: usize = 48 * 1024;
const MAX_DEPTH: usize = 12;

#[derive(Debug, Clone, PartialEq)]
pub struct Interactive {
    pub id: String,
    pub title: String,
    pub kind: InteractiveKind,
    pub brief: Option<String>,
    pub config: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InteractiveKind {
    StateMachine,
    Construction,
    FractionLine,
    Equation,
    Permutation,
    LinkedModel,
    SortBoard,
    DataExplorer,
    PlanTimeline,
    EvidenceBoard,
    Anatomy,
    Pharmacology,
    Methods,
    Physics,
}

impl InteractiveKind {
    /// The name for the learner.
    pub fn title(self) -> &'static str {
        match self {
            Self::StateMachine => "State machine",
            Self::Construction => "Construction",
            Self::FractionLine => "Fraction line",
            Self::Equation => "Equation workbench",
            Self::Permutation => "Permutation lab",
            Self::LinkedModel => "Linked model",
            Self::SortBoard => "Sort board",
            Self::DataExplorer => "Data explorer",
            Self::PlanTimeline => "Plan timeline",
            Self::EvidenceBoard => "Evidence board",
            Self::Anatomy => "Anatomy model",
            Self::Pharmacology => "Pharmacology lab",
            Self::Methods => "Methods lab",
            Self::Physics => "Physics lab",
        }
    }
}

/// What a learner sends from such an activity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Share {
    /// In the learner's words.
    pub learner: String,
    /// What they did, as the activity sums it up.
    pub data: String,
    /// What the activity thinks of it. It is a hint and no grade, and may be empty.
    pub analysis: String,
}

impl Share {
    pub fn read(value: &Value) -> Option<Self> {
        record(value, |fields| {
            Some(Self {
                learner: fields.get("learner", text(600))?,
                data: fields.get("data", text(600))?,
                analysis: fields.get("analysis", any_text(2000))?,
            })
        })
    }
}

impl Interactive {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        Some(Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            kind: fields.get("kind", one_of)?,
            brief: fields.maybe("brief", any_text(4096))?,
            config: fields.get("config", |value| is_config(value).then(|| value.as_object().cloned())?)?,
        })
    }
}

/// Whether this is a record that is not too deep and not too large.
pub(crate) fn is_config(value: &Value) -> bool {
    value.is_object() && is_open(value, 1) && json::text(value).len() <= MAX_CONFIG
}

fn is_open(value: &Value, depth: usize) -> bool {
    let is_name = |name: &str| !matches!(name, "__proto__" | "constructor" | "prototype");
    match value {
        Value::Array(items) => depth <= MAX_DEPTH && items.iter().all(|item| is_open(item, depth + 1)),
        Value::Object(fields) => {
            depth <= MAX_DEPTH && fields.iter().all(|(name, item)| is_name(name) && is_open(item, depth + 1))
        }
        _ => true,
    }
}
