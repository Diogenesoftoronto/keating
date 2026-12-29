//! What the tutor can do besides talking.

use std::sync::Arc;

use keating_contracts::message::Part;
use keating_core::failure::Result;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::{answers::Boxed, ask::ToolText};

/// Something that the model can ask for.
pub trait Tool: Send + Sync {
    /// What the model learns about it.
    fn text(&self) -> &ToolText;

    /// Does it. A failure goes back to the model as the result of the call, and the lesson goes on.
    fn run(self: Arc<Self>, call: Call) -> Boxed<'static, Result<Outcome>>;
}

/// One use of a tool.
#[derive(Debug, Clone)]
pub struct Call {
    pub id: String,
    pub arguments: Value,
    /// The id of the conversation.
    pub session: String,
    /// The learner has stopped the tutor. What a tool does on a thread of its own must end then.
    pub stop: CancellationToken,
}

/// What a tool gives back.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    /// Pieces for the model, texts or pictures.
    pub content: Vec<Value>,
    /// More for the screens. The model does not read it.
    pub details: Value,
}

impl Outcome {
    pub fn text(text: &str) -> Self {
        Self { content: vec![Part::Text(text).into()], details: json!({}) }
    }

    pub fn with_details(self, details: Value) -> Self {
        Self { details, ..self }
    }
}
