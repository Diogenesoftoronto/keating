//! The messages of a conversation, as every Keating app saves them.
//!
//! A message stays the JSON it was read from. An app that meets a field it does
//! not know, or a strange value in one that it knows, writes back exactly what
//! it got, in the same order: the web app compares saved messages as texts.
//! Reading is as forgiving as there. What does not fit is not there.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{model::Model, number};

/// One entry of a conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Message(Map<String, Value>);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    /// The learner. Older sessions call it `user-with-attachments` when files came along.
    User,
    /// The tutor.
    Assistant,
    ToolResult,
    /// A note of an app, or something that a later version wrote. No model reads it.
    Other,
}

/// Why an answer ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StopReason {
    /// It is still arriving.
    Pending,
    Stop,
    /// The model ran into its limit.
    Length,
    /// The model waits for its tools.
    ToolUse,
    Error,
    /// The learner stopped it, or it was cut off.
    Aborted,
    Deferred,
}

/// A piece of a message.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Part<'a> {
    Text(&'a str),
    Thinking(&'a str),
    ToolCall(ToolCall<'a>),
    Image(Media<'a>),
    Audio(Media<'a>),
    /// Something that a later version wrote.
    Other(&'a Value),
}

/// What the tutor asks a tool to do.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ToolCall<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub arguments: &'a Value,
}

/// A picture or a recording, in Base64.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Media<'a> {
    pub mime_type: &'a str,
    pub data: &'a str,
    pub file_name: Option<&'a str>,
    /// False for a recording that is only kept to be played again.
    pub is_for_model: bool,
}

/// A file of an older session, beside the text of its message.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Attachment<'a> {
    pub is_image: bool,
    pub mime_type: &'a str,
    pub file_name: &'a str,
    /// In Base64.
    pub data: &'a str,
    pub extracted_text: Option<&'a str>,
}

impl<'a> Part<'a> {
    pub fn read(value: &'a Value) -> Self {
        let text = |field: &str| value[field].as_str();
        let media = || {
            Some(Media {
                mime_type: text("mimeType")?,
                data: text("data")?,
                file_name: text("filename"),
                is_for_model: value["sendToModel"] != false,
            })
        };
        let part = match text("type") {
            Some("text") => text("text").map(Self::Text),
            Some("thinking") => text("thinking").map(Self::Thinking),
            Some("toolCall") => text("name")
                .map(|name| ToolCall { id: text("id").unwrap_or_default(), name, arguments: &value["arguments"] })
                .map(Self::ToolCall),
            Some("image") => media().map(Self::Image),
            Some("audio") => media().map(Self::Audio),
            _ => None,
        };
        part.unwrap_or(Self::Other(value))
    }
}

impl From<Part<'_>> for Value {
    fn from(part: Part<'_>) -> Self {
        let media = |kind: &str, media: Media<'_>| {
            let mut value = json!({ "type": kind, "mimeType": media.mime_type, "data": media.data });
            if let Some(name) = media.file_name {
                value["filename"] = name.into();
            }
            if !media.is_for_model {
                value["sendToModel"] = false.into();
            }
            value
        };
        match part {
            Part::Text(text) => json!({ "type": "text", "text": text }),
            Part::Thinking(thinking) => json!({ "type": "thinking", "thinking": thinking }),
            Part::ToolCall(call) => {
                json!({ "type": "toolCall", "id": call.id, "name": call.name, "arguments": call.arguments })
            }
            Part::Image(image) => media("image", image),
            Part::Audio(recording) => media("audio", recording),
            Part::Other(value) => value.clone(),
        }
    }
}

impl Message {
    /// What the learner typed.
    pub fn typed(text: &str, now: i64) -> Self {
        let mut message = Self::sent([Part::Text(text)], now);
        // Once sent, the text of a file looks like typed text. This says that there was none.
        message.0.shift_insert(2, "keatingTextOnlyComposer".into(), true.into());
        message
    }

