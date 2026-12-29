//! The learner's conversations: the list of them, and saving, renaming and
//! removing them in the order in which it was asked for. A save that comes late
//! neither brings back an older version nor a conversation that was removed.

use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use keating_contracts::{
    session::{Session, SessionSummary},
    session_list::{Query, newest_first},
};
use keating_core::failure::{Result, told};
use serde_json::json;
use tokio::sync::{Mutex, mpsc, watch};

use crate::{
    new_id, now, now_millis,
    writer::{Change, Reply, Saving, Writer},
};

pub const SESSIONS: &str = "sessions";
pub const SUMMARIES: &str = "sessions-metadata";
/// Which conversations the learner removed, so that no import brings them back.
pub const REMOVED: &str = "sessions-removed";

/// The conversations with the newest first, without the texts that are only searched.
pub type List = Arc<Vec<SessionSummary>>;

enum Job {
    /// The entries as the store has them.
    Load(Vec<SessionSummary>),
    Save(Box<Session>, Reply),
    Rename {
        id: String,
        title: String,
        by_model: bool,
        reply: Reply,
    },
    Remove {
        id: String,
        reply: Reply,
    },
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Sessions {
    jobs: mpsc::UnboundedSender<Job>,
    list: watch::Receiver<List>,
    writer: Writer,
    /// What a search looks through, as it was when each conversation was last changed. Filled by the first search.
    texts: Arc<Mutex<HashMap<String, Text>>>,
}

struct Text {
    last_modified: String,
    text: String,
}

impl Sessions {
    pub(crate) fn new(writer: Writer, mut entries: Vec<SessionSummary>) -> Self {
        newest_first(&mut entries);
        let (list, shown) = watch::channel(Arc::new(entries.clone()));
        let (jobs, waiting) = mpsc::unbounded_channel();
        let clerk = Clerk {
            writer: writer.clone(),
            entries,
            list,
            changed: HashSet::new(),
            removed: HashSet::new(),
            titles: HashMap::new(),
        };
        tokio::spawn(clerk.work(waiting));
        Self { jobs, list: shown, writer, texts: Arc::default() }
    }

    fn hand_in(&self, job: impl FnOnce(Reply) -> Job) -> Saving {
        let (reply, saving) = Saving::new();
        let _ = self.jobs.send(job(reply));
        saving
    }

    /// The list, and every change of it.
    pub fn list(&self) -> watch::Receiver<List> {
        self.list.clone()
    }

    pub async fn get(&self, id: &str) -> Result<Option<Session>> {
        self.writer.read(SESSIONS, id).await
    }

    /// Saves a conversation as it is now. The order of saves is that of these
    /// calls. A title that was given in the meantime stays.
    pub fn save(&self, session: Session) -> Saving {
        self.hand_in(|reply| Job::Save(Box::new(session), reply))
    }

    pub fn rename(&self, id: &str, title: &str, by_model: bool) -> Saving {
        let (id, title) = (id.to_owned(), title.to_owned());
        self.hand_in(|reply| Job::Rename { id, title, by_model, reply })
    }

    pub fn remove(&self, id: &str) -> Saving {
        let id = id.to_owned();
        self.hand_in(|reply| Job::Remove { id, reply })
    }

    /// Makes a new conversation out of one, up to an answer or with all of it.
    /// The answer is known by its time.
    pub async fn fork(&self, id: &str, answer: Option<i64>) -> Result<Session> {
        let source = self.get(id).await?.ok_or_else(|| told(GONE))?;
        let is_branch = |entry: &&SessionSummary| entry.parent() == Some(id) && !entry.is_alternative();
        let sibling = self.list.borrow().iter().filter(is_branch).count() + 1;
        let fork = source.fork(answer, sibling, &new_id(), &now()).map_err(told)?;
        self.save(fork.clone()).await?;
        Ok(fork)
    }

    /// The conversations in which every word occurs, newest first.
    pub async fn search(&self, query: &str) -> Result<Vec<SessionSummary>> {
        let query = Query::new(query);
        let texts = &mut *self.texts.lock().await;
        let list = self.list.borrow().clone();
        if texts.is_empty() && !query.is_empty() {
            let entries: Vec<SessionSummary> = self.writer.read_all(SUMMARIES).await?;
            texts.extend(entries.into_iter().filter_map(Text::of));
        }
        let mut found = Vec::new();
        for entry in list.iter() {
            let is_known = |text: &Text| text.last_modified == entry.last_modified();
            if !query.is_empty() && !texts.get(entry.id()).is_some_and(is_known) {
                // It was changed since, or it is so old that its entry does not have the text.
                let session = self.get(entry.id()).await?.map(|session| session.summary());
                texts.extend(session.and_then(Text::of));
            }
            if query.finds(entry, texts.get(entry.id()).map(|text| text.text.as_str())) {
                found.push(entry.clone());
            }
        }
        Ok(found)
    }

