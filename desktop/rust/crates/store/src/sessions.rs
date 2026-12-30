//! The learner's conversations: the list of them, and saving, renaming and
//! removing them in the order in which it was asked for. A save that comes late
//! neither brings back an older version nor a conversation that was removed.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex as Lock, PoisonError},
};

use keating_contracts::{
    message::Message,
    session::{Session, SessionSummary},
    session_list::{Query, newest_first},
    text,
};
use keating_core::failure::{Result, told};
use serde_json::{Value, json};
use tokio::sync::{Mutex, mpsc, oneshot, watch};

use crate::{
    checkpoint::{self, Checkpoint, More},
    learning::Learning,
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
    /// Tells whether there was something to add.
    Add(Copy, oneshot::Sender<Result<bool>>),
}

/// A conversation, or another copy of one, that comes from elsewhere.
enum Copy {
    /// From the page of the Electron app.
    Page(Box<Checkpoint>),
    File(Box<Session>),
}

/// Where another copy of a conversation belongs.
enum Place {
    /// This one has all of it.
    Here(Session),
    /// It goes on where this one ends. These are all the messages.
    After(Session, Vec<Message>),
    /// It went its own way.
    Beside,
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Sessions {
    jobs: mpsc::UnboundedSender<Job>,
    list: watch::Receiver<List>,
    writer: Writer,
    /// What a search looks through, as it was when each conversation was last changed. Filled by the first search.
    texts: Arc<Mutex<HashMap<String, Text>>>,
    opened: Opened,
}

/// Which conversations were read in this run. Somebody may hold them open, and saves them as a whole.
type Opened = Arc<Lock<HashSet<String>>>;

struct Text {
    last_modified: String,
    text: String,
}

impl Sessions {
    pub(crate) fn new(writer: Writer, learning: Learning, mut entries: Vec<SessionSummary>) -> Self {
        newest_first(&mut entries);
        let (list, shown) = watch::channel(Arc::new(entries.clone()));
        let (jobs, waiting) = mpsc::unbounded_channel();
        let opened = Opened::default();
        let clerk = Clerk {
            writer: writer.clone(),
            learning,
            opened: opened.clone(),
            entries,
            list,
            changed: HashSet::new(),
            removed: HashSet::new(),
            titles: HashMap::new(),
        };
        tokio::spawn(clerk.work(waiting));
        Self { jobs, list: shown, writer, texts: Arc::default(), opened }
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
        self.opened.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_owned());
        self.read(id).await
    }

    /// Reads a conversation for somebody who will not hold it open.
    pub async fn read(&self, id: &str) -> Result<Option<Session>> {
        self.writer.read(SESSIONS, id).await
    }

