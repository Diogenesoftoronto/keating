//! Brings over what the Electron app keeps only in its page: the learner's
//! work, their settings, and the names under which its local server knows them.
//!
//! The page's storage belongs to its address, port included, and for a long
//! time the Electron app took another port on every start. A learner can
//! therefore have many such storages, each with the work of one evening. All of
//! them are joined here, the oldest first.
//!
//! This only ever reads Electron's files. What was taken over is remembered per
//! address, so the next import sees what Electron changed since then. What was
//! changed here in the meantime stays: see `keating_contracts::learning::merge`.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use keating_contracts::{
    json,
    learning::merge::{self, Merged},
    text,
};
use keating_core::failure::{Failure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    chromium::{
        cookies,
        indexed_db::{self, Databases},
        local_storage::{self, Page},
    },
    keys::Keys,
    learning::{Desk, KINDS, LEARNER_STATE, Learning, is_removed, name_of},
    settings::{ACTIVITIES, Entry, Settings, place},
    writer::{Change, Writer},
};

const IMPORTS: &str = "imports";
const DATABASE: &str = "keating-db";
/// The cookies by which the local server knows the learner's courses.
const COOKIES: [&str; 2] = ["keating_course_account", "keating_course_session"];

/// What was taken over.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Imported {
    /// How many starts of the Electron app had something new.
    pub pages: usize,
    pub records: usize,
    pub settings: usize,
    /// Entries that nobody could read. They are still where they were.
    pub unreadable: usize,
}

/// What is known of one address since its last import.
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Seen {
    id: String,
    /// The state of its files. When it is the same, there is nothing new.
    state: String,
    imported_at: i64,
    /// Every entry as it was then, as a short sum.
    entries: BTreeMap<String, String>,
}

/// The storage of one address.
struct Found {
    /// `127.0.0.1_43117`, the way both kinds of storage can name it.
    address: String,
    state: String,
    changed_at: i64,
    databases: Databases,
    texts: BTreeMap<String, String>,
}

pub(crate) struct Importer {
    /// The profile of the Electron app. It is the data folder itself.
    pub profile: PathBuf,
    pub writer: Writer,
    pub learning: Learning,
    pub settings: Settings,
}

fn sum(value: &Value) -> String {
    text::hash(&json::canonical(value))
}

impl Importer {
    pub async fn run(&self, keys: &Keys) -> Result<Imported> {
        if !self.profile.join("IndexedDB").exists() && !self.profile.join("Local Storage").exists() {
            return Ok(Imported::default());
        }
        self.take_cookies(keys).await;
        let seen: Vec<Seen> = self.writer.read_all(IMPORTS).await?;
        let mut seen: HashMap<String, Seen> = seen.into_iter().map(|seen| (seen.id.clone(), seen)).collect();
        let states = seen.iter().map(|(address, seen)| (address.clone(), seen.state.clone())).collect();
        let profile = self.profile.clone();
        let found = tokio::task::spawn_blocking(move || read_new(&profile, &states)).await.map_err(Failure::hidden)?;
        let mut imported = Imported::default();
        for page in found {
            let mut seen = seen.remove(&page.address).unwrap_or_default();
            seen.id = page.address.clone();
            seen.state = page.state.clone();
            seen.imported_at = crate::now_millis();
            imported.pages += 1;
            imported.unreadable += page.databases.values().map(|contents| contents.unreadable).sum::<usize>();
            imported.settings += self.take_texts(&page, &mut seen).await?;
            imported.records += self.take_records(page, &mut seen).await?;
            // Only now: when this run ends in the middle, the next one starts this page again.
            self.writer.write(vec![Change::put(IMPORTS, seen.id.as_str(), &seen)?]).await?;
        }
        if imported.records > 0 {
            self.learning.rest().await;
        }
        Ok(imported)
    }

