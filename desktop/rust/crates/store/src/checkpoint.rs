//! Conversations as the page of the Electron app keeps them while they run.
//!
//! The released Electron app stops saving a conversation in the learner's store
//! after about ten long answers, and does not say so. What came later is only
//! in the page: in a checkpoint with the messages from before the page was
//! opened, and a small SQLite file with everything since. This reads both and
//! finds out what the saved conversation lacks.

use std::collections::{BTreeMap, HashMap};

use base64::{Engine, engine::general_purpose::STANDARD};
use keating_contracts::{
    json,
    message::{Message, Part, Role, StopReason, Usage},
    model::Model,
    session::Session,
    time,
};
use serde_json::{Map, Value, json};

use crate::chromium::{
    sqlite::{Cell, Database},
    v8::Js,
};

const INTERRUPTED: &str = "The response was interrupted before it finished. Retry to generate it again.";

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Checkpoint {
    /// The conversation.
    pub id: String,
    /// In milliseconds since 1970.
    pub saved_at: i64,
    pub messages: Vec<Message>,
}

/// What a checkpoint has that the saved conversation does not.
#[derive(Debug, PartialEq)]
pub(crate) enum More {
    Nothing,
    /// The conversation goes on. These are all its messages.
    After(Vec<Message>),
    /// Both went on from the same place, each in its own way.
    Apart,
}

impl Checkpoint {
    /// Nothing when it cannot be read.
    pub fn read(id: &str, saved: &Js) -> Option<Self> {
        let bytes = saved.get("bytes").and_then(Js::bytes).unwrap_or_default();
        let since = if bytes.is_empty() { Vec::new() } else { rebuild(bytes)? };
        let saved_at = saved.get("savedAt").and_then(Js::number).unwrap_or_default() as i64;
        let earlier = saved.get("legacyMessages").cloned().and_then(Js::into_json);
        let earlier: Vec<Message> = earlier.and_then(|list| serde_json::from_value(list).ok()).unwrap_or_default();
        Some(Self { id: id.to_owned(), saved_at, messages: earlier.into_iter().chain(since).collect() })
    }

    /// The conversation as it was with its first message.
    pub fn start(&self) -> Session {
        self.session(self.messages.iter().take(1).cloned().collect())
    }

    /// The conversation as it is here, for one that was never saved.
    pub fn whole(&self) -> Session {
        self.session(self.messages.clone())
    }

    fn session(&self, messages: Vec<Message>) -> Session {
        let begun = self.messages.first().and_then(Message::timestamp).and_then(time::format);
        let mut session = Session::new(&self.id, &begun.unwrap_or_default(), &self.model(), Default::default());
        self.update(&mut session, messages);
        session
    }

    /// Gives a conversation these messages. It keeps what else is known of it.
    pub fn update(&self, session: &mut Session, messages: Vec<Message>) {
        let last = time::format(self.saved_at).unwrap_or_default().max(session.last_modified().to_owned());
        let model = session.model().unwrap_or_else(|| self.model());
        session.update(messages, &model, session.thinking_level(), &last);
    }

    /// The model that answered last, as far as an answer tells.
    fn model(&self) -> Model {
        let answered = self.messages.iter().rev().map(Message::model).find(|(_, model)| !model.is_empty());
        let (provider, model) = answered.unwrap_or_default();
        let api = self.messages.iter().rev().map(|message| message.get("api")).find(|api| api.is_string());
        let fields = [("id", json!(model)), ("name", json!(model)), ("provider", json!(provider)), ("api", json!(api))];
        Model::new(fields.map(|(name, value)| (name.to_owned(), value)).into_iter().collect::<Map<_, _>>())
    }

    /// Compares by what was said: the copies have other times, and only one has the notes of the app.
    pub fn more_than(&self, saved: &[Message]) -> More {
        // Up to here both are the same.
        let (mut ours, mut theirs) = (0, 0);
        for (index, message) in saved.iter().enumerate().filter(|(_, message)| counts(message)) {
            if let Some(at) = self.messages[theirs..].iter().position(|other| is_same(message, other)) {
                (ours, theirs) = (index + 1, theirs + at + 1);
            }
        }
        let rest = &self.messages[theirs..];
        let Some(next) = rest.iter().find(|message| counts(message)) else { return More::Nothing };
        // The last answer can have been saved while it still arrived.
        let is_beginning = |message: &Message| {
            [message, next].map(Message::role) == [Role::Assistant; 2] && text(next).starts_with(&text(message))
        };
        if saved[ours..].iter().any(|message| counts(message) && !is_beginning(message)) {
            return More::Apart;
        }
        let notes = saved[ours..].iter().filter(|message| message.role() == Role::Other);
        More::After(saved[..ours].iter().chain(notes).chain(rest).cloned().collect())
    }
}

/// Whether the released Electron app was unable to save this conversation: it
/// refused every request of more than 64 KiB, 1000 values or 12 levels.
pub(crate) fn was_refused(session: &Session) -> bool {
    fn count(value: &Value, depth: usize) -> (usize, usize) {
        let inside: Vec<&Value> = match value {
            Value::Array(items) => items.iter().collect(),
            Value::Object(fields) => fields.values().collect(),
            _ => Vec::new(),
        };
        inside
            .into_iter()
            .map(|value| count(value, depth + 1))
            .fold((1, depth), |(values, deepest), inner| (values + inner.0, deepest.max(inner.1)))
    }
    // Around the two entries stands the request itself.
    let request = json!([[session, session.summary()]]);
    let (values, depth) = count(&request, 2);
    request.to_string().len() > 64 * 1024 || values > 1000 || depth > 12
}