    /// The entries of all conversations with everything that was written in them, which the list leaves out.
    pub(crate) async fn summaries(&self) -> Result<Vec<SessionSummary>> {
        self.writer.read_all(SUMMARIES).await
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
        let source = self.read(id).await?.ok_or_else(|| told(GONE))?;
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
            let entries = self.summaries().await?;
            texts.extend(entries.into_iter().filter_map(Text::of));
        }
        let mut found = Vec::new();
        for entry in list.iter() {
            let is_known = |text: &Text| text.last_modified == entry.last_modified();
            if !query.is_empty() && !texts.get(entry.id()).is_some_and(is_known) {
                // It was changed since, or it is so old that its entry does not have the text.
                let session = self.read(entry.id()).await?.map(|session| session.summary());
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

    /// Adds what only the page of the Electron app has of a conversation. True when there was something.
    pub(crate) async fn recover(&self, checkpoint: Checkpoint) -> Result<bool> {
        self.add(Copy::Page(Box::new(checkpoint))).await
    }

    /// Adds a conversation from a file, or what it has more than the saved one. True when there was something.
    pub(crate) async fn take(&self, session: Session) -> Result<bool> {
        self.add(Copy::File(Box::new(session))).await
    }

    async fn add(&self, copy: Copy) -> Result<bool> {
        let (reply, answer) = oneshot::channel();
        let _ = self.jobs.send(Job::Add(copy, reply));
        answer.await.unwrap_or(Ok(false))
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
    learning: Learning,
    opened: Opened,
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
                Job::Remove { id, reply } => {
                    // The learning store queues the whole deletion. Wait for the same writer as a save does.
                    (self.remove(&id).await.map(|()| Vec::new()), reply)
                }
                Job::Add(copy, reply) => {
                    let changes = match copy {
                        Copy::Page(checkpoint) => self.recover(*checkpoint).await,
                        Copy::File(session) => self.take(*session).await,
                    };
                    let saving = changes.map(|changes| changes.map(|changes| self.writer.write(changes)));
                    tokio::spawn(async move {
                        let result = match saving {
                            Ok(Some(saving)) => saving.await.map(|()| true),
                            other => other.map(|_| false),
                        };
                        reply.send(result)
                    });
                    continue;
                }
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

    async fn remove(&mut self, id: &str) -> Result<()> {
        // A hidden second reply contains a copy of the chat. Branches that the learner can open are their own.
        let mut gone = HashSet::from([id.to_owned()]);
        for entry in &self.entries {
            if entry.parent() == Some(id) && entry.is_alternative() && entry.is_hidden() {
                gone.insert(entry.id().to_owned());
            }
        }
        let mut changes = Vec::new();
        for id in &gone {
            let mark = json!({ "id": id, "removedAt": now_millis() });
            changes.push(Change::remove(SESSIONS, id));
            changes.push(Change::remove(SUMMARIES, id));
            changes.push(Change::put(REMOVED, id, &mark)?);
        }
        self.learning.at_once().remove_lessons(&gone, changes).await?;
        self.entries.retain(|entry| !gone.contains(entry.id()));
        self.removed.extend(gone);
        self.show();
        Ok(())
    }

    /// Finds out where another copy of a saved conversation belongs. The copies beside that one count too.
    async fn place(&self, id: &str, copy: &[Message]) -> Result<Place> {
        let beside = format!("{id}~");
        let others = self.entries.iter().map(SessionSummary::id).filter(|other| other.starts_with(&beside));
        for id in [id].into_iter().chain(others) {
            let Some(saved) = self.writer.read::<Session>(SESSIONS, id).await? else { continue };
            match checkpoint::more(copy, saved.messages()) {
                More::Nothing => return Ok(Place::Here(saved)),
                More::After(messages) if !self.is_open(id) => return Ok(Place::After(saved, messages)),
                More::After(_) | More::Apart => {}
            }
        }
        Ok(Place::Beside)
    }

    /// Whether somebody may hold it open. They would save it without what is added here.
    fn is_open(&self, id: &str) -> bool {
        self.opened.lock().unwrap_or_else(PoisonError::into_inner).contains(id)
    }

    /// Completes a conversation that the Electron app could not save to its end.
    async fn recover(&mut self, checkpoint: Checkpoint) -> Result<Option<Vec<Change>>> {
        let id = checkpoint.id.as_str();
        let copy_id = format!("{id}~{}", checkpoint.saved_at);
        for id in [id, &copy_id] {
            if self.writer.read::<Value>(REMOVED, id).await?.is_some() {
                return Ok(None);
            }
        }
        let next = match self.writer.read::<Session>(SESSIONS, id).await? {
            // Everything that could be saved was saved, so what is missing was removed.
            None if !checkpoint::was_refused(&checkpoint.start()) => return Ok(None),
            None => return self.save(checkpoint.whole()).map(Some),
            Some(saved) => match self.place(id, &checkpoint.messages).await? {
                Place::Here(_) => return Ok(None),
                Place::After(mut longer, messages) => {
                    checkpoint.update(&mut longer, messages);
                    longer
                }
                Place::Beside => {
                    let mut copy = saved.fork(None, 1, &copy_id, saved.last_modified()).map_err(told)?;
                    checkpoint.update(&mut copy, checkpoint.messages.clone());
                    let last_modified = copy.last_modified().to_owned();
                    copy.rename(&format!("{} (recovered)", saved.title()), false, &last_modified);
                    copy
                }
            },
        };
        checkpoint::was_refused(&next).then(|| self.save(next)).transpose()
    }

    /// Adds a conversation from a file. The learner asks for it, so it comes back when they had removed it.
    async fn take(&mut self, theirs: Session) -> Result<Option<Vec<Change>>> {
        let id = theirs.id().to_owned();
        let next = match self.writer.read::<Session>(SESSIONS, &id).await? {
            None => theirs,
            Some(ours) => {
                let is_later = |saved: &Session| saved.id() == id && theirs.last_modified() > ours.last_modified();
                match self.place(&id, theirs.messages()).await? {
                    // It got another title there, for example.
                    Place::Here(saved) if is_later(&saved) && !self.is_open(&id) => {
                        let messages = saved.messages().to_vec();
                        theirs.joined(&saved, messages)
                    }
                    Place::Here(_) => return Ok(None),
                    Place::After(saved, messages) if is_later(&saved) => theirs.joined(&saved, messages),
                    Place::After(saved, messages) => saved.joined(&theirs, messages),
                    Place::Beside => {
                        let copy_id = format!("{id}~{}", text::hash(&json!(theirs.messages()).to_string()));
                        let mut copy = theirs.fork(None, 1, &copy_id, theirs.last_modified()).map_err(told)?;
                        copy.rename(&format!("{} (imported)", theirs.title()), false, theirs.last_modified());
                        copy
                    }
                }
            }
        };
        self.removed.remove(next.id());
        let mark = Change::remove(REMOVED, next.id());
        Ok(Some(self.save(next)?.into_iter().chain([mark]).collect()))
    }

    fn show(&mut self) {
        newest_first(&mut self.entries);
        self.list.send_replace(Arc::new(self.entries.clone()));
    }
}
