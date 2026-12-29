//! The text channel between the page and the shell. `desktop/contract/README.md`
//! describes every message.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use subtle::ConstantTimeEq;

use crate::{
    failure::Result,
    json::{quoted, units},
    random,
};

/// Longer than any request the page makes; attachments for the offline tutor are the largest.
const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_ID_UNITS: usize = 128;

/// The secret that tells the injected script from any other frame that can post
/// to the channel. New for every launch; it must not reach a log or an address.
#[derive(Clone)]
pub struct Key(String);

impl Key {
    pub fn new() -> Self {
        Self(random::hex::<32>())
    }

    /// For tests and for shells that make the key themselves: 64 hexadecimal letters.
    pub fn from_hex(key: &str) -> Option<Self> {
        (key.len() == 64 && key.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
            .then(|| Self(key.to_owned()))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    /// The JSON behind the key, or nothing when the text does not begin with it.
    /// Cheap enough for the window's own thread, whatever a hostile frame sends.
    pub fn open<'a>(&self, text: &'a str) -> Option<&'a str> {
        let (key, message) = text.as_bytes().split_at_checked(self.0.len())?;
        let known = bool::from(key.ct_eq(self.0.as_bytes()));
        // The key is ASCII, so what follows it starts at a letter.
        (known && message.len() <= MAX_MESSAGE_BYTES).then(|| &text[self.0.len()..])
    }
}

impl Default for Key {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Bridge {
    Channel,
    P2p,
    Credentials,
    Desktop,
    Offline,
}

/// One request of the page, as it stands in the message.
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request<'a> {
    pub id: String,
    pub bridge: Bridge,
    #[serde(borrow)]
    pub method: &'a RawValue,
    /// Kept as text: what the store holds must be exactly what the page sent.
    #[serde(borrow, default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub params: Option<&'a RawValue>,
}

/// `null` is a value the page sent, not a missing one.
pub(crate) fn present<'de, D: Deserializer<'de>>(reader: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(reader).map(Some)
}

impl<'a> Request<'a> {
    /// Reads what follows the key. Nothing means: not from the injected script, so nobody waits for an answer.
    pub fn read(message: &'a str) -> Option<Self> {
        let request: Self = serde_json::from_str(message).ok()?;
        (!request.id.is_empty() && units(&request.id) <= MAX_ID_UNITS).then_some(request)
    }
}

#[derive(Serialize)]
struct Answer<'a> {
    id: &'a str,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<&'a RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Told<'a>>,
}

#[derive(Serialize)]
struct Told<'a> {
    message: &'a str,
}

#[derive(Serialize)]
struct Event<'a, T: Serialize> {
    event: &'a str,
    payload: T,
}

/// The answer to one request, as JSON.
pub fn answer(id: &str, outcome: Result<Option<&RawValue>, &str>) -> String {
    let answer = match outcome {
        Ok(result) => Answer { id, ok: true, result, error: None },
        Err(message) => Answer { id, ok: false, result: None, error: Some(Told { message }) },
    };
    serde_json::to_string(&answer).expect("an answer is JSON")
}

/// Something the page did not ask for, as JSON.
pub fn event(name: &str, payload: impl Serialize) -> String {
    serde_json::to_string(&Event { event: name, payload }).expect("an event is JSON")
}

/// The JavaScript that hands a message to the page.
pub fn script(receiver: &str, message: &str) -> String {
    format!("window[{}]?.({})", literal(receiver), literal(message))
}

/// A JavaScript string. The page parses the message itself, so a stored field
/// named `__proto__` stays a field and a line separator cannot end the line.
pub fn literal(text: &str) -> String {
    quoted(text).replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_launch_has_its_own_key() {
        let key = Key::new();
        assert!(Key::from_hex(key.as_str()).is_some());
        assert_ne!(key.as_str(), Key::new().as_str());
        assert!(Key::from_hex("abc").is_none());
        assert!(Key::from_hex(&"G".repeat(64)).is_none());
    }

    #[test]
    fn a_message_may_not_be_endless() {
        let key = Key::new();
        let text = format!("{}{}", key.as_str(), " ".repeat(MAX_MESSAGE_BYTES));
        assert!(key.open(&text).is_some());
        assert!(key.open(&format!("{text} ")).is_none());
    }

    #[test]
    fn keeps_what_the_page_sent() {
        // Half a letter, a field name twice as deep as Rust would allow by default, and a number beyond Rust's integers.
        let deep = format!("{}1{}", "[".repeat(400), "]".repeat(400));
        let params = format!(r#"{{"value":"\ud83c","n":1e400,"deep":{deep}}}"#);
        let text = format!(r#"{{"id":"1","bridge":"p2p","method":"set","params":{params}}}"#);
        assert_eq!(Request::read(&text).unwrap().params.unwrap().get(), params);
    }

    #[test]
    fn an_id_has_a_limit() {
        let text = |length: usize| format!(r#"{{"id":"{}","bridge":"p2p","method":"stats"}}"#, "a".repeat(length));
        assert!(Request::read(&text(128)).is_some());
        assert!(Request::read(&text(129)).is_none());
    }
}