/// A failed answer says nothing, and the learner's next try is there too. A note of the app is only in one copy.
fn counts(message: &Message) -> bool {
    match message.role() {
        Role::User | Role::ToolResult => true,
        Role::Assistant => !matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted)),
        Role::Other => false,
    }
}

/// The runtime of the page keeps the parts of a question on separate lines.
fn text(message: &Message) -> String {
    message.texts().collect::<Vec<_>>().join("\n")
}

fn is_same(ours: &Message, theirs: &Message) -> bool {
    let calls = |message: &Message| message.tool_calls().map(|call| call.id.to_owned()).collect::<Vec<_>>();
    ours.role() == theirs.role()
        && match ours.role() {
            Role::ToolResult => ours.answered_call().0 == theirs.answered_call().0,
            // The runtime has a word in the place of a recording.
            Role::User if ours.parts().any(|part| matches!(part, Part::Audio(_))) && text(ours).is_empty() => true,
            _ => text(ours) == text(theirs) && calls(ours) == calls(theirs),
        }
}

/// Makes the messages again from the log in which the runtime wrote down each step.
fn rebuild(file: &[u8]) -> Option<Vec<Message>> {
    let database = Database::open(file)?;
    let mut batches = BTreeMap::new();
    database.each("flue_conversation_stream_batches", |row| {
        let place = (row.get("path").text().map(str::to_owned), row.get("seq").integer());
        batches.insert(place, row.get("data").text().unwrap_or_default().to_owned());
    })?;
    let mut pictures = HashMap::new();
    // Older files do not have this table.
    let _ = database.each("flue_attachments", |row| {
        if let (Some(id), Cell::Bytes(bytes)) = (row.get("attachment_id").text(), row.get("bytes")) {
            pictures.insert(id.to_owned(), STANDARD.encode(bytes));
        }
    });
    let mut chat = Rebuilt { pictures, ..Default::default() };
    for batch in batches.values() {
        match json::parse(batch).ok()? {
            Value::Array(records) => records.iter().for_each(|record| chat.take(record)),
            record => chat.take(&record),
        }
    }
    chat.messages.into_iter().map(|message| serde_json::from_value(message).ok()).collect()
}

#[derive(Default)]
struct Rebuilt {
    messages: Vec<Value>,
    /// Where each answer stands, by the name that the runtime gave it.
    answers: HashMap<String, usize>,
    /// In Base64, by their names.
    pictures: HashMap<String, String>,
}

impl Rebuilt {
    /// Takes one step. Those that say nothing to the learner are left out.
    fn take(&mut self, record: &Value) {
        let text = |field: &str| record[field].as_str().unwrap_or_default();
        let written_at = time::parse(text("timestamp")).unwrap_or_default();
        match text("type") {
            "user_message" => {
                let parts = record["content"].as_array().into_iter().flatten().filter_map(|part| {
                    if part["type"] != "attachment" {
                        return Some(part.clone());
                    }
                    let picture = &part["attachment"];
                    let data = self.pictures.get(picture["id"].as_str()?)?;
                    Some(json!({ "type": "image", "data": data, "mimeType": picture["mimeType"] }))
                });
                let content: Value = parts.collect();
                self.messages.push(json!({ "role": "user", "content": content, "timestamp": written_at }));
            }
            "assistant_message_started" => {
                let model = &record["modelInfo"];
                self.answers.insert(text("messageId").to_owned(), self.messages.len());
                self.messages.push(json!({
                    "role": "assistant",
                    "content": [],
                    "api": model["api"],
                    "provider": model["provider"],
                    "model": model["model"],
                    "usage": Usage::default(),
                    "stopReason": StopReason::Aborted,
                    "errorMessage": INTERRUPTED,
                    "timestamp": record["responseMetadata"]["timestamp"].as_i64().unwrap_or(written_at),
                }));
            }
            "tool_outcome" => {
                let output = &record["output"];
                self.messages.push(json!({
                    "role": "toolResult",
                    "toolCallId": text("toolCallId"),
                    "toolName": text("toolName"),
                    "content": if output["content"].is_array() { &output["content"] } else { &record["content"] },
                    "details": output.get("details").unwrap_or(&json!({})),
                    "isError": record["isError"] == true,
                    "timestamp": written_at,
                }));
            }
            _ => drop(self.answers.get(text("messageId")).map(|at| continue_answer(&mut self.messages[*at], record))),
        }
    }
}

/// The parts of an answer come one after the other, and each in pieces.
fn continue_answer(answer: &mut Value, record: &Value) -> Option<()> {
    let kind = record["type"].as_str()?;
    let parts = answer["content"].as_array_mut()?;
    match kind {
        "assistant_text_started" => parts.push(json!({ "type": "text", "text": "" })),
        "assistant_reasoning_started" => parts.push(json!({ "type": "thinking", "thinking": "" })),
        "assistant_text_delta" | "assistant_reasoning_delta" => {
            let field = if kind == "assistant_text_delta" { "text" } else { "thinking" };
            let part = parts.iter_mut().rev().find(|part| part["type"] == field)?;
            if let Value::String(so_far) = &mut part[field] {
                so_far.push_str(record["delta"].as_str()?);
            }
        }
        "assistant_tool_call" => parts.push(json!({
            "type": "toolCall",
            "id": record["toolCallId"],
            "name": record["name"],
            "arguments": record["arguments"],
        })),
        "assistant_message_completed" => {
            answer["stopReason"] = record["stopReason"].clone();
            answer["usage"] = record["usage"].clone();
            match record["error"].as_str() {
                Some(error) => answer["errorMessage"] = error.into(),
                None => drop(answer.as_object_mut()?.shift_remove("errorMessage")),
            }
        }
        _ => {}
    }
    Some(())
}
