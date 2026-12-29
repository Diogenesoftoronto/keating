//! Sign-ins and provider keys. They stay on this computer, encrypted with a key
//! from the system's keyring, and never enter the store that the learner's
//! devices share.

use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    path::PathBuf,
    sync::Arc,
};

use serde::Serialize;
use serde_json::{Map, Value, value::RawValue};
use tokio::sync::Mutex;

use crate::{
    failure::{Failure, Result, told},
    json,
    requests::{method, name, only, params},
    safe_storage::Key,
    vault::{MAX_ENTRIES, MAX_FILE_BYTES, Vault, check_id, check_value},
};

/// Where the first versions of the app kept keys as plain text, in the shared store.
pub const PROVIDER_KEYS_STORE: &str = "provider-keys";
/// The page's sentence for every failure of the storage itself.
pub const FAILED: &str = "Secure credential storage could not complete the request.";
pub const REPLAYED: &str = "Credential request id has already been used.";

const MAX_METHOD: usize = 64;
const MAX_REQUESTED_ID: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CredentialCall {
    Status,
    Keys,
    Clear,
    Get(String),
    Has(String),
    Delete(String),
    Set(String, String),
}

/// The part of the checks that comes before the request's id counts as used.
pub struct Checked {
    method: String,
    fields: Map<String, Value>,
}

