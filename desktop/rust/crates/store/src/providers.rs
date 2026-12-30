//! Model providers that the learner added: a server of their own, or one that
//! Keating does not know. The web app keeps them under the same names.

use keating_contracts::model::Model;
use keating_core::{failure::Result, vault};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::writer::{Change, Writer};

const PROVIDERS: &str = "custom-providers";

/// A provider as it is saved. Fields of other versions stay as they are.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    /// Its models and its key are known under this name.
    #[serde(default)]
    pub name: String,
    /// `ollama`, `llama.cpp`, `vllm`, `lmstudio`, `gateway`, `synthetic`, `openai-completions`, `openai-responses` or `anthropic-messages`.
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(rename = "baseUrl", default)]
    pub base_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<Model>>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

impl Provider {
    pub fn new(name: &str, kind: &str, base_url: &str) -> Self {
        Self {
            id: crate::new_id(),
            name: name.to_owned(),
            kind: kind.to_owned(),
            base_url: base_url.to_owned(),
            models: None,
            rest: Map::new(),
        }
    }

    /// The key that the web app saves with a provider. This app keeps keys only
    /// where they are encrypted, and never writes one here.
    pub fn key_beside_it(&self) -> Option<&str> {
        self.rest.get("apiKey")?.as_str().filter(|key| !key.is_empty())
    }

    /// The name of its key among the others. That is its own name, as in the web app, unless the encrypted file takes no
    /// such name: a learner's names have capitals and spaces.
    pub fn key_name(&self) -> String {
        match vault::check_id(&self.name) {
            Ok(()) => self.name.clone(),
            Err(_) => format!("server:{}", self.id.to_lowercase()),
        }
    }

    /// For when the key has found a better place, or none.
    pub fn forget_key_beside_it(&mut self) {
        self.rest.remove("apiKey");
    }

    /// Which gateway it is, when `kind` is `gateway`: `bifrost`, `plexus`, `litellm` or `generic`.
    pub fn gateway(&self) -> Option<&str> {
        self.rest.get("gatewayKind")?.as_str()
    }

    pub fn set_gateway(&mut self, gateway: Option<&str>) {
        match gateway {
            Some(gateway) => drop(self.rest.insert("gatewayKind".to_owned(), gateway.into())),
            None => drop(self.rest.remove("gatewayKind")),
        }
    }
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Providers(Writer);

impl Providers {
    pub(crate) fn new(writer: Writer) -> Self {
        Self(writer)
    }

    pub async fn all(&self) -> Result<Vec<Provider>> {
        let saved: Vec<Value> = self.0.read_all(PROVIDERS).await?;
        // One that nobody can read does not hide the others.
        let mut providers: Vec<_> = saved.into_iter().filter_map(|saved| Provider::deserialize(saved).ok()).collect();
        providers.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(providers)
    }

    pub async fn save(&self, provider: &Provider) -> Result<()> {
        self.0.write(vec![Change::put(PROVIDERS, provider.id.as_str(), provider)?]).await
    }

    pub async fn remove(&self, id: &str) -> Result<()> {
        self.0.write(vec![Change::remove(PROVIDERS, id)]).await
    }
}
