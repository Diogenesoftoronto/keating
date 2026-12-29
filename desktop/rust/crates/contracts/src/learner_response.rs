//! What a card, a quiz or another activity sent to the tutor in the learner's
//! name. The reading half of `web/src/keating/learner-response.ts`.

use std::borrow::Cow;

use serde_json::Value;

use crate::{json, text::is_space};

const TAG: &str = "keating-learner-response";

/// The answer in a message, or nothing when the message is anything else.
pub fn read(text: &str) -> Option<Value> {
    let rest = text.trim_matches(is_space).strip_prefix('<')?.strip_prefix(TAG)?;
    let rest = match rest.trim_start_matches(is_space) {
        // Between the name and the version stands a space.
        attribute if attribute.len() < rest.len() => {
            let version = attribute.strip_prefix("version=")?.strip_prefix(['"', '\''])?;
            version.strip_prefix('1')?.strip_prefix(['"', '\''])?
        }
        _ => rest,
    };
    let content = rest.strip_prefix('>')?.strip_suffix(&format!("</{TAG}>"))?.trim_start_matches(is_space);
    let response = json::parse(content).ok()?;
    let review = &response["review"];
    let is_response = response["version"].as_f64() == Some(1.0)
        && (response["kind"] == "question" || response["kind"] == "openui-action")
        && review["title"].is_string()
        && review["items"].is_array();
    is_response.then_some(response)
}

/// The answer in a few readable lines. Any other text stays as it is.
///
/// The web app makes these lines again from the answered card, so that older
/// answers read like new ones. Here they are what was saved with the answer.
pub fn summary(text: &str) -> Cow<'_, str> {
    let Some(response) = read(text) else { return text.into() };
    let review = &response["review"];
    let line = |item: &Value| format!("{}: {}", words(item.get("label")), words(item.get("value")));
    let head = [&review["title"], &review["summary"]].map(|part| part.as_str().unwrap_or_default().to_owned());
    let items = review["items"].as_array().into_iter().flatten().map(line);
    head.into_iter().chain(items).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n").into()
}

/// A value as JavaScript writes it into a sentence.
fn words(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_owned(),
        Some(Value::String(text)) => text.clone(),
        Some(value) => value.to_string(),
    }
}
