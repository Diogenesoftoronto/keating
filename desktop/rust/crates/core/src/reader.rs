//! The Node program that reads what a learner brings along, with the rules of
//! the web app: `desktop/contract/reader`. It is a process of its own, so that
//! something long never keeps the lessons waiting, and it starts when it is
//! first needed. It is spoken to like the host.

use std::sync::Arc;

use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use tokio::sync::{Mutex, broadcast};

use crate::{
    environment::{self, Environment},
    folders::{DataFolder, Resources},
    host::{Host, Refusal, Settings},
};

/// So many events wait for somebody who listens slowly. Only the newest matter.
const WAITING: usize = 64;

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Reader(Arc<Inner>);

struct Inner {
    settings: Settings,
    running: Mutex<Option<Arc<Host>>>,
    events: broadcast::Sender<Event>,
}

/// Something that the reader says without being asked.
#[derive(Debug, Clone)]
pub struct Event {
    pub name: String,
    pub payload: Value,
}

impl Reader {
    pub fn new(resources: &Resources, data: &DataFolder, parent: &Environment) -> Self {
        let mut environment = environment::host(parent);
        environment.insert("KEATING_PAPERS".into(), data.papers().into());
        let settings = Settings { node: resources.node(), script: resources.reader(), environment };
        Self(Arc::new(Inner { settings, running: Mutex::default(), events: broadcast::channel(WAITING).0 }))
    }

    pub fn events(&self) -> broadcast::Receiver<Event> {
        self.0.events.subscribe()
    }

    /// The program, started when it does not run.
    async fn host(&self) -> Result<Arc<Host>, Refusal> {
        let running = &mut *self.0.running.lock().await;
        if let Some(host) = running.as_ref().filter(|host| !host.has_ended()) {
            return Ok(host.clone());
        }
        let events = self.0.events.clone();
        let tell = move |name: &str, payload: &serde_json::value::RawValue| {
            let payload = serde_json::from_str(payload.get()).unwrap_or_default();
            // Nobody has to listen.
            events.send(Event { name: name.to_owned(), payload }).ok();
        };
        let host = Host::start(&self.0.settings, tell).await.map_err(|failure| Refusal::Said(failure.to_string()))?;
        Ok(running.insert(Arc::new(host)).clone())
    }

    /// Asks for something. `method` is one that `desktop/contract/reader` lists.
    pub async fn ask<T: DeserializeOwned>(&self, method: &str, params: impl Serialize) -> Result<T, Refusal> {
        let said = |error: serde_json::Error| Refusal::Said(error.to_string());
        let params = serde_json::to_string(&params).map_err(said)?;
        let answer = self.host().await?.call(method, &params).await?;
        serde_json::from_str(answer.as_deref().map_or("null", |answer| answer.get())).map_err(said)
    }
}
