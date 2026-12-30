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

use keating_contracts::{activity::Attachment, text};
use keating_core::failure::{Failure, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    activities::{self, ACTIVITIES, Activities, is_of_activity},
    checkpoint::Checkpoint,
    chromium::{
        Unreadable, cookies,
        indexed_db::{self, Contents},
        local_storage,
        v8::Js,
    },
    files::Files,
    join_all,
    keys::Keys,
    learning::{Desk, KINDS, LEARNER_STATE, Learning, PAPERS, is_removed, name_of, sum},
    lost::Worked,
    sessions::Sessions,
    settings::{Entry, Settings},
    tasks::{self, Tasks},
    teaching::{self, Teaching},
    writer::{Change, Writer, takes},
};

const IMPORTS: &str = "imports";
/// Goes up when this can read or place more than before. Then every page is read again.
const VERSION: u32 = 7;
const WORK: &str = "keating-db";
/// What the learner did with papers: the database and its store.
const READING: (&str, &str) = ("keating-papers", "progress");
const CHATS: &str = "keating-flue-runtime-v1";
/// Where the page puts lessons that its local storage has no room for.
const LESSONS: &str = "keating-lesson-shelf-v1";
/// How the tutor tried to teach better.
const TEACHING: &str = "keating-teaching-evolution";
const HOMEWORK: &str = "keating-submissions";
/// The cookies by which the local server knows the learner's courses.
const COOKIES: [&str; 2] = ["keating_course_account", "keating_course_session"];

/// What was taken over.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Imported {
    /// Everything that the learner did, their homework and its files included.
    pub records: usize,
    pub settings: usize,
    /// Conversations that Electron had not saved to their end.
    pub conversations: usize,
    /// Entries and databases that nobody could read. They are still where they were.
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
struct Page {
    /// `127.0.0.1_43117`, the way both kinds of storage can name it.
    address: String,
    /// The name of its databases, when it has any.
    origin: Option<String>,
    state: String,
    changed_at: i64,
    texts: BTreeMap<String, String>,
}

pub(crate) struct Importer {
    /// The profile of the Electron app. It is the data folder itself.
    pub profile: PathBuf,
    pub writer: Writer,
    pub sessions: Sessions,
    pub learning: Learning,
    pub activities: Activities,
    pub teaching: Teaching,
    pub settings: Settings,
    pub tasks: Tasks,
    pub files: Files,
}

impl Importer {
    pub async fn run(&self, keys: &Keys) -> Result<Imported> {
        if !self.profile.join("IndexedDB").exists() && !self.profile.join("Local Storage").exists() {
            return Ok(Imported::default());
        }
        self.take_cookies(keys).await;
        let seen: Vec<Seen> = self.writer.read_all(IMPORTS).await?;
        let mut seen: HashMap<String, Seen> = seen.into_iter().map(|seen| (seen.id.clone(), seen)).collect();
        let mut imported = Imported::default();
        for page in self.read(pages).await? {
            let mut seen = seen.remove(&page.address).unwrap_or_default();
            if seen.state != page.state {
                self.take(page, &mut seen, &mut imported).await?;
            }
        }
        if imported.records > 0 {
            self.learning.rest().await;
        }
        Ok(imported)
    }

