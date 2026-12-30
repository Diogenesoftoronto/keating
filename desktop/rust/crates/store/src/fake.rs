//! A store in memory, for tests and photographs. It answers like the host and
//! can be told to fail. Never part of a released app.
//!
//! ```
//! # async fn example() -> keating_core::failure::Result<()> {
//! let folder = tempfile::tempdir().unwrap();
//! let store = keating_store::fake::open(folder.path());
//! store.ready().await?;
//! store.settings().set_text("theme", "dark").await?;
//! # Ok(()) }
//! ```

use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use keating_core::{
    environment::Environment,
    failure::{Failure, Result},
    folders::{DataFolder, Resources},
    safe_storage::Key,
};
use serde_json::{Value, json, value::RawValue};

use crate::{
    KeyringChoice, Store,
    codebases::Reader,
    keeper::{Plan, Service},
};

/// What a store holds. It outlives the app that uses it, like a folder.
#[derive(Default)]
pub struct Memory(Mutex<Contents>);

#[derive(Default)]
struct Contents {
    entries: BTreeMap<(String, String), Value>,
    /// How often something was written.
    length: u64,
    /// Given for every change, while there is one.
    refusal: Option<Failure>,
    changes: Vec<String>,
    now: Option<i64>,
}

/// The time as a store in memory was told, or the real one.
pub(crate) fn clock(memory: Option<Arc<Memory>>) -> crate::learning::Clock {
    Arc::new(move || memory.as_ref().and_then(|memory| memory.contents().now).unwrap_or_else(crate::now_millis))
}

/// Opens an empty store in memory. The folder is for the files beside it: keys, and what the next start shows.
pub fn open(folder: &Path) -> Store {
    Memory::default().into_store(folder)
}

impl Memory {
    pub fn into_store(self, folder: &Path) -> Store {
        Arc::new(self).store(folder)
    }

    /// Opens this store, as an app would after a restart.
    pub fn store(self: &Arc<Self>, folder: &Path) -> Store {
        let data = DataFolder::open(folder).expect("the folder can be used");
        let mut plan = Plan::new(&Resources::new(folder.to_owned()), data, Environment::new());
        plan.fake = Some(self.clone());
        // Use the built reader and the repositories that come with it.
        let built = Resources::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../dist").into());
        let environment = ["PATH"].into_iter().filter_map(|name| Some((name.into(), std::env::var_os(name)?)));
        let environment = environment.chain([("HOME".into(), folder.into())]).collect();
        plan.reader = Reader::new(&built, &plan.data, &environment);
        // The reader serves the gallery from disk. Give it and its workers an offline fetch for everything else.
        let offline = "--import=data:text/javascript,globalThis.fetch=()=>Promise.reject(TypeError('offline'))";
        plan.reader.environment.insert("NODE_OPTIONS".into(), offline.into());
        Store::open(plan, KeyringChoice::Fixed(Some(Key::linux(b"fake"))))
    }

    fn contents(&self) -> MutexGuard<'_, Contents> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Lets every change fail from now on, or succeed again.
    pub fn refuse(&self, failure: Option<Failure>) {
        self.contents().refusal = failure;
    }

    pub fn get(&self, store: &str, key: &str) -> Option<Value> {
        self.contents().entries.get(&(store.to_owned(), key.to_owned())).cloned()
    }

    /// Everything under this name.
    pub fn all(&self, store: &str) -> Vec<Value> {
        let contents = self.contents();
        contents.entries.iter().filter(|((name, _), _)| name == store).map(|(_, value)| value.clone()).collect()
    }

    pub fn set(&self, store: &str, key: &str, value: Value) {
        let contents = &mut *self.contents();
        contents.entries.insert((store.to_owned(), key.to_owned()), value);
        contents.length += 1;
    }

    /// Sets the clock for the learner's work, in milliseconds since 1970.
    pub fn set_time(&self, now: i64) {
        self.contents().now = Some(now);
    }

    /// Every change that was made, in order: `put sessions s1`.
    pub fn changes(&self) -> Vec<String> {
        self.contents().changes.clone()
    }

    pub(crate) async fn answer(
        &self,
        service: Service,
        operation: &str,
        params: &str,
    ) -> Result<Option<Box<RawValue>>> {
        // Like the host, which is another program: whoever asks waits.
        tokio::task::yield_now().await;
        let params: Value = serde_json::from_str(params).map_err(Failure::hidden)?;
        let contents = &mut *self.contents();
        let text = |field: &str| params[field].as_str().unwrap_or_default().to_owned();
        let (store, key) = (text("storeName"), text("key"));
        let result = match (service, operation) {
            (Service::Store, "stats") => json!({ "peers": 0, "writableLength": contents.length, "topicHex": "" }),
            (Service::Store, "get") => contents.entries.get(&(store, key)).cloned().unwrap_or_default(),
            (Service::Store, "keys") => {
                contents.entries.keys().filter(|entry| entry.0 == store).map(|entry| &*entry.1).collect()
            }
            (Service::Store, "getAllFromIndex") => {
                contents.entries.iter().filter(|(entry, _)| entry.0 == store).map(|(_, value)| value.clone()).collect()
            }
            (Service::Store, "delete") => {
                contents.entries.remove(&(store, key));
                Value::Null
            }
            (Service::Store, "batch") => {
                if let Some(refusal) = &contents.refusal {
                    return Err(refusal.clone());
                }
                for change in params["mutations"].as_array().into_iter().flatten() {
                    let text = |field: &str| change[field].as_str().unwrap_or_default().to_owned();
                    let place = (text("store"), text("key"));
                    contents.changes.push(format!("{} {} {}", text("type"), place.0, place.1));
                    contents.length += 1;
                    match change.get("value") {
                        Some(value) => drop(contents.entries.insert(place, value.clone())),
                        None => drop(contents.entries.remove(&place)),
                    }
                }
                Value::Null
            }
            _ => return Err(Failure::hidden(format!("{operation} is not known."))),
        };
        serde_json::value::to_raw_value(&result).map(Some).map_err(Failure::hidden)
    }
}
