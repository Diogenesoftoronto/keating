//! The first run: whether it is over, and where a learner goes on who left it
//! in the middle. The record in `web/src/components/ChatOnboarding.tsx`. It
//! never holds a goal, a name or anything else that the learner typed.

use serde_json::{Value, json};

use crate::time;

/// The name of the record in the settings.
pub const FIRST_RUN: &str = "keating:onboarding:v1";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    /// What would you like to understand?
    #[default]
    Question,
    /// Who answers?
    Model,
    /// How should Keating teach you?
    You,
    Ready,
}

/// Who the learner wants to answer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Access {
    /// Not Organic's hosted models.
    #[default]
    Keating,
    OwnKey,
    Offline,
}

/// How Keating gets to know the learner.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Intake {
    #[default]
    Form,
    Conversation,
}

/// Where the learner stands, with the choices that they made on the way.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Stand {
    pub step: Step,
    pub access: Access,
    pub intake: Intake,
}

/// How it ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Completed,
    /// The learner went straight to the chat, at this step.
    Skipped(Step),
}

/// The steps of the longer flow, by their place in it. Older records name nothing else.
const OLD_FORM: [&str; 8] =
    ["welcome", "access", "setup", "identity", "learning", "teaching", "accessibility", "finish"];
const OLD_CONVERSATION: [&str; 5] = ["welcome", "access", "setup", "identity", "finish"];

impl Step {
    pub const ALL: [Self; 4] = [Self::Question, Self::Model, Self::You, Self::Ready];

    pub fn name(self) -> &'static str {
        match self {
            Self::Question => "question",
            Self::Model => "model",
            Self::You => "you",
            Self::Ready => "ready",
        }
    }

    /// Its place, from 0.
    pub fn index(self) -> usize {
        self as usize
    }

    fn of(name: &str) -> Option<Self> {
        match name {
            "question" | "welcome" => Some(Self::Question),
            "model" | "access" | "setup" => Some(Self::Model),
            "you" | "identity" | "learning" | "teaching" | "accessibility" => Some(Self::You),
            "ready" | "finish" => Some(Self::Ready),
            _ => None,
        }
    }
}

impl Access {
    pub const ALL: [Self; 3] = [Self::Keating, Self::OwnKey, Self::Offline];

    fn name(self) -> &'static str {
        match self {
            Self::Keating => "keating",
            Self::OwnKey => "byok",
            Self::Offline => "offline",
        }
    }
}

/// Whether the learner has finished it or gone past it, in this version or the one before.
pub fn is_over(record: &Value) -> bool {
    [1, 2].iter().any(|version| record["version"] == *version)
        && ["completed", "skipped"].iter().any(|end| record["outcome"] == *end)
}

impl Stand {
    /// Where to go on. A learner who has not begun starts with the question.
    pub fn read(record: &Value) -> Self {
        if record["version"] != 2 || record["outcome"] != "in-progress" {
            return Self::default();
        }
        let intake = if record["mode"] == "conversation" { Intake::Conversation } else { Intake::Form };
        let access = Access::ALL.into_iter().find(|access| record["access"] == access.name()).unwrap_or_default();
        let old: &[&str] = if intake == Intake::Conversation { &OLD_CONVERSATION } else { &OLD_FORM };
        // Only a whole number is a place.
        let place = record["step"].as_f64().filter(|place| place.fract() == 0.0).unwrap_or(0.0);
        let place = place.clamp(0.0, (old.len() - 1) as f64) as usize;
        let named = record["stepId"].as_str().and_then(Step::of);
        Self { step: named.or_else(|| Step::of(old[place])).unwrap_or_default(), access, intake }
    }

    /// The record of a learner who stands here.
    pub fn to_value(self) -> Value {
        json!({
            "version": 2,
            "outcome": "in-progress",
            "step": self.step.index(),
            "stepId": self.step.name(),
            "access": self.access.name(),
            "mode": if self.intake == Intake::Conversation { "conversation" } else { "form" },
            "completedAt": null,
        })
    }
}

impl End {
    /// The record of a learner who is through. `now` is in milliseconds.
    pub fn to_value(self, now: i64) -> Value {
        let (outcome, step) = match self {
            Self::Completed => ("completed", Step::Ready),
            Self::Skipped(step) => ("skipped", step),
        };
        json!({ "version": 2, "outcome": outcome, "step": step.index(), "completedAt": time::format(now) })
    }
}