impl Checked {
    pub fn new(id: &str, raw_method: &RawValue, raw: Option<&RawValue>) -> Result<Self> {
        let fields = raw.map(|raw| format!(r#","params":{}"#, raw.get())).unwrap_or_default();
        json::check_bounds(&format!(r#"{{"id":{},"method":{}{fields}}}"#, json::quoted(id), raw_method.get()))?;
        let method = method(raw_method);
        let method = name(Some(&method), "Credential method", MAX_METHOD)?;
        if !["get", "set", "delete", "keys", "has", "clear", "status"].contains(&method) {
            return Err(told("Credential method is not supported."));
        }
        Ok(Self { method: method.to_owned(), fields: params(raw)? })
    }

    pub fn call(self) -> Result<CredentialCall> {
        let fields = &self.fields;
        let id = || Ok::<_, Failure>(name(fields.get("id"), "Credential id", MAX_REQUESTED_ID)?.to_owned());
        only(
            fields,
            match self.method.as_str() {
                "get" | "has" | "delete" => &["id"],
                "set" => &["id", "value"],
                _ => &[],
            },
        )?;
        Ok(match self.method.as_str() {
            "get" => CredentialCall::Get(id()?),
            "has" => CredentialCall::Has(id()?),
            "delete" => CredentialCall::Delete(id()?),
            "set" => match (id()?, fields.get("value")) {
                (id, Some(Value::String(value))) => CredentialCall::Set(id, value.clone()),
                _ => return Err(told("Credential value is invalid.")),
            },
            "keys" => CredentialCall::Keys,
            "clear" => CredentialCall::Clear,
            _ => CredentialCall::Status,
        })
    }
}

/// Where credentials are kept, as the page learns it from `status()`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Persistence {
    /// In the file, encrypted.
    Encrypted,
    /// In memory until the app closes: there is no keyring, or it stays locked.
    Session,
}

/// Gives the key that encrypts credentials, or nothing while there is none.
pub trait Keyring: Send + Sync {
    fn key(&self) -> impl Future<Output = Option<Key>> + Send;
}

/// The keys that an old version left in the shared store.
pub trait LegacyKeys: Send + Sync {
    fn get(&self, id: &str) -> impl Future<Output = Result<Value>> + Send;
    fn delete(&self, id: &str) -> impl Future<Output = Result<()>> + Send;
    fn keys(&self) -> impl Future<Output = Result<Vec<String>>> + Send;
    fn clear(&self) -> impl Future<Output = Result<()>> + Send;
}

pub struct Credentials<K, L> {
    keyring: K,
    legacy: L,
    vault: Arc<Vault>,
    /// What could not be encrypted yet. The lock also keeps requests in order.
    session: Mutex<BTreeMap<String, String>>,
}

impl<K: Keyring, L: LegacyKeys> Credentials<K, L> {
    pub fn new(path: PathBuf, keyring: K, legacy: L) -> Self {
        Self { keyring, legacy, vault: Arc::new(Vault::new(path)), session: Mutex::default() }
    }

    pub async fn status(&self) -> Result<Persistence> {
        self.promote(&mut *self.session.lock().await).await
    }

    pub async fn get(&self, id: &str) -> Result<Option<String>> {
        check_id(id)?;
        let session = &mut *self.session.lock().await;
        self.promote(session).await?;
        self.find(session, id).await
    }

    pub async fn has(&self, id: &str) -> Result<bool> {
        Ok(self.get(id).await?.is_some())
    }

    pub async fn set(&self, id: &str, value: &str) -> Result<()> {
        check_id(id)?;
        check_value(value)?;
        let session = &mut *self.session.lock().await;
        self.promote(session).await?;
        self.store(session, id, value).await.map(drop)
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        check_id(id)?;
        let session = &mut *self.session.lock().await;
        let name = id.to_owned();
        self.on_disk(move |vault| vault.delete(&name)).await?;
        self.legacy.delete(id).await?;
        session.remove(id);
        Ok(())
    }

    /// The names of the credentials that can be read now, sorted.
    pub async fn keys(&self) -> Result<Vec<String>> {
        let session = &mut *self.session.lock().await;
        self.promote(session).await?;
        let mut ids: BTreeSet<String> = self.on_disk(Vault::ids).await?.into_iter().collect();
        ids.extend(self.legacy.keys().await?);
        ids.extend(session.keys().cloned());
        let mut readable = Vec::new();
        for id in ids {
            check_id(&id)?;
            if self.find(session, &id).await?.is_some() {
                readable.push(id);
            }
        }
        Ok(readable)
    }

    pub async fn clear(&self) -> Result<()> {
        let session = &mut *self.session.lock().await;
        self.on_disk(Vault::clear).await?;
        self.legacy.clear().await?;
        session.clear();
        Ok(())
    }

    async fn find(&self, session: &mut BTreeMap<String, String>, id: &str) -> Result<Option<String>> {
        if let Some(value) = session.get(id) {
            return Ok(Some(value.clone()));
        }
        let name = id.to_owned();
        if let Some(sealed) = self.on_disk(move |vault| vault.sealed(&name)).await?
            && let Some(key) = self.keyring.key().await
        {
            return Vault::open(&sealed, &key).map(Some);
        }
        match self.legacy.get(id).await? {
            Value::Null => Ok(None),
            Value::String(value) => {
                check_value(&value)?;
                self.store(session, id, &value).await?;
                Ok(Some(value))
            }
            _ => Err(told("Legacy credential has an invalid value.")),
        }
    }

    /// Encrypts what waited in memory, once there is a key.
    async fn promote(&self, session: &mut BTreeMap<String, String>) -> Result<Persistence> {
        // A damaged file must show as an error, never as a missing keyring.
        self.on_disk(Vault::check).await?;
        if self.keyring.key().await.is_none() {
            return Ok(Persistence::Session);
        }
        for (id, value) in session.clone() {
            if !self.store(session, &id, &value).await? {
                return Ok(Persistence::Session);
            }
        }
        Ok(Persistence::Encrypted)
    }

    /// True when the credential is in the file, false when it only stays in memory.
    async fn store(&self, session: &mut BTreeMap<String, String>, id: &str, value: &str) -> Result<bool> {
        let Some(key) = self.keyring.key().await else {
            self.remember(session, id, value).await?;
            return Ok(false);
        };
        let (name, text) = (id.to_owned(), value.to_owned());
        self.on_disk(move |vault| vault.set(&name, &text, &key)).await?;
        // The plain copy goes only after the encrypted one is safe on the disk.
        self.legacy.delete(id).await?;
        session.remove(id);
        Ok(true)
    }

    async fn remember(&self, session: &mut BTreeMap<String, String>, id: &str, value: &str) -> Result<()> {
        let mut ids: BTreeSet<String> = self.on_disk(Vault::ids).await?.into_iter().collect();
        ids.extend(session.keys().cloned());
        ids.insert(id.to_owned());
        if ids.len() > MAX_ENTRIES {
            return Err(told("Credential vault has too many entries."));
        }
        let others = session.iter().filter(|(known, _)| *known != id);
        let size: usize = others.map(|(id, value)| id.len() + value.len()).sum();
        if size + id.len() + value.len() > MAX_FILE_BYTES {
            return Err(told("Session credential storage is too large."));
        }
        session.insert(id.to_owned(), value.to_owned());
        Ok(())
    }

    async fn on_disk<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Vault) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || work(&vault)).await.map_err(Failure::hidden)?
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex as SyncMutex;

    use super::*;

    #[derive(Default)]
    struct FakeKeyring(SyncMutex<Option<Key>>);

    impl Keyring for &FakeKeyring {
        async fn key(&self) -> Option<Key> {
            self.0.lock().unwrap().clone()
        }
    }

    /// An old store, with a list of what was asked of it.
    #[derive(Default)]
    struct FakeLegacy {
        values: SyncMutex<BTreeMap<String, Value>>,
        calls: SyncMutex<Vec<String>>,
    }

    impl LegacyKeys for &FakeLegacy {
        async fn get(&self, id: &str) -> Result<Value> {
            Ok(self.values.lock().unwrap().get(id).cloned().unwrap_or_default())
        }

        async fn delete(&self, id: &str) -> Result<()> {
            self.calls.lock().unwrap().push(format!("delete {id}"));
            self.values.lock().unwrap().remove(id);
            Ok(())
        }

        async fn keys(&self) -> Result<Vec<String>> {
            Ok(self.values.lock().unwrap().keys().cloned().collect())
        }

        async fn clear(&self) -> Result<()> {
            self.values.lock().unwrap().clear();
            Ok(())
        }
    }

    fn unlock(keyring: &FakeKeyring) {
        *keyring.0.lock().unwrap() = Some(Key::linux(b"password"));
    }

    fn lock(keyring: &FakeKeyring) {
        *keyring.0.lock().unwrap() = None;
    }

    #[tokio::test]
    async fn survives_a_restart_without_a_readable_trace() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("credentials.v1.json");
        let (keyring, legacy) = (FakeKeyring::default(), FakeLegacy::default());
        unlock(&keyring);
        let service = Credentials::new(path.clone(), &keyring, &legacy);
        assert_eq!(service.status().await, Ok(Persistence::Encrypted));
        assert_eq!(service.get("openai").await, Ok(None));
        service.set("openai", "a very secret key").await.unwrap();
        service.set("anthropic", "").await.unwrap();
        service.set("openai", "another secret key").await.unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("secret"));

