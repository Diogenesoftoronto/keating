//! An answer while it arrives.

use keating_contracts::{
    message::{Message, Part, StopReason, ToolCall, Usage},
    model::Model,
};
use serde_json::{Value, json};

use crate::json;

/// What changed in an answer. The number is the place of the piece in the
/// message. All changes in their order make the answer: see [`Change::apply`].
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    TextStarted(usize),
    Text(usize, String),
    TextEnded(usize),
    ThinkingStarted(usize),
    Thinking(usize, String),
    ThinkingEnded(usize),
    /// A tool call, with its id and the name of the tool.
    ToolCallStarted(usize, String, String),
    /// More of the arguments, as JSON text.
    ToolCall(usize, String),
    /// All of the arguments.
    ToolCallEnded(usize, Value),
    Spent(Usage),
}

impl Change {
    /// Makes the change in a copy of the answer that has all changes before it.
    pub fn apply(&self, message: &mut Message) {
        match self {
            Self::TextStarted(_) => message.content_mut().push(Part::Text("").into()),
            Self::ThinkingStarted(_) => message.content_mut().push(Part::Thinking("").into()),
            Self::ToolCallStarted(_, id, name) => {
                let call = ToolCall { id, name, arguments: &json!({}) };
                message.content_mut().push(Part::ToolCall(call).into());
            }
            Self::Text(at, more) => extend(message, *at, "text", more),
            Self::Thinking(at, more) => extend(message, *at, "thinking", more),
            Self::ToolCallEnded(at, arguments) => {
                if let Some(part) = message.content_mut().get_mut(*at) {
                    part["arguments"] = arguments.clone();
                }
            }
            Self::Spent(usage) => message.set("usage", json!(usage)),
            Self::TextEnded(_) | Self::ThinkingEnded(_) | Self::ToolCall(..) => {}
        }
    }
}

fn extend(message: &mut Message, at: usize, field: &str, more: &str) {
    match message.content_mut().get_mut(at).map(|part| &mut part[field]) {
        Some(Value::String(text)) => text.push_str(more),
        Some(missing) => *missing = more.into(),
        None => {}
    }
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

    pub fn take_changes(&mut self) -> Vec<Change> {
        std::mem::take(&mut self.changes)
    }

    fn change(&mut self, change: Change) {
        change.apply(&mut self.message);
        self.changes.push(change);
    }

    fn start(&mut self, change: impl FnOnce(usize) -> Change) -> usize {
        let at = self.message.content_mut().len();
        self.change(change(at));
        at
    }

    pub fn start_text(&mut self) -> usize {
        self.start(Change::TextStarted)
    }

    pub fn text(&mut self, at: usize, more: &str) {
        self.change(Change::Text(at, more.to_owned()));
    }

    /// Its signature, which the provider wants back together with the thoughts, is set by the reader.
    pub fn start_thinking(&mut self) -> usize {
        self.start(Change::ThinkingStarted)
    }

    pub fn thinking(&mut self, at: usize, more: &str) {
        self.change(Change::Thinking(at, more.to_owned()));
    }

    pub fn start_tool_call(&mut self, id: &str, name: &str) -> usize {
        let at = self.start(|at| Change::ToolCallStarted(at, id.to_owned(), name.to_owned()));
        self.arguments.push((at, String::new()));
        at
    }

    pub fn tool_call(&mut self, at: usize, more: &str) {
        if let Some((_, text)) = self.arguments.iter_mut().find(|(place, _)| *place == at) {
            text.push_str(more);
        }
        self.change(Change::ToolCall(at, more.to_owned()));
    }

    /// Sets the text of the arguments, without telling anybody, and gives what it adds to the text until now.
    pub fn begin_arguments(&mut self, at: usize, whole: &str) -> String {
        let Some((_, text)) = self.arguments.iter_mut().find(|(place, _)| *place == at) else { return String::new() };
        let more = whole.strip_prefix(text.as_str()).unwrap_or_default().to_owned();
        whole.clone_into(text);
        more
    }

    /// Takes over the arguments of a call that the provider sent once more as a whole.
    pub fn whole_arguments(&mut self, at: usize, whole: &str) {
        let more = self.begin_arguments(at, whole);
        if !more.is_empty() {
            self.change(Change::ToolCall(at, more));
        }
    }

    /// Sets a field that nobody watches, for example a signature.
    pub fn set(&mut self, at: usize, field: &str, value: impl Into<Value>) {
        self.message.content_mut()[at][field] = value.into();
    }

    pub fn extend(&mut self, at: usize, field: &str, more: &str) {
        extend(&mut self.message, at, field, more);
    }

    pub fn end(&mut self, at: usize) {
        let part = &self.message.content_mut()[at];
        let change = match Part::read(part) {
            Part::Thinking(_) => Change::ThinkingEnded(at),
            Part::ToolCall(call) => {
                let whole = call.arguments.clone();
                Change::ToolCallEnded(at, self.take_arguments(at).unwrap_or(whole))
            }
            _ => Change::TextEnded(at),
        };
        self.change(change);
    }

    /// The arguments that arrived in pieces. A provider can also send them whole.
    fn take_arguments(&mut self, at: usize) -> Option<Value> {
        let found = self.arguments.iter().position(|(place, _)| *place == at)?;
        let (_, text) = self.arguments.swap_remove(found);
        (!text.is_empty()).then(|| json::arguments(&text))
    }

    /// `factor`: some providers offer the same tokens for less when there is no hurry, or for more when there is.
    pub fn spend(&mut self, model: &Model, mut usage: Usage, factor: f64) {
        usage.total_tokens = usage.input + usage.output + usage.cache_read + usage.cache_write;
        usage.cost = model.cost_of(&usage);
        if factor != 1.0 {
            let cost = &mut usage.cost;
            for part in [&mut cost.input, &mut cost.output, &mut cost.cache_read, &mut cost.cache_write] {
                *part *= factor;
            }
            cost.total = cost.input + cost.output + cost.cache_read + cost.cache_write;
        }
        self.change(Change::Spent(usage));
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
        while let Some((at, _)) = self.arguments.first().cloned() {
            if let Some(arguments) = self.take_arguments(at) {
                self.set(at, "arguments", arguments);
            }
        }
        self.message.set("stopReason", json!(reason));
        self.message.set("errorMessage", sentence);
    }
}
