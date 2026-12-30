//! The records of Keating's attempts to teach better, and which of its rules
//! are in use. The web app made them; `web/src/keating/teaching-evolution-store.ts`
//! keeps them in a database of its own, under the same names. What they mean is in
//! `keating_contracts::learning::evolution`.

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex, PoisonError},
};

use keating_contracts::learning::evolution::{self, Change as Choice, Run, STATE};
use keating_core::failure::{Result, told};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;

use crate::{
    learning::Clock,
    writer::{Change, Writer},
};

const RECORDS: &str = "keating-teaching-evolution/records";
const EXPERIMENTS: &str = "experiments/";

/// The web app gives these records no name of their own inside.
#[derive(Deserialize, Serialize)]
struct Entry {
    id: String,
    value: Value,
}

type Records = BTreeMap<String, Value>;

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Teaching {
    writer: Writer,
    clock: Clock,
    changes: watch::Sender<u64>,
    /// What the tutor is told with these usual instructions. To check a rule takes all its records.
    told: Arc<Mutex<HashMap<String, Option<String>>>>,
}

impl Teaching {
    pub(crate) fn new(writer: Writer, clock: Clock) -> Self {
        Self { writer, clock, changes: watch::Sender::default(), told: Arc::default() }
    }

    /// Says when something was tried or chosen.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    async fn records(&self) -> Result<Records> {
        let entries: Vec<Entry> = self.writer.read_all(RECORDS).await?;
        Ok(entries.into_iter().map(|entry| (entry.id, entry.value)).collect())
    }

    /// Every attempt, the newest first. `prompts` are the saved proposals of a wording, and `usual` is what the
    /// tutor is told without any rule.
    pub async fn runs(&self, prompts: &[Value], usual: &str) -> Result<Vec<Run>> {
        let records = self.records().await?;
        let experiments = records.iter().filter(|(key, _)| key.starts_with(EXPERIMENTS)).map(|(_, record)| record);
        Ok(evolution::runs(&records, experiments, prompts, usual))
    }

    /// The instructions with the rules that are in use, when some were tested with these usual ones.
    pub async fn instructions(&self, usual: &str) -> Result<Option<String>> {
        let lock = || self.told.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = lock().get(usual) {
            return Ok(known.clone());
        }
        let turn = *self.changes.borrow();
        let state: Option<Entry> = self.writer.read(RECORDS, STATE).await?;
        // Few learners have any of this, so most lessons begin without reading more.
        let is_any = state.is_some_and(|state| !state.value["active"].is_null());
        let told = if is_any { evolution::instructions(&self.records().await?, usual) } else { None };
        // A choice that was made in the meantime counts the next time.
        if *self.changes.borrow() == turn {
            lock().insert(usual.to_owned(), told.clone());
        }
        Ok(told)
    }

    /// Takes a rule back, or uses it again. It counts for lessons that begin after this.
    pub async fn change(&self, choice: Choice<'_>) -> Result<()> {
        let records = self.records().await?;
        let state = evolution::change(&records, choice, (self.clock)());
        let Some(state) = state else {
            return Err(told("The records of this change are not complete, so it was left as it is."));
        };
        let saving = self.writer.write(vec![put(STATE, state)?]);
        self.has_changed();
        saving.await
    }

    fn has_changed(&self) {
        self.changes.send_modify(|count| *count += 1);
        self.told.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }

    /// Takes over what a page of the web app has. Tells how much of it is new.
    pub(crate) async fn take(&self, theirs: Records) -> Result<usize> {
        let mut changes = Vec::new();
        for (key, value) in theirs {
            let ours: Option<Entry> = self.writer.read(RECORDS, &key).await?;
            let value = match ours {
                None => value,
                Some(ours) if key == STATE => {
                    let both = evolution::joined(&ours.value, &value);
                    if both == ours.value {
                        continue;
                    }
                    both
                }
                // The others are never changed once they are written.
                Some(_) => continue,
            };
            changes.push(put(&key, value)?);
        }
        let count = changes.len();
        if count > 0 {
            self.writer.write(changes).await?;
            self.has_changed();
        }
        Ok(count)
    }
}

fn put(key: &str, value: Value) -> Result<Change> {
    Change::put(RECORDS, key, &Entry { id: key.to_owned(), value })
}

/// Whether this is a name that the web app gives to such a record.
pub(crate) fn is_name(key: &str) -> bool {
    let part = |rest: &str| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    let shelves = ["revisions", "raw", "experiments", "suites", "wiki"];
    key == STATE || key.split_once('/').is_some_and(|(shelf, rest)| shelves.contains(&shelf) && part(rest))
}
