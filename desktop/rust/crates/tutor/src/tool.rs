//! What the tutor can do besides talking.

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use keating_contracts::message::{Message, Part};
use keating_core::failure::{Result, told};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::{answers::Boxed, ask::ToolText};

/// Something that the model can ask for.
pub trait Tool: Send + Sync {
    /// What the model learns about it.
    fn text(&self) -> &ToolText;

    fn risk(&self) -> Risk;

    /// Does it. The arguments fit the schema. A failure goes back to the model
    /// as the result of the call, and the lesson goes on.
    fn run(self: Arc<Self>, call: Call) -> Boxed<'static, Result<Outcome>>;
}

/// A tool made of its words and a function, which mostly answers with a text. `on` is what the function works with.
pub fn from_function<T, R, O>(text: ToolText, risk: Risk, on: T, run: fn(T, Call) -> R) -> Arc<dyn Tool>
where
    T: Clone + Send + Sync + 'static,
    R: Future<Output = Result<O>> + Send + 'static,
    O: Into<Outcome>,
{
    Arc::new(Function { text, risk, on, run })
}

struct Function<T, R> {
    text: ToolText,
    risk: Risk,
    on: T,
    run: fn(T, Call) -> R,
}

impl<T, R, O> Tool for Function<T, R>
where
    T: Clone + Send + Sync + 'static,
    R: Future<Output = Result<O>> + Send + 'static,
    O: Into<Outcome>,
{
    fn text(&self) -> &ToolText {
        &self.text
    }

    fn risk(&self) -> Risk {
        self.risk
    }

    fn run(self: Arc<Self>, call: Call) -> Boxed<'static, Result<Outcome>> {
        Box::pin(async move {
            let mut outcome: Outcome = (self.run)(self.on.clone(), call).await?.into();
            let is_blank = |piece: &Value| piece["text"].as_str().is_some_and(|text| text.trim().is_empty());
            if outcome.content.iter().all(is_blank) {
                return Err(told("Tool returned an empty result."));
            }
            outcome.details["tool"] = self.text.name.as_str().into();
            Ok(outcome)
        })
    }
}

/// What a tool could do at worst.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Risk {
    /// It only tells or shows something.
    Informational,
    /// It reads what belongs to the learner.
    SensitiveRead,
    StateChange,
    /// Something outside of this computer happens.
    #[serde(rename = "external-side-effect")]
    SideEffect,
    CodeExecution,
    Destructive,
}

/// Whether a turn has read what strangers wrote on the web. Such a text can
/// ask for things, and only the learner may do that.
#[derive(Debug, Clone, Default)]
pub struct Trust(Arc<AtomicBool>);

impl Trust {
    /// From now on until the learner's next message nothing runs that could do harm.
    pub fn has_read_the_web(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    /// Refuses a tool that must not follow an instruction from the web.
    pub fn allows(&self, risk: Risk) -> Result<()> {
        if self.0.load(Ordering::Relaxed) && matches!(risk, Risk::CodeExecution | Risk::Destructive) {
            return Err(told("Untrusted web content cannot trigger code execution or destructive actions."));
        }
        Ok(())
    }
}

/// One use of a tool.
#[derive(Debug, Clone)]
pub struct Call {
    pub id: String,
    pub arguments: Value,
    /// The id of the conversation.
    pub session: String,
    /// What the learner wrote in it until now.
    pub said: Vec<Message>,
    pub trust: Trust,
    /// The learner has stopped the tutor. What a tool does on a thread of its own must end then.
    pub stop: CancellationToken,
}

impl Call {
    /// A text among the arguments, without blanks around it. Empty when it is missing.
    pub fn text(&self, name: &str) -> &str {
        keating_contracts::text::trim(self.arguments[name].as_str().unwrap_or_default())
    }

    pub fn list(&self, name: &str) -> &[Value] {
        self.arguments[name].as_array().map_or(&[], Vec::as_slice)
    }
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

impl From<String> for Outcome {
    fn from(text: String) -> Self {
        Self::text(&text)
    }
}
