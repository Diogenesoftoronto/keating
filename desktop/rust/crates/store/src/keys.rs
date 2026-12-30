//! Provider keys and sign-ins, in the encrypted file of the data folder.

use std::path::PathBuf;

use keating_core::{
    credentials::{Credentials, Keyring, LegacyKeys, PROVIDER_KEYS_STORE, Persistence},
    failure::Result,
    keyring::SystemKeyring,
    safe_storage::Key,
};
use serde_json::{Value, json};

use crate::keeper::{Keeper, Service};

/// Where the key comes from that encrypts the others.
pub enum KeyringChoice {
    /// The keyring of this system, as the Electron app uses it.
    System(SystemKeyring),
    /// This key, or none: then new keys stay in memory. For tests.
    Fixed(Option<Key>),
}

impl Keyring for KeyringChoice {
    async fn key(&self) -> Option<Key> {
        match self {
            Self::System(keyring) => keyring.key().await,
            Self::Fixed(key) => key.clone(),
        }
    }
}

/// The first versions of the Electron app kept keys as plain text in the shared store.
struct OldKeys(Keeper);

impl LegacyKeys for OldKeys {
    async fn get(&self, id: &str) -> Result<Value> {
        self.0.ask(Service::Store, "get", &json!({ "storeName": PROVIDER_KEYS_STORE, "key": id })).await
    }

    async fn delete(&self, id: &str) -> Result<()> {
        self.0.ask(Service::Store, "delete", &json!({ "storeName": PROVIDER_KEYS_STORE, "key": id })).await
    }

    async fn keys(&self) -> Result<Vec<String>> {
        self.0.ask(Service::Store, "keys", &json!({ "storeName": PROVIDER_KEYS_STORE })).await
    }

    async fn clear(&self) -> Result<()> {
        self.0.ask(Service::Store, "clear", &json!({ "storeName": PROVIDER_KEYS_STORE })).await
    }
}

/// The names are those of the web app: `openai`, `oauth:anthropic`, the name of a provider that the learner added.
pub struct Keys(Credentials<KeyringChoice, OldKeys>);

impl Keys {
    pub(crate) fn new(path: PathBuf, keyring: KeyringChoice, keeper: Keeper) -> Self {
        Self(Credentials::new(path, keyring, OldKeys(keeper)))
    }

    /// Whether new keys are still there after a restart.
    pub async fn status(&self) -> Result<Persistence> {
        self.0.status().await
    }

    pub async fn get(&self, id: &str) -> Result<Option<String>> {
        self.0.get(id).await
    }

    pub async fn set(&self, id: &str, value: &str) -> Result<()> {
        self.0.set(id, value).await
    }

    pub async fn remove(&self, id: &str) -> Result<()> {
        self.0.delete(id).await
    }

    /// The names of the keys that can be read now, sorted.
    pub async fn ids(&self) -> Result<Vec<String>> {
        self.0.keys().await
    }
}
