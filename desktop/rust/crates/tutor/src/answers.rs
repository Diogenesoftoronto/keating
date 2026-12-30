//! Where answers come from, and the place where later pieces wrap a step of a
//! lesson.

use std::{pin::Pin, time::Duration};

use keating_contracts::{
    message::Message,
    model::{Model, ThinkingLevel},
};

use crate::{
    answer::Change,
    ask::{Ask, ToolText},
    models::KeyCheck,
    network::Key,
    notorganic::Account,
    trouble::Trouble,
};

pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// One step of a lesson: what a model is asked. It is owned, so that a wrapper can change it.
#[derive(Debug, Clone)]
pub struct Step {
    pub model: Model,
    pub system: String,
    /// What the model may read of the conversation.
    pub messages: Vec<Message>,
    pub tools: Vec<ToolText>,
    pub thinking: ThinkingLevel,
    pub max_tokens: Option<u64>,
    pub temperature: Option<f64>,
    /// The id of the conversation.
    pub session: String,
}

impl Step {
    pub fn ask(&self) -> Ask<'_> {
        Ask {
            model: &self.model,
            system: &self.system,
            messages: &self.messages,
            tools: &self.tools,
            thinking: self.thinking,
            max_tokens: self.max_tokens,
            temperature: self.temperature,
            session: &self.session,
        }
    }
}

/// Hears how an answer goes on.
pub trait Live: Send {
    fn changed(&mut self, change: Change);

    /// The provider could not answer now. It is asked again after the pause.
    fn waits(&mut self, _trouble: &Trouble, _pause: Duration) {}
}

/// Nobody listens: only the whole answer counts.
impl Live for () {
    fn changed(&mut self, _change: Change) {}
}

/// Gives answers: whole messages, and on the way to them what changes.
///
/// [`crate::network::Direct`] asks the provider. A wrapper holds other
/// `Answers`. Before it asks them it can add to the step; it can let a draft go
/// to a [`Live`] of its own, look at it, ask again, and pass on only what the
/// learner should read. An answer that failed is a message too: its stop reason
/// and its error say so.
///
/// Dropping the future stops the answer.
pub trait Answers: Send + Sync {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message>;

    /// Tries whether the provider of this model takes the key.
    fn check_key<'a>(&'a self, _model: &'a Model, _key: &'a Key) -> Boxed<'a, KeyCheck> {
        Box::pin(async { KeyCheck::unknown("This provider can't be checked here. Send a message to try the key.") })
    }

    /// The learner's account at Not Organic, when it can answer here.
    fn account(&self) -> Option<&Account> {
        None
    }
}