        let service = Credentials::new(path.clone(), &keyring, &legacy);
        assert_eq!(service.get("openai").await, Ok(Some("another secret key".into())));
        assert_eq!(service.get("anthropic").await, Ok(Some(String::new())));
        assert_eq!(service.keys().await, Ok(vec!["anthropic".into(), "openai".into()]));
        service.delete("anthropic").await.unwrap();
        assert_eq!(service.has("anthropic").await, Ok(false));
        service.clear().await.unwrap();
        assert_eq!(service.keys().await, Ok(vec![]));
        let left: Vec<_> = std::fs::read_dir(folder.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(left, ["credentials.v1.json"], "no temporary file stays behind");
    }

    #[tokio::test]
    async fn keeps_new_credentials_in_memory_until_there_is_a_key() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("credentials.v1.json");
        let (keyring, legacy) = (FakeKeyring::default(), FakeLegacy::default());
        let service = Credentials::new(path.clone(), &keyring, &legacy);
        assert_eq!(service.status().await, Ok(Persistence::Session));
        service.set("openai", "a key").await.unwrap();
        assert_eq!(service.get("openai").await, Ok(Some("a key".into())));
        assert_eq!(service.keys().await, Ok(vec!["openai".into()]));
        assert!(!path.exists(), "nothing unencrypted reaches the disk");

