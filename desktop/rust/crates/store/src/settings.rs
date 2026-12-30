//! What the web app keeps in the page's local storage: settings, the learner's
//! profile, the theme. Here it lies in the learner's store, under the same names
//! and as the same texts.

use std::{
    collections::HashMap,
    sync::{Arc, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard},
};

use keating_contracts::json;
use keating_core::failure::Result;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::sync::watch;

use crate::{
    activities::is_of_activity,
    now_millis,
    writer::{Change, Saving, Writer},
};

/// Read at the start and kept in memory.
pub(crate) const SETTINGS: &str = "local-storage";

/// A text of the page's local storage.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Its name there.
    pub id: String,
    /// Null when it was removed. The entry stays, so that nothing older takes its place.
    pub text: Option<String>,
    /// In milliseconds since 1970.
    pub changed_at: i64,
}

type Entries = HashMap<String, Entry>;

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Settings {
    entries: Arc<RwLock<Entries>>,
    changes: watch::Sender<u64>,
    writer: Writer,
}

impl Settings {
    pub(crate) fn new(writer: Writer, entries: Vec<Entry>) -> Self {
        let entries = entries.into_iter().map(|entry| (entry.id.clone(), entry)).collect();
        Self { entries: Arc::new(RwLock::new(entries)), changes: watch::Sender::default(), writer }
    }

    fn read(&self) -> RwLockReadGuard<'_, Entries> {
        self.entries.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self) -> RwLockWriteGuard<'_, Entries> {
        self.entries.write().unwrap_or_else(PoisonError::into_inner)
    }

    /// The text under this name, as the web app keeps it.
    pub fn text(&self, name: &str) -> Option<String> {
        self.read().get(name)?.text.clone()
    }

    /// A value that the web app keeps as JSON. Nothing when it is not there or something else.
    pub fn get<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let value = json::parse(self.read().get(name)?.text.as_deref()?).ok()?;
        serde_json::from_value(value).ok()
    }

    pub fn set_text(&self, name: &str, text: &str) -> Saving {
        self.put(name, Some(text.to_owned()))
    }

    pub fn set(&self, name: &str, value: &impl Serialize) -> Saving {
        self.put(name, Some(serde_json::to_string(value).expect("a setting is JSON")))
    }

    pub fn remove(&self, name: &str) -> Saving {
        self.put(name, None)
    }

    fn put(&self, name: &str, text: Option<String>) -> Saving {
        debug_assert!(!is_of_activity(name), "{name} belongs to an activity");
        let entries = &mut *self.change();
        // Every write makes the store larger for ever, so what is there already is not written again.
        if entries.get(name).map_or(text.is_none(), |known| known.text == text) {
            return Saving::settled(Ok(()));
        }
        let entry = Entry { id: name.to_owned(), text, changed_at: now_millis() };
        match Change::put(SETTINGS, name, &entry) {
            Ok(change) => {
                entries.insert(name.to_owned(), entry);
                self.changes.send_modify(|count| *count += 1);
                self.writer.write(vec![change])
            }
            Err(failure) => Saving::settled(Err(failure)),
        }
    }

    /// Takes over texts of the Electron app that are newer than those here, and counts them.
    pub(crate) async fn take(&self, texts: Vec<Entry>) -> Result<usize> {
        let (count, written) = {
            let entries = &mut *self.change();
            let is_newer = |entry: &Entry| {
                entries
                    .get(&entry.id)
                    .is_none_or(|known| known.changed_at < entry.changed_at && known.text != entry.text)
            };
            let newer: Vec<_> = texts.into_iter().filter(is_newer).collect();
            let changes = newer.iter().map(|entry| Change::put(SETTINGS, entry.id.as_str(), entry));
            let written = self.writer.write(changes.collect::<Result<_>>()?);
            let count = newer.len();
            entries.extend(newer.into_iter().map(|entry| (entry.id.clone(), entry)));
            (count, written)
        };
        if count > 0 {
            self.changes.send_modify(|count| *count += 1);
        }
        written.await?;
        Ok(count)
    }

    /// Everything that is set, to keep it for the next start.
    pub(crate) fn entries(&self) -> Vec<Entry> {
        self.read().values().cloned().collect()
    }

    /// Takes over what the store holds, except where something newer is here already.
    pub(crate) fn load(&self, stored: Vec<Entry>) {
        let entries = &mut *self.change();
        let is_newer = |entry: &Entry| entries.get(&entry.id).is_none_or(|known| entry.changed_at > known.changed_at);
        let newer: Vec<_> = stored.into_iter().filter(is_newer).collect();
        if !newer.is_empty() {
            entries.extend(newer.into_iter().map(|entry| (entry.id.clone(), entry)));
            self.changes.send_modify(|count| *count += 1);
        }
    }

    /// Counts the changes, for whoever shows a setting.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }
}