    async fn take_records(&self, page: Found, seen: &mut Seen) -> Result<usize> {
        let records = page.databases.into_iter().filter(|((database, _), _)| database == DATABASE);
        let records: Vec<(String, Vec<Value>)> = records
            .filter(|((_, kind), _)| KINDS.contains(&kind.as_str()))
            .map(|((_, kind), contents)| {
                (kind, contents.entries.into_iter().filter_map(|entry| entry.value.into_json()).collect())
            })
            .collect();
        if records.is_empty() {
            return Ok(0);
        }
        self.learning
            .change(&KINDS, |desk| {
                let mut count = 0;
                for (kind, records) in records {
                    for record in records {
                        count += usize::from(take_record(desk, &kind, record, seen, &page.address));
                    }
                }
                if count > 0 {
                    desk.update_state(|_| {});
                }
                Ok(count)
            })
            .await
    }

    /// Takes over texts of the page's local storage. Of two settings the later
    /// one counts. Of the states of an activity the longer one does: a page that
    /// was opened again somewhere else begins with an empty one.
    async fn take_texts(&self, page: &Found, seen: &mut Seen) -> Result<usize> {
        let mut settings = Vec::new();
        let mut activities = Vec::new();
        for (name, text) in page.texts.iter().filter(|(name, _)| is_ours(name)) {
            let (key, sum) = (format!("local-storage/{name}"), text::hash(text));
            if seen.entries.get(&key) == Some(&sum) {
                continue;
            }
            seen.entries.insert(key, sum);
            let entry = Entry { id: name.clone(), text: Some(text.clone()), changed_at: page.changed_at };
            if place(name) != ACTIVITIES {
                settings.push(entry);
                continue;
            }
            let known: Option<Entry> = self.writer.read(ACTIVITIES, name).await?;
            let length = |entry: &Entry| entry.text.as_ref().map_or(0, String::len);
            if known.is_none_or(|known| length(&known) < length(&entry)) {
                activities.push(Change::put(ACTIVITIES, name.as_str(), &entry)?);
            }
        }
        let count = activities.len();
        self.writer.write(activities).await?;
        Ok(count + self.settings.take(settings).await?)
    }

    /// The local server knows the learner by a cookie. Like every key it is kept encrypted here.
    async fn take_cookies(&self, keys: &Keys) {
        let profile = self.profile.clone();
        let read = tokio::task::spawn_blocking(move || cookies::read(&profile, "127.0.0.1"));
        let Ok(Ok(cookies)) = read.await else { return };
        for name in COOKIES {
            let id = cookie_id(name);
            if let (Some(value), Ok(None)) = (cookies.get(name), keys.get(&id).await)
                && let Err(cause) = keys.set(&id, value).await
            {
                eprintln!("keating: a cookie was not taken over: {cause}");
            }
        }
    }
}

/// The name of a cookie of the local server among the learner's keys.
pub fn cookie_id(name: &str) -> String {
    format!("cookie:{name}")
}

/// Takes over one record. True when that changed something.
fn take_record(desk: &mut Desk, kind: &str, theirs: Value, seen: &mut Seen, address: &str) -> bool {
    let Some(id) = name_of(kind, &theirs) else { return false };
    let (key, sum_now) = (format!("{kind}/{id}"), sum(&theirs));
    let last = seen.entries.insert(key, sum_now.clone());
    if last.as_ref() == Some(&sum_now) {
        return false;
    }
    let time = |record: &Value| record["updatedAt"].as_f64().or(record["createdAt"].as_f64()).unwrap_or_default();
    let taken = match desk.saved(kind, &id) {
        None => theirs,
        Some(mark) if is_removed(mark) => {
            // Removed here. It comes back only when Electron changed it after that.
            if time(&theirs) <= mark["removedAt"].as_f64().unwrap_or(f64::INFINITY) {
                return false;
            }
            theirs
        }
        // Nobody changed it here since the last import.
        Some(ours) if kind != LEARNER_STATE && Some(sum(ours)) == last => theirs,
        Some(ours) => match merge::records(kind, ours, &theirs) {
            Merged::Ours => return false,
            Merged::One(record) => record,
            Merged::Both => {
                let mut other = theirs;
                other["id"] = format!("{id}~{address}").into();
                other
            }
        },
    };
    desk.put(kind, taken);
    true
}

