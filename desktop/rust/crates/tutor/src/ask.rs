//! What a model is asked.

use keating_contracts::{
    message::Message,
    model::{Model, ThinkingLevel},
};
use serde_json::Value;

/// One request to a model.
#[derive(Debug, Clone, Copy)]
pub struct Ask<'a> {
    pub model: &'a Model,
    /// The system prompt. Empty for none.
    pub system: &'a str,
    /// The conversation, already without what no model may read.
    pub messages: &'a [Message],
    pub tools: &'a [ToolText],
    pub thinking: ThinkingLevel,
    /// Less than the model could write. Nothing: as much as fits.
    pub max_tokens: Option<u64>,
    pub temperature: Option<f64>,
    /// Names the conversation, so that a provider finds what it kept of it. Empty for none.
    pub session: &'a str,
}

/// What a model learns about a tool.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ToolText {
    pub name: String,
    pub description: String,
    /// A JSON schema.
    pub parameters: Value,
}

impl<'a> Ask<'a> {
    pub fn new(model: &'a Model, messages: &'a [Message]) -> Self {
        Self {
            model,
            system: "",
            messages,
            tools: &[],
            thinking: ThinkingLevel::Off,
            max_tokens: None,
            temperature: None,
            session: "",
        }
    }
}
