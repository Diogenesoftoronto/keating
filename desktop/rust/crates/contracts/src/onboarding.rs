//! How far a learner came in the welcome at the first start, kept under one name in the web app's local storage.
//! The Rust version of what `web/src/components/ChatOnboarding.tsx` reads and writes there: the position and how it
//! ended, and nothing that the learner typed.

use serde_json::{Value, json};

/// The name in the local storage.
pub const ONBOARDING: &str = "keating:onboarding:v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    Question,
    Model,
    You,
    Ready,
}

impl Step {
    pub const ALL: [Self; 4] = [Self::Question, Self::Model, Self::You, Self::Ready];

    pub fn id(self) -> &'static str {
        match self {
            Self::Question => "question",
            Self::Model => "model",
            Self::You => "you",
            Self::Ready => "ready",
        }
    }

    /// Reads the name of a step. The first welcome had more and shorter ones.
    fn read(id: &str) -> Option<Self> {
        Some(match id {
            "question" | "welcome" => Self::Question,
            "model" | "access" | "setup" => Self::Model,
            "you" | "identity" | "learning" | "teaching" | "accessibility" => Self::You,
            "ready" | "finish" => Self::Ready,
            _ => return None,
        })
    }
}

const FIRST_FORM: [&str; 8] =
    ["welcome", "access", "setup", "identity", "learning", "teaching", "accessibility", "finish"];
const FIRST_CONVERSATION: [&str; 5] = ["welcome", "access", "setup", "identity", "finish"];

/// Whether the learner went through the welcome, or past it.
pub fn is_over(stored: &Value) -> bool {
    let is_known = [1, 2].iter().any(|version| stored["version"].as_f64() == Some(f64::from(*version)));
    is_known && ["completed", "skipped"].iter().any(|outcome| stored["outcome"] == *outcome)
}

/// Where a learner goes on who closed the app in the middle.
pub fn resume(stored: &Value) -> Step {
    if stored["version"].as_f64() != Some(2.0) || stored["outcome"] != "in-progress" {
        return Step::Question;
    }
    let first: &[&str] = if stored["mode"] == "conversation" { &FIRST_CONVERSATION } else { &FIRST_FORM };
    let number = stored["step"].as_f64().filter(|number| number.fract() == 0.0).unwrap_or_default();
    let by_number = first[number.clamp(0.0, (first.len() - 1) as f64) as usize];
    let by_name = stored["stepId"].as_str().and_then(Step::read);
    by_name.or_else(|| Step::read(by_number)).unwrap_or(Step::Question)
}

/// What is kept while the learner is at a step. `has_account` says whether they chose Keating's own model.
pub fn at(step: Step, has_account: bool) -> Value {
    json!({
        "version": 2,
        "outcome": "in-progress",
        "step": step as usize,
        "stepId": step.id(),
        "access": if has_account { "keating" } else { "byok" },
        "mode": "form",
        "completedAt": null,
    })
}

/// What is kept when it is over: the learner came to the end, or left at a step.
pub fn over(left_at: Option<Step>, now: &str) -> Value {
    json!({
        "version": 2,
        "outcome": if left_at.is_some() { "skipped" } else { "completed" },
        "step": left_at.unwrap_or(Step::Ready) as usize,
        "completedAt": now,
    })
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;

    #[test]
    fn the_welcome_is_kept_like_on_the_web() {
        hold("welcome", |call, args, _| match call {
            "isOver" => gives(is_over(&args.get(0))),
            "resumed" => gives(resume(&args.get(0)).id()),
            "marked" => {
                let step = Step::ALL[args.get::<usize>(1)];
                gives(match args.get::<String>(0).as_str() {
                    "in-progress" => at(step, args.get::<String>(2) == "keating"),
                    "skipped" => over(Some(step), "2027-01-02T03:04:05.000Z"),
                    _ => over(None, "2027-01-02T03:04:05.000Z"),
                })
            }
            other => panic!("{other} is not written in Rust"),
        });
    }
}