    /// What the learner sends together with files, pictures or recordings.
    pub fn sent<'a>(parts: impl IntoIterator<Item = Part<'a>>, now: i64) -> Self {
        let content: Value = parts.into_iter().map(Value::from).collect();
        Self::from_fields(json!({ "role": "user", "content": content, "timestamp": now }))
    }

    /// An answer of the tutor before its first word.
    pub fn answer(model: &Model, now: i64) -> Self {
        Self::from_fields(json!({
            "role": "assistant",
            "content": [],
            "api": model.api(),
            "provider": model.provider(),
            "model": model.id(),
            "usage": Usage::default(),
            "stopReason": StopReason::Pending,
            "timestamp": now,
        }))
    }

    /// An answer that did not come. The sentence is for the learner.
    pub fn failure(model: &Model, reason: StopReason, sentence: &str, now: i64) -> Self {
        let mut message = Self::answer(model, now);
        message.set("stopReason", json!(reason));
        message.set("errorMessage", sentence);
        message
    }

    /// What a tool gave back.
    pub fn tool_result(call: ToolCall<'_>, content: Vec<Value>, details: Value, is_error: bool, now: i64) -> Self {
        Self::from_fields(json!({
            "role": "toolResult",
            "toolCallId": call.id,
            "toolName": call.name,
            "content": content,
            "details": details,
            "isError": is_error,
            "timestamp": now,
        }))
    }

    fn from_fields(value: Value) -> Self {
        match value {
            Value::Object(fields) => Self(fields),
            _ => Self(Map::new()),
        }
    }

    pub fn fields(&self) -> &Map<String, Value> {
        &self.0
    }

    /// A field by its saved name. Null when it is not there.
    pub fn get(&self, field: &str) -> &Value {
        self.0.get(field).unwrap_or(&Value::Null)
    }

    pub fn set(&mut self, field: &str, value: impl Into<Value>) {
        self.0.insert(field.to_owned(), value.into());
    }

    pub fn remove(&mut self, field: &str) -> Option<Value> {
        self.0.shift_remove(field)
    }

    pub fn role(&self) -> Role {
        match self.get("role").as_str() {
            Some("user" | "user-with-attachments") => Role::User,
            Some("assistant") => Role::Assistant,
            Some("toolResult") => Role::ToolResult,
            _ => Role::Other,
        }
    }

    /// When it was written, in milliseconds since 1970.
    pub fn timestamp(&self) -> Option<i64> {
        let timestamp = self.get("timestamp");
        timestamp.as_i64().or_else(|| timestamp.as_f64().map(|millis| millis as i64))
    }

    /// The pieces in their order. A message that was saved as one text has one piece.
    pub fn parts(&self) -> impl Iterator<Item = Part<'_>> {
        let content = self.get("content");
        let pieces = content.as_array().map_or(&[][..], Vec::as_slice);
        content.as_str().map(Part::Text).into_iter().chain(pieces.iter().map(Part::read))
    }

    /// The pieces as they are saved, to change them. One text becomes a list with that text.
    pub fn content_mut(&mut self) -> &mut Vec<Value> {
        let content = self.0.entry("content").or_insert(Value::Null);
        if !content.is_array() {
            *content = content.as_str().map(|text| Part::Text(text).into()).into_iter().collect::<Vec<Value>>().into();
        }
        match content {
            Value::Array(parts) => parts,
            _ => unreachable!("the content was made a list"),
        }
    }

    /// What is written in it, without thoughts, tools and pictures.
    pub fn texts(&self) -> impl Iterator<Item = &str> {
        self.parts().filter_map(|part| if let Part::Text(text) = part { Some(text) } else { None })
    }

    pub fn tool_calls(&self) -> impl Iterator<Item = ToolCall<'_>> {
        self.parts().filter_map(|part| if let Part::ToolCall(call) = part { Some(call) } else { None })
    }

    /// The files of a message from an older session. Newer ones hold them in their pieces.
    pub fn attachments(&self) -> impl Iterator<Item = Attachment<'_>> {
        let is_older = self.get("role") == "user-with-attachments";
        let files = self.get("attachments").as_array().filter(|_| is_older);
        files.map_or(&[][..], Vec::as_slice).iter().map(|file| {
            let text = |field: &str| file[field].as_str();
            Attachment {
                is_image: text("type") == Some("image"),
                mime_type: text("mimeType").unwrap_or_default(),
                file_name: text("fileName").unwrap_or_default(),
                data: text("content").unwrap_or_default(),
                extracted_text: text("extractedText").filter(|text| !text.is_empty()),
            }
        })
    }

    /// Why an answer ended. Nothing for other messages and for answers of the oldest sessions.
    pub fn stop_reason(&self) -> Option<StopReason> {
        StopReason::deserialize(self.get("stopReason")).ok()
    }

    /// What went wrong, in the words the learner saw.
    pub fn error(&self) -> Option<&str> {
        self.get("errorMessage").as_str().filter(|error| !error.is_empty())
    }

    pub fn usage(&self) -> Option<Usage> {
        self.get("usage").is_object().then(|| Usage::from(self.get("usage")))
    }

    /// The provider and the model that answered.
    pub fn model(&self) -> (&str, &str) {
        (self.get("provider").as_str().unwrap_or_default(), self.get("model").as_str().unwrap_or_default())
    }

    /// The call that a tool answered: its id and the tool's name.
    pub fn answered_call(&self) -> (&str, &str) {
        (self.get("toolCallId").as_str().unwrap_or_default(), self.get("toolName").as_str().unwrap_or_default())
    }

    pub fn is_tool_error(&self) -> bool {
        self.get("isError") == true
    }
}

/// The tokens of an answer. `input` counts what was neither read from nor
/// written to the provider's cache; `reasoning` is a part of `output`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// The part of `cache_write` that stays for an hour.
    #[serde(rename = "cacheWrite1h", skip_serializing_if = "Option::is_none")]
    pub cache_write_1h: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<u64>,
    pub total_tokens: u64,
    pub cost: Cost,
}

/// Dollars.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    #[serde(serialize_with = "number::write")]
    pub input: f64,
    #[serde(serialize_with = "number::write")]
    pub output: f64,
    #[serde(serialize_with = "number::write")]
    pub cache_read: f64,
    #[serde(serialize_with = "number::write")]
    pub cache_write: f64,
    #[serde(serialize_with = "number::write")]
    pub total: f64,
}

impl From<&Value> for Usage {
    fn from(value: &Value) -> Self {
        let maybe = |field: &str| value[field].as_u64().or_else(|| value[field].as_f64().map(|count| count as u64));
        let count = |field: &str| maybe(field).unwrap_or_default();
        Self {
            input: count("input"),
            output: count("output"),
            cache_read: count("cacheRead"),
            cache_write: count("cacheWrite"),
            cache_write_1h: maybe("cacheWrite1h"),
            reasoning: maybe("reasoning"),
            total_tokens: count("totalTokens"),
            cost: Cost::from(&value["cost"]),
        }
    }
}

impl From<&Value> for Cost {
    fn from(value: &Value) -> Self {
        let dollars = |field: &str| value[field].as_f64().unwrap_or_default();
        Self {
            input: dollars("input"),
            output: dollars("output"),
            cache_read: dollars("cacheRead"),
            cache_write: dollars("cacheWrite"),
            total: dollars("total"),
        }
    }
}