        // Closing the app forgets it.
        assert_eq!(Credentials::new(path.clone(), &keyring, &legacy).get("openai").await, Ok(None));

        // The keyring opens while the app runs: what waited is encrypted at once.
        unlock(&keyring);
        assert_eq!(service.status().await, Ok(Persistence::Encrypted));
        assert_eq!(
            Credentials::new(path.clone(), &keyring, &legacy).get("openai").await,
            Ok(Some("a key".into()))
        );

        // Locked again, the encrypted one cannot be read, but it can be removed and it is not lost.
        lock(&keyring);
        assert_eq!(service.get("openai").await, Ok(None));
        assert_eq!(service.keys().await, Ok(vec![]));
        unlock(&keyring);
        assert_eq!(service.get("openai").await, Ok(Some("a key".into())));
        lock(&keyring);
        service.delete("openai").await.unwrap();
        unlock(&keyring);
        assert_eq!(service.get("openai").await, Ok(None));
    }

    #[tokio::test]
    async fn moves_an_old_plain_key_only_after_it_is_encrypted() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("credentials.v1.json");
        let (keyring, legacy) = (FakeKeyring::default(), FakeLegacy::default());
        legacy.values.lock().unwrap().insert("openai".into(), "old key".into());
        let service = Credentials::new(path.clone(), &keyring, &legacy);
        assert_eq!(service.get("openai").await, Ok(Some("old key".into())));
        assert_eq!(*legacy.calls.lock().unwrap(), Vec::<String>::new(), "without a key the old copy stays");
        unlock(&keyring);
        assert_eq!(service.keys().await, Ok(vec!["openai".into()]));
        assert_eq!(*legacy.calls.lock().unwrap(), ["delete openai"]);
        assert_eq!(service.get("openai").await, Ok(Some("old key".into())));

        // A key the learner removes is not brought back from the old store.
        legacy.values.lock().unwrap().insert("anthropic".into(), "older key".into());
        service.delete("anthropic").await.unwrap();
        assert_eq!(service.get("anthropic").await, Ok(None));
        legacy.values.lock().unwrap().insert("odd".into(), serde_json::json!({ "token": "x" }));
        assert_eq!(service.get("odd").await, Err(told("Legacy credential has an invalid value.")));
    }

    #[tokio::test]
    async fn never_overwrites_a_damaged_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("credentials.v1.json");
        crate::vault::write_private(&path, b"{\"version\":1,\"entries\":{\"a\":\"AA").unwrap();
        let (keyring, legacy) = (FakeKeyring::default(), FakeLegacy::default());
        let service = Credentials::new(path.clone(), &keyring, &legacy);
        for keyring_is_open in [false, true] {
            if keyring_is_open {
                unlock(&keyring);
            }
            let corrupt = || told("Credential vault is corrupt.");
            assert_eq!(service.status().await, Err(corrupt()));
            assert_eq!(service.set("openai", "x").await, Err(corrupt()));
            assert_eq!(service.delete("openai").await, Err(corrupt()));
            assert_eq!(service.clear().await, Err(corrupt()));
        }
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"version\":1,\"entries\":{\"a\":\"AA");
    }

    #[tokio::test]
    async fn memory_has_the_limits_of_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let (keyring, legacy) = (FakeKeyring::default(), FakeLegacy::default());
        let service = Credentials::new(folder.path().join("credentials.v1.json"), &keyring, &legacy);
        let large = "x".repeat(128 * 1024);
        for index in 0..7 {
            service.set(&format!("id{index}"), &large).await.unwrap();
        }
        assert_eq!(service.set("id7", &large).await, Err(told("Session credential storage is too large.")));
        service.set("id0", "small").await.unwrap();
        service.set("id7", &large).await.unwrap();
        assert_eq!(service.set("id8", &format!("{large}x")).await, Err(told("Credential value is invalid.")));
        assert_eq!(service.set("Id", "x").await, Err(told("Credential id is invalid.")));
    }
}
