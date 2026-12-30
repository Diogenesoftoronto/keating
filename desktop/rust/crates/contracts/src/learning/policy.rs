//! An older way in which Keating tried to teach better: ten numbers, changed step by step. The web app does not make
//! such runs any more, but a learner can still have some. The Rust version of `web/src/keating/evolution-diff.ts`.

use serde::Serialize;
use serde_json::Value;

use crate::{json, number};

const NAME: &str = "name";
const NUMBERS: [&str; 9] = [
    "analogyDensity",
    "socraticRatio",
    "formalism",
    "retrievalPractice",
    "exerciseCount",
    "diagramBias",
    "reflectionBias",
    "interdisciplinaryBias",
    "challengeRate",
];

/// One number that is another one now.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Changed {
    pub field: String,
    /// Nothing when nobody wrote down what it was.
    pub before: Value,
    pub after: Value,
    pub delta: Value,
}

/// Why two policies cannot be compared.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Unclear {
    InvalidPolicy,
    InvalidBaseline,
    NoChanges,
}

fn is_policy(policy: &Value) -> bool {
    let is_whole = policy.as_object().is_some_and(|fields| fields.len() == 1 + NUMBERS.len());
    is_whole && policy[NAME].is_string() && NUMBERS.iter().all(|field| policy[field].is_number())
}

fn read(policy: &str) -> Option<Value> {
    json::parse(policy).ok().filter(is_policy)
}

/// What is different from the policy before. Without one, everything is.
pub fn compare(policy: &str, before: Option<&str>) -> Result<Vec<Changed>, Unclear> {
    let policy = read(policy).ok_or(Unclear::InvalidPolicy)?;
    let before = before.filter(|before| !before.is_empty());
    let before = before.map(|before| read(before).ok_or(Unclear::InvalidBaseline)).transpose()?;
    // In the order of the web app's own list of fields, whatever the saved text has.
    let fields = [NAME].into_iter().chain(NUMBERS);
    let changed = fields.filter_map(|field| {
        let (was, is) = (before.as_ref().map(|before| &before[field]), &policy[field]);
        (was != Some(is)).then(|| {
            let was = was.cloned().unwrap_or_default();
            let delta = was.as_f64().zip(is.as_f64()).map(|(was, is)| json::number(is - was));
            Changed { field: field.to_owned(), before: was, after: is.clone(), delta: delta.unwrap_or_default() }
        })
    });
    let changed: Vec<_> = changed.collect();
    if changed.is_empty() { Err(Unclear::NoChanges) } else { Ok(changed) }
}

/// A number as short as it can be: `0.35`.
pub fn shown(value: &Value) -> String {
    match value.as_f64() {
        Some(number) => number::text(number::read(&number::fixed(number, 4))),
        None => value.as_str().unwrap_or("not noted").to_owned(),
    }
}