    /// Reads files where that keeps nobody waiting.
    async fn read<T: Send + 'static>(&self, read: impl FnOnce(&Path) -> T + Send + 'static) -> Result<T> {
        let profile = self.profile.clone();
        tokio::task::spawn_blocking(move || read(&profile)).await.map_err(Failure::hidden)
    }

    async fn take(&self, mut page: Page, seen: &mut Seen, imported: &mut Imported) -> Result<()> {
        let is_wanted = |database: &str, kind: &str| {
            [WORK, CHATS, LESSONS, HOMEWORK, TEACHING].contains(&database) || (database, kind) == READING
        };
        let databases = match page.origin.clone() {
            Some(origin) => self.read(move |profile| indexed_db::read(profile, &origin, is_wanted)).await?,
            None => Ok(Default::default()),
        };
        // A file that cannot be opened now may open the next time. One that is damaged stays so.
        let mut is_done = !matches!(databases, Err(Unreadable::File(_)));
        let mut databases = databases.unwrap_or_else(|cause| {
            keating_core::note!("the databases of {} were not read: {cause}", page.address);
            imported.unreadable += 1;
            Default::default()
        });
        imported.unreadable += databases.values().map(|contents| contents.unreadable).sum::<usize>();
        for entry in
            databases.remove(&(LESSONS.into(), "entries".into())).into_iter().flat_map(|lessons| lessons.entries)
        {
            if let (Some(name), Js::Text(text)) = (entry.key.text(), &entry.value) {
                // A lesson that was moved while it was being answered is newer in the local storage.
                page.texts.entry(name.to_owned()).or_insert_with(|| text.clone());
            }
        }
        self.take_texts(&page, seen, imported).await?;
        let mut worked = Worked::default();
        page.texts.iter().for_each(|(name, text)| worked.note(name, text));
        let mut work = Vec::new();
        for ((database, kind), contents) in databases {
            let kind = if database == READING.0 { PAPERS.to_owned() } else { kind };
            if database == CHATS {
                self.take_chats(contents, seen, imported).await;
            } else if database == HOMEWORK {
                is_done &= self.take_homework(&kind, contents, page.changed_at, seen, imported).await?;
            } else if database == TEACHING {
                let records = contents.entries.into_iter().filter_map(|entry| {
                    let key = entry.key.text().filter(|key| teaching::is_name(key))?.to_owned();
                    entry.value.into_json().filter(|value| takes(&key, value)).map(|value| (key, value))
                });
                imported.records += self.teaching.take(records.collect()).await?;
            } else if KINDS.contains(&kind.as_str()) {
                let records = contents.entries.into_iter().filter_map(|entry| entry.value.into_json());
                let is_usable = |record: &Value| name_of(&kind, record).is_some_and(|name| takes(&name, record));
                let (records, others): (Vec<_>, Vec<_>) = records.partition(is_usable);
                imported.unreadable += others.len();
                work.push((kind, records));
            }
        }
        imported.records += self.take_records(work, seen).await?;
        // Behind the conversations, because these say where the work belongs.
        self.activities.settle(worked, &self.sessions).await?;
        if is_done {
            // Only now: when this ends in the middle, the next start begins this page again.
            (seen.id, seen.state, seen.imported_at) = (page.address, page.state, crate::now_millis());
            self.writer.write(vec![Change::put(IMPORTS, seen.id.as_str(), &seen)?]).await?;
        }
        Ok(())
    }

    /// Brings back what was said after Electron could not save a conversation any more.
    async fn take_chats(&self, chats: Contents, seen: &mut Seen, imported: &mut Imported) {
        for entry in chats.entries {
            let Some(id) = entry.key.text().filter(|_| entry.value.get("deleted").is_none()) else { continue };
            let saved_at = entry.value.get("savedAt").and_then(Js::number).unwrap_or_default().to_string();
            if seen.entries.insert(format!("{CHATS}/{id}"), saved_at.clone()) == Some(saved_at) {
                continue;
            }
            let recovered = match Checkpoint::read(id, &entry.value) {
                Some(checkpoint) => self.sessions.recover(checkpoint).await,
                None => Err(Failure::hidden("it is not a conversation")),
            };
            match recovered {
                Ok(is_new) => imported.conversations += usize::from(is_new),
                Err(cause) => {
                    keating_core::note!("a conversation of the Electron app was not completed: {cause}");
                    imported.unreadable += 1;
                }
            }
        }
    }

    /// Brings over what the learner wrote and handed in, with its files. Tells
    /// whether all of it is here, or it has to be tried again.
    async fn take_homework(
        &self,
        kind: &str,
        homework: Contents,
        changed_at: i64,
        seen: &mut Seen,
        imported: &mut Imported,
    ) -> Result<bool> {
        let store = format!("{HOMEWORK}/{kind}");
        let (mut is_done, mut written) = (true, Vec::new());
        for entry in homework.entries {
            let Some((id, value)) =
                entry.key.text().zip(entry.value.into_json()).filter(|(id, value)| takes(id, value))
            else {
                imported.unreadable += 1;
                continue;
            };
            let (name, sum) = (format!("{store}/{id}"), sum(&value));
            let last = seen.entries.get(&name);
            if last == Some(&sum) {
                continue;
            }
            if kind == "files" {
                let size = |file: &indexed_db::File| fs::metadata(file.path()).map(|details| details.len()).ok();
                let file = Attachment::read(&value["metadata"]).filter(|attachment| attachment.id == id);
                let file = file.zip(entry.files.first());
                if let Some((attachment, file)) = file.filter(|(known, file)| size(file) == Some(known.size_bytes)) {
                    match self.files.take(&attachment, file.path(), changed_at).await {
                        Ok(is_new) => imported.records += usize::from(is_new),
                        Err(cause) => {
                            keating_core::note!("a file of the learner was not copied, and is tried again: {cause}");
                            is_done = false;
                            continue;
                        }
                    }
                } else {
                    imported.unreadable += 1;
                }
            } else {
                let entry = tasks::Entry { id: id.to_owned(), value, changed_at };
                written.extend(self.tasks.take(&store, &entry, last.map(String::as_str)).await?);
            }
            seen.entries.insert(name, sum);
        }
        imported.records += written.len();
        join_all(written).await.into_iter().collect::<Result<Vec<_>>>()?;
        Ok(is_done)
    }

    async fn take_records(&self, work: Vec<(String, Vec<Value>)>, seen: &mut Seen) -> Result<usize> {
        if work.iter().all(|(_, records)| records.is_empty()) {
            return Ok(0);
        }
        self.learning
            .change(&KINDS, |desk| {
                let mut count = 0;
                for (kind, records) in work {
                    for record in records {
                        count += usize::from(take_record(desk, &kind, record, seen));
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
    async fn take_texts(&self, page: &Page, seen: &mut Seen, imported: &mut Imported) -> Result<()> {
        let mut settings = Vec::new();
        let mut written = Vec::new();
        for (name, text) in page.texts.iter().filter(|(name, _)| is_ours(name)) {
            let Some(entry) = activities::taken(name, text, page.changed_at) else {
                imported.unreadable += 1;
                continue;
            };
            let text = entry.text.as_deref().unwrap_or_default();
            let sum = text::hash(text);
            let last = seen.entries.insert(format!("local-storage/{name}"), sum.clone());
            if last.as_ref() == Some(&sum) {
                continue;
            }
            if !is_of_activity(name) {
                settings.push(entry);
                continue;
            }
            let better = |known: Option<Entry>| {
                let is_better = known.is_none_or(|known| match known.text {
                    // It was removed here, and comes back only when the page was used after that.
                    None => known.changed_at < entry.changed_at,
                    // It is as this page left it the last time, or there is less in it.
                    Some(known) => last == Some(text::hash(&known)) || known.len() < text.len(),
                });
                is_better.then(|| Change::put(ACTIVITIES, name.as_str(), &entry)).into_iter().collect()
            };
            written.extend(self.writer.change(ACTIVITIES, name, better).await?);
        }
        imported.settings += written.len();
        join_all(written).await.into_iter().collect::<Result<Vec<_>>>()?;
        imported.settings += self.settings.take(settings).await?;
        Ok(())
    }

    /// The local server knows the learner by a cookie. Like every key it is kept encrypted here.
    async fn take_cookies(&self, keys: &Keys) {
        let Ok(Ok(cookies)) = self.read(|profile| cookies::read(profile, "127.0.0.1")).await else { return };
        for name in COOKIES {
            let id = cookie_id(name);
            if let (Some(value), Ok(None)) = (cookies.get(name), keys.get(&id).await)
                && let Err(cause) = keys.set(&id, value).await
            {
                keating_core::note!("a cookie was not taken over: {cause}");
            }
        }
    }
}

/// The name of a cookie of the local server among the learner's keys.
pub fn cookie_id(name: &str) -> String {
    format!("cookie:{name}")
}

/// Takes over one record. True when that changed something.
fn take_record(desk: &mut Desk, kind: &str, theirs: Value, seen: &mut Seen) -> bool {
    let Some(id) = name_of(kind, &theirs) else { return false };
    let (key, sum_now) = (format!("{kind}/{id}"), sum(&theirs));
    let last = seen.entries.insert(key, sum_now.clone());
    if last.as_ref() == Some(&sum_now) {
        return false;
    }
    let time = |record: &Value| record["updatedAt"].as_f64().or(record["createdAt"].as_f64()).unwrap_or_default();
    match desk.saved(kind, &id) {
        // Removed here. It comes back only when Electron changed it after that.
        Some(mark) if is_removed(mark) && time(&theirs) <= mark["removedAt"].as_f64().unwrap_or(f64::INFINITY) => false,
        // Nobody changed it here since the last import.
        Some(ours) if kind != LEARNER_STATE && Some(sum(ours)) == last => desk.put(kind, theirs),
        _ => desk.join(kind, theirs),
    }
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

/// Every address that has something in this profile. The one that was used last is the last.
fn pages(profile: &Path) -> Vec<Page> {
    let is_app = |origin: &str| origin.starts_with("http://127.0.0.1:") || origin.starts_with("http://localhost:");
    let mut texts: BTreeMap<String, local_storage::Page> = local_storage::read(profile, is_app)
        .inspect_err(|cause| keating_core::note!("the settings of the Electron app were not read: {cause}"))
        .unwrap_or_default()
        .into_iter()
        .map(|(origin, page)| (origin["http://".len()..].replace(':', "_"), page))
        .collect();
    let origins = indexed_db::origins(profile).into_iter().filter_map(|origin| {
        let address = origin.strip_prefix("http_")?.to_owned();
        is_app(&format!("http://{}", address.replace('_', ":"))).then_some((address, origin))
    });
    let mut origins: BTreeMap<String, String> = origins.collect();
    let addresses: BTreeSet<String> = texts.keys().chain(origins.keys()).cloned().collect();
    let mut pages: Vec<Page> = addresses
        .into_iter()
        .map(|address| {
            let (origin, page) = (origins.remove(&address), texts.remove(&address).unwrap_or_default());
            let folder = origin.as_ref().map(|origin| profile.join(format!("IndexedDB/{origin}.indexeddb.leveldb")));
            let (files, saved_at) = folder.map(|folder| files(&folder)).unwrap_or_default();
            let state = text::hash(&format!("{VERSION} {files} {} {:?}", page.changed_at, page.texts));
            // The page wrote down its own time. That of a file is another one once somebody copied it.
            let changed_at = if page.changed_at > 0 { page.changed_at } else { saved_at };
            Page { address, origin, state, changed_at, texts: page.texts }
        })
        .collect();
    pages.sort_by_key(|page| page.changed_at);
    pages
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

#[cfg(all(test, feature = "fake"))]
mod tests {
    use std::sync::Arc;

    use keating_contracts::{
        activity::{Deed, Work, work},
        document::Document,
        openui::State,
        session::Session,
    };
    use serde_json::json;

    use super::*;
    use crate::{fake::Memory, local, shown::lessons};

    const EXAM: &str = "keating:exam:lesson:quiz";
    const AT: &str = "2026-12-01T00:00:00.000Z";

    #[tokio::test]
    async fn the_state_of_an_activity_is_never_set_back() {
        let folder = tempfile::tempdir().unwrap();
        let store = crate::fake::open(folder.path());
        store.ready().await.unwrap();
        let (importer, now) = (store.0.importer(), crate::now_millis());
        let mut seen = [Seen::default(), Seen::default()];
        // What is here after a page had this text at this time.
        let mut after = async |page: usize, text: &str, changed_at| {
            let texts = [(EXAM.to_owned(), text.to_owned())].into();
            let read = Page { address: String::new(), origin: None, state: String::new(), changed_at, texts };
            importer.take_texts(&read, &mut seen[page], &mut Imported::default()).await.unwrap();
            store.activities().texts([EXAM.to_owned()]).await.unwrap().remove(EXAM)
        };
        assert_eq!(after(0, "two answers", 1).await.as_deref(), Some("two answers"));
        assert_eq!(after(1, "none", 2).await.as_deref(), Some("two answers"), "another page began anew");
        assert_eq!(after(0, "an answer", 3).await.as_deref(), Some("an answer"), "the learner took one back there");
        store.activities().set(EXAM, "one here").await.unwrap();
        assert_eq!(after(0, "less", 4).await.as_deref(), Some("one here"));
        store.activities().remove(EXAM).await.unwrap();
        assert_eq!(after(0, "an older one", 5).await, None);
        assert_eq!(after(0, "a new one", now + 60_000).await.as_deref(), Some("a new one"));
        store.close().await.unwrap();
    }

    /// Until December 2026 the page kept what was done in a new lesson under a name that nobody can work out again.
    #[tokio::test]
    async fn work_of_a_lost_name_reaches_its_lesson_also_after_a_cut() {
        let folder = tempfile::tempdir().unwrap();
        let store = Arc::<Memory>::default().store(folder.path());
        store.ready().await.unwrap();
        let lesson = "```openui id=tides lifecycle=resumable\nroot = LearningSurface([a], \"Tides\")\na = \
                      SharedNotes(\"n\", \"Notes\")\n```";
        let answer = json!({ "role": "assistant", "content": [{ "type": "text", "text": lesson }], "timestamp": 1 });
        let chat = json!({ "id": "chat", "title": "", "messages": [answer], "createdAt": AT, "lastModified": AT });
        let chat: Session = serde_json::from_value(chat).unwrap();
        let lesson = lessons("chat", chat.messages(), local).remove(0);
        store.sessions().save(chat).await.unwrap();
        let State::Ready(document) = &lesson.state else { panic!() };
        let mut document = document.json().clone();
        document["id"] = "openui-1a2b-tides".into();
        let deed = Deed::UpdateNotes { value: "The moon".into() };
        let work = Work::new(Document::read(document).unwrap().into());
        let work = work.after("n", &deed, AT, Some(("chat", "Saved the notes."))).unwrap();
        let texts = BTreeMap::from([(work::key(&work.document.id), work.json().to_string())]);
        let page =
            || Page { address: "a".into(), origin: None, state: "1".into(), changed_at: 1, texts: texts.clone() };

        let (importer, imported) = (store.0.importer(), &mut Imported::default());
        importer.take_texts(&page(), &mut Seen::default(), imported).await.unwrap();
        // Here the computer stopped, and the next start begins this page again.
        let deeds = async || store.activities().open(&lesson).await.unwrap().unwrap().receipts().len();
        assert_eq!(deeds().await, 0);
        importer.take(page(), &mut Seen::default(), imported).await.unwrap();
        assert_eq!(deeds().await, 1);
        store.close().await.unwrap();
    }
}
