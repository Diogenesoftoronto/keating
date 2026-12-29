//! An answer while it arrives.

use keating_contracts::{
    message::{Message, Part, StopReason, Usage},
    model::Model,
};
use serde_json::{Value, json};

use crate::json;

/// What changed in an answer. The number is the place of the piece in the message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    TextStarted(usize),
    Text(usize, String),
    TextEnded(usize),
    ThinkingStarted(usize),
    Thinking(usize, String),
    ThinkingEnded(usize),
    ToolCallStarted(usize),
    /// More of the arguments, as JSON text.
    ToolCall(usize, String),
    ToolCallEnded(usize),
}

/// Builds the message of an answer, piece by piece, as Pi builds it.
pub struct Answer {
    message: Message,
    changes: Vec<Change>,
    /// The JSON text of the arguments of the tool calls that are not complete, with their places.
    arguments: Vec<(usize, String)>,
}

impl Answer {
    pub fn new(model: &Model, now: i64) -> Self {
        Self { message: Message::answer(model, now), changes: Vec::new(), arguments: Vec::new() }
    }

    pub fn message(&self) -> &Message {
        &self.message
    }

    pub fn into_message(self) -> Message {
        self.message
    }

    pub fn message_mut(&mut self) -> &mut Message {
        &mut self.message
    }

    /// The message as it is now, with the arguments of its tool calls as far as they arrived.
    pub fn so_far(&self) -> Message {
        let mut message = self.message.clone();
        for (at, text) in &self.arguments {
            message.content_mut()[*at]["arguments"] = json::arguments(text);
        }
        message
    }

    pub fn take_changes(&mut self) -> Vec<Change> {
        std::mem::take(&mut self.changes)
    }

    fn part(&mut self, at: usize) -> &mut Value {
        &mut self.message.content_mut()[at]
    }

    fn open(&mut self, part: Value) -> usize {
        let parts = self.message.content_mut();
        parts.push(part);
        parts.len() - 1
    }

    /// Adds to a text of a piece.
    pub fn extend(&mut self, at: usize, field: &str, more: &str) {
        match &mut self.part(at)[field] {
            Value::String(text) => text.push_str(more),
            missing => *missing = more.into(),
        }
    }

    pub fn start_text(&mut self) -> usize {
        let at = self.open(Part::Text("").into());
        self.changes.push(Change::TextStarted(at));
        at
    }

    pub fn text(&mut self, at: usize, more: &str) {
        self.extend(at, "text", more);
        self.changes.push(Change::Text(at, more.to_owned()));
    }

    /// The signature is what the provider wants back together with the thoughts.
    pub fn start_thinking(&mut self, signature: &str) -> usize {
        let at = self.open(json!({ "type": "thinking", "thinking": "", "thinkingSignature": signature }));
        self.changes.push(Change::ThinkingStarted(at));
        at
    }

    pub fn thinking(&mut self, at: usize, more: &str) {
        self.extend(at, "thinking", more);
        self.changes.push(Change::Thinking(at, more.to_owned()));
    }

    pub fn start_tool_call(&mut self, id: &str, name: &str) -> usize {
        let at = self.open(json!({ "type": "toolCall", "id": id, "name": name, "arguments": {} }));
        self.arguments.push((at, String::new()));
        self.changes.push(Change::ToolCallStarted(at));
        at
    }

    pub fn tool_call(&mut self, at: usize, more: &str) {
        if let Some((_, text)) = self.arguments.iter_mut().find(|(place, _)| *place == at) {
            text.push_str(more);
        }
        self.changes.push(Change::ToolCall(at, more.to_owned()));
    }

    /// Sets a field of a piece, for example the signature of a tool call.
    pub fn set(&mut self, at: usize, field: &str, value: impl Into<Value>) {
        self.part(at)[field] = value.into();
    }

    pub fn end(&mut self, at: usize) {
        self.settle(at);
        let change = match Part::read(self.part(at)) {
            Part::Thinking(_) => Change::ThinkingEnded(at),
            Part::ToolCall(_) => Change::ToolCallEnded(at),
            _ => Change::TextEnded(at),
        };
        self.changes.push(change);
    }

    fn settle(&mut self, at: usize) {
        if let Some(found) = self.arguments.iter().position(|(place, _)| *place == at) {
            let (_, text) = self.arguments.swap_remove(found);
            // A provider can also send the arguments whole.
            if !text.is_empty() {
                self.set(at, "arguments", json::arguments(&text));
            }
        }
    }

    pub fn spend(&mut self, model: &Model, mut usage: Usage) {
        usage.total_tokens = usage.input + usage.output + usage.cache_read + usage.cache_write;
        usage.cost = model.cost_of(&usage);
        self.message.set("usage", json!(usage));
    }

    /// The provider's word for why the answer ended, and what it means.
    pub fn stop(&mut self, word: &str, reason: StopReason) {
        self.message.set("rawStopReason", word);
        self.message.set("stopReason", json!(reason));
    }

    pub fn stop_reason(&self) -> StopReason {
        self.message.stop_reason().unwrap_or(StopReason::Pending)
    }

    /// Ends an answer that did not arrive whole. What there is of it stays.
    pub fn fail(&mut self, reason: StopReason, sentence: &str) {
        while let Some((at, _)) = self.arguments.first() {
            self.settle(*at);
        }
        self.message.set("stopReason", json!(reason));
        self.message.set("errorMessage", sentence);
    }
}