/// Whether a text of the local storage is the learner's, and not a sign-in that
/// only works in that page, a copy of a list from the network, or a measurement.
fn is_ours(name: &str) -> bool {
    const NOT_OURS: [&str; 8] = [
        "keating.notorganic.",
        "keating_oauth_pending",
        "keating.models-dev.",
        "keating.analytics.",
        "keating:persistent-storage-",
        "keating:stale-build-recovery",
        "keating:onboarding-sign-in-attempted",
        "keating_boot_shown",
    ];
    (name.starts_with("keating") || name == "theme" || name.starts_with("[\""))
        && !NOT_OURS.iter().any(|start| name.starts_with(start))
}

/// Reads the storage of every address that changed since its last import, the oldest first.
fn read_new(profile: &Path, states: &HashMap<String, String>) -> Vec<Found> {
    let report = |address: &str, cause: &dyn std::fmt::Display| eprintln!("keating: {address} was not read: {cause}");
    let is_app = |origin: &str| origin.starts_with("http://127.0.0.1:") || origin.starts_with("http://localhost:");
    let mut texts = local_storage::read(profile, is_app)
        .inspect_err(|cause| report("the local storage", cause))
        .unwrap_or_default()
        .into_iter()
        .map(|(origin, page)| (origin["http://".len()..].replace(':', "_"), page))
        .collect::<BTreeMap<String, Page>>();
    let stored = indexed_db::origins(profile).into_iter().filter_map(|origin| {
        let address =
            origin.strip_prefix("http_").filter(|address| is_app(&format!("http://{}", address.replace('_', ":"))))?;
        Some((address.to_owned(), origin))
    });
    let stored: BTreeMap<String, String> = stored.collect();
    let addresses: BTreeSet<String> = texts.keys().chain(stored.keys()).cloned().collect();
    let mut found = Vec::new();
    for address in addresses {
        let page = texts.remove(&address).unwrap_or_default();
        let files =
            stored.get(&address).map(|origin| files(&profile.join(format!("IndexedDB/{origin}.indexeddb.leveldb"))));
        let (files, saved_at) = files.unwrap_or_default();
        let state = text::hash(&format!("{files} {} {:?}", page.changed_at, page.texts));
        if states.get(&address) == Some(&state) {
            continue;
        }
        let databases =
            stored.get(&address).map(|origin| indexed_db::read(profile, origin, |database, _| database == DATABASE));
        let databases = match databases.transpose() {
            Ok(databases) => databases.unwrap_or_default(),
            Err(cause) => {
                // Not remembered as seen, so the next start tries again.
                report(&address, &cause);
                continue;
            }
        };
        let changed_at = page.changed_at.max(saved_at);
        found.push(Found { address, state, changed_at, databases, texts: page.texts });
    }
    found.sort_by_key(|page| page.changed_at);
    found
}

/// The files of a folder as a text that changes with them, and when that was last.
fn files(folder: &Path) -> (String, i64) {
    let files = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|file| {
        let details = file.metadata().ok()?;
        let changed = details.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
        let name = file.file_name().into_string().ok()?;
        // Its own log changes with every start, and the lock says nothing.
        (!name.starts_with("LO")).then(|| (format!("{name} {} {changed}", details.len()), changed))
    });
    let mut files: Vec<_> = files.collect();
    files.sort();
    let last = files.iter().map(|(_, changed)| *changed).max().unwrap_or(0);
    (files.into_iter().map(|(file, _)| file).collect::<Vec<_>>().join("\n"), last)
}