    /// Gives back the memory that searching took. The next search fills it again.
    pub async fn end_search(&self) {
        self.texts.lock().await.clear();
    }

    pub(crate) fn load(&self, entries: Vec<SessionSummary>) {
        let _ = self.jobs.send(Job::Load(entries));
    }
}

impl Text {
    fn of(entry: SessionSummary) -> Option<(String, Self)> {
        let text = entry.search_text()?.to_owned();
        Some((entry.id().to_owned(), Self { last_modified: entry.last_modified().to_owned(), text }))
    }
}

const GONE: &str = "This conversation does not exist any more.";

/// Does one job after the other.
struct Clerk {
    writer: Writer,
    entries: Vec<SessionSummary>,
    list: watch::Sender<List>,
    /// Saved in this run: what the store says about them can be older.
    changed: HashSet<String>,
    removed: HashSet<String>,
    /// Titles that were given in this run. Whoever holds a conversation open does not know them.
    titles: HashMap<String, (String, bool)>,
}

impl Clerk {
    async fn work(mut self, mut jobs: mpsc::UnboundedReceiver<Job>) {
        while let Some(job) = jobs.recv().await {
            let (result, reply) = match job {
                Job::Load(entries) => {
                    self.load(entries);
                    continue;
                }
                Job::Save(session, reply) => (self.save(*session), reply),
                Job::Rename { id, title, by_model, reply } => (self.rename(id, title, by_model).await, reply),
                Job::Remove { id, reply } => (self.remove(&id), reply),
            };
            let changes = match result {
                Ok(changes) => changes,
                Err(failure) => {
                    let _ = reply.send(Err(failure));
                    continue;
                }
            };
            // The next job need not wait for the disk: the writer keeps the order.
            let written = self.writer.write(changes);
            tokio::spawn(async move { reply.send(written.await) });
        }
    }

    fn load(&mut self, entries: Vec<SessionSummary>) {
        let is_newer = |id: &str| self.changed.contains(id) || self.removed.contains(id);
        let mut entries: Vec<_> = entries.into_iter().filter(|entry| !is_newer(entry.id())).collect();
        entries.extend(self.entries.drain(..).filter(|entry| self.changed.contains(entry.id())));
        self.entries = entries.into_iter().map(SessionSummary::without_texts).collect();
        self.show();
    }

    fn save(&mut self, mut session: Session) -> Result<Vec<Change>> {
        let id = session.id().to_owned();
        if self.removed.contains(&id) {
            return Ok(Vec::new());
        }
        if let Some((title, by_model)) = self.titles.get(&id) {
            let last_modified = session.last_modified().to_owned();
            session.rename(title, *by_model, &last_modified);
        }
        let known = self.entries.iter().position(|entry| entry.id() == id);
        let mut summary = session.summary();
        if let Some(known) = known {
            summary = summary.over(&self.entries[known]);
        }
        let changes =
            vec![Change::put(SESSIONS, id.as_str(), &session)?, Change::put(SUMMARIES, id.as_str(), &summary)?];
        if let Some(known) = known {
            self.entries.remove(known);
        }
        self.entries.push(summary.without_texts());
        self.changed.insert(id);
        self.show();
        Ok(changes)
    }

    async fn rename(&mut self, id: String, title: String, by_model: bool) -> Result<Vec<Change>> {
        let session = self.writer.read::<Session>(SESSIONS, &id).await?.filter(|_| !self.removed.contains(&id));
        let mut session = session.ok_or_else(|| told(GONE))?;
        session.rename(&title, by_model, &now());
        self.titles.insert(id, (title, by_model));
        self.save(session)
    }

    fn remove(&mut self, id: &str) -> Result<Vec<Change>> {
        self.entries.retain(|entry| entry.id() != id);
        self.removed.insert(id.to_owned());
        self.show();
        let mark = json!({ "id": id, "removedAt": now_millis() });
        Ok(vec![Change::remove(SESSIONS, id), Change::remove(SUMMARIES, id), Change::put(REMOVED, id, &mark)?])
    }

    fn show(&mut self) {
        newest_first(&mut self.entries);
        self.list.send_replace(Arc::new(self.entries.clone()));
    }
}
