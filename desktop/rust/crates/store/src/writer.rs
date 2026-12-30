//! Everything that is saved goes through here, in the order in which it was
//! handed in. What cannot be saved now is kept and tried again, and the learner
//! is told about it for as long as it lasts.

use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, VecDeque},
    mem,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard, PoisonError, Weak},
    task::{Context, Poll},
    time::Duration,
};

use keating_core::{
    credentials::PROVIDER_KEYS_STORE,
    failure::{Failure, Result, told},
    json::{units, whole_letters},
};
use serde::{Serialize, de::DeserializeOwned, ser::SerializeStruct};
use serde_json::{Value, json, value::RawValue};
use tokio::{
    sync::{Notify, oneshot, watch},
    time::timeout,
};

use crate::keeper::{Keeper, Service};

/// The store takes blocks of up to 15 MiB, with the names around the value. The Electron app has the same limit.
pub(crate) const MAX_VALUE: usize = 14 * 1024 * 1024;
/// So much is written in one step, unless a single batch is larger.
const MAX_STEP: usize = 4 * 1024 * 1024;
/// The host ends when a request has more than 32 MiB. A conversation and its entry in the list always fit in this.
const MAX_BATCH: usize = 30 * 1024 * 1024;
/// The Electron app takes no longer names.
const MAX_NAME: usize = 512;
const FIRST_PAUSE: Duration = Duration::from_secs(2);
const LONGEST_PAUSE: Duration = Duration::from_secs(60);
const NOT_SAVED: &str = "Keating could not save your last changes. It keeps them and tries again.";

/// One entry of the learner's store that is written or removed.
#[derive(Debug, Clone)]
pub struct Change {
    store: Cow<'static, str>,
    key: String,
    /// Nothing removes the entry.
    value: Option<Arc<RawValue>>,
}

impl Change {
    pub fn put(
        store: impl Into<Cow<'static, str>>,
        key: impl Into<String>,
        value: &(impl Serialize + ?Sized),
    ) -> Result<Self> {
        let (store, key) = (store.into(), key.into());
        // The store is shared between the learner's devices, credentials are not.
        if store == PROVIDER_KEYS_STORE {
            return Err(told("Provider credentials require secure credential storage."));
        }
        let value = serde_json::value::to_raw_value(value).map_err(Failure::hidden)?;
        if key.len() + value.get().len() > MAX_VALUE {
            return Err(told(
                "This is too large to be saved as one piece: all its text, pictures and files together may have 14 \
                 MB. Start a new conversation for the rest.",
            ));
        }
        Ok(Self { store, key, value: Some(value.into()) })
    }

    pub fn remove(store: impl Into<Cow<'static, str>>, key: impl Into<String>) -> Self {
        Self { store: store.into(), key: key.into(), value: None }
    }

    fn is_for(&self, store: &str, key: &str) -> bool {
        self.store == store && self.key == key
    }

    /// Its length on the way to the host.
    fn size(&self) -> usize {
        64 + self.store.len() + 2 * self.key.len() + self.value.as_ref().map_or(0, |value| value.get().len())
    }
}

/// Whether the store can keep this and find it again. What comes from another app or from a file is asked this first.
pub(crate) fn takes(key: &str, value: &Value) -> bool {
    // The lists of the store end before the names that begin with an emoji.
    let begins = key.chars().next().is_some_and(|first| first < '\u{ffff}');
    let is_name = begins && units(key) <= MAX_NAME && !key.contains(char::is_control);
    is_name && key.len() + value.to_string().len() <= MAX_VALUE
}

impl Serialize for Change {
    fn serialize<S: serde::Serializer>(&self, writer: S) -> Result<S::Ok, S::Error> {
        let mut change = writer.serialize_struct("Change", 4)?;
        change.serialize_field("type", if self.value.is_some() { "put" } else { "del" })?;
        change.serialize_field("store", &self.store)?;
        change.serialize_field("key", &self.key)?;
        if let Some(value) = &self.value {
            change.serialize_field("value", &**value)?;
        }
        change.end()
    }
}

/// A change on its way to the disk, where it goes whether or not anybody waits
/// for this. The result says that it is there, or why it is not. What could not
/// be written is kept and tried again.
pub struct Saving(oneshot::Receiver<Result<()>>);

pub(crate) type Reply = oneshot::Sender<Result<()>>;

impl Saving {
    pub(crate) fn new() -> (Reply, Self) {
        let (reply, answer) = oneshot::channel();
        (reply, Self(answer))
    }

    /// Something that is settled already.
    pub(crate) fn settled(result: Result<()>) -> Self {
        let (reply, saving) = Self::new();
        let _ = reply.send(result);
        saving
    }
}

impl Future for Saving {
    type Output = Result<()>;

    fn poll(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(context).map(|answer| answer.unwrap_or_else(|_| Err(told("Keating is closing."))))
    }
}

/// Changes that are written together or not at all, and those who wait for it.
struct Batch {
    changes: Vec<Change>,
    done: Vec<Reply>,
}

impl Batch {
    /// Whether a later batch writes all of this again, so that this one need not be written.
    fn is_replaced_by(&self, later: &Self) -> bool {
        let is_replaced = |change: &Change| later.changes.iter().any(|next| next.is_for(&change.store, &change.key));
        !self.changes.is_empty() && self.changes.iter().all(is_replaced)
    }
}

#[derive(Default)]
struct Queue {
    /// On its way to the disk.
    writing: Vec<Batch>,
    waiting: VecDeque<Batch>,
    /// How many changes were handed in for each store.
    counts: HashMap<Cow<'static, str>, u64>,
}

impl Queue {
    fn count(&self, store: &str) -> u64 {
        self.counts.get(store).copied().unwrap_or_default()
    }

    /// Takes changes that belong together. More than the host takes at once is written one part after the other.
    fn hand_in(&mut self, changes: Vec<Change>) -> Saving {
        let (reply, saving) = Saving::new();
        let (mut part, mut size) = (Vec::new(), 0);
        for change in changes {
            *self.counts.entry(change.store.clone()).or_default() += 1;
            size += change.size();
            if size > MAX_BATCH {
                size = change.size();
                self.push(Batch { changes: mem::take(&mut part), done: Vec::new() });
            }
            part.push(change);
        }
        self.push(Batch { changes: part, done: vec![reply] });
        saving
    }

    fn push(&mut self, mut batch: Batch) {
        self.waiting.retain_mut(|earlier| {
            let is_replaced = earlier.is_replaced_by(&batch);
            if is_replaced {
                batch.done.append(&mut earlier.done);
            }
            !is_replaced
        });
        self.waiting.push_back(batch);
    }

    /// Takes the next step to write. What could not be written before comes first.
    fn take_step(&mut self) -> Option<String> {
        while let Some(batch) = self.writing.pop() {
            if !self.waiting.iter().any(|later| batch.is_replaced_by(later)) {
                self.waiting.push_front(batch);
            }
        }
        let mut size = 0;
        while let Some(batch) = self.waiting.front() {
            size += batch.changes.iter().map(Change::size).sum::<usize>();
            if !self.writing.is_empty() && size > MAX_STEP {
                break;
            }
            self.writing.extend(self.waiting.pop_front());
        }
        #[derive(Serialize)]
        struct Step<'a> {
            mutations: Vec<&'a Change>,
        }
        let step = Step { mutations: self.writing.iter().flat_map(|batch| &batch.changes).collect() };
        (!self.writing.is_empty()).then(|| serde_json::to_string(&step).expect("changes are JSON"))
    }

    /// Everyone whose changes are in this step learns how it went. When it
    /// failed, so do those behind it: nothing is written before it.
    fn answer(&mut self, result: &Result<()>) {
        let behind = self.waiting.iter_mut().filter(|_| result.is_err());
        for done in self.writing.iter_mut().chain(behind).flat_map(|batch| batch.done.drain(..)) {
            let _ = done.send(result.clone());
        }
    }
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Writer(Arc<Inner>);

struct Inner {
    keeper: Keeper,
    /// The folder with the files of the store.
    folder: PathBuf,
    queue: Mutex<Queue>,
    trouble: watch::Sender<Option<Cow<'static, str>>>,
    signals: Arc<Signals>,
}

#[derive(Default)]
struct Signals {
    /// There is something to write.
    news: Notify,
    /// Someone wants to know now whether it can be written.
    hurry: Notify,
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.signals.news.notify_one();
        self.signals.hurry.notify_one();
    }
}

fn lock(queue: &Mutex<Queue>) -> MutexGuard<'_, Queue> {
    queue.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Writer {
    pub fn new(keeper: Keeper, folder: PathBuf) -> Self {
        let signals = Arc::<Signals>::default();
        let (queue, trouble) = (Mutex::default(), watch::Sender::default());
        let writer = Arc::new(Inner { keeper, folder, queue, trouble, signals: signals.clone() });
        tokio::spawn(write_all(Arc::downgrade(&writer), signals));
        Self(writer)
    }

    /// Hands in changes that belong together. Their order is that of these calls.
    pub fn write(&self, changes: Vec<Change>) -> Saving {
        let saving = lock(&self.0.queue).hand_in(changes);
        self.0.signals.news.notify_one();
        saving
    }

    /// Changes something by what an entry holds now. `change` is asked again
    /// when the learner did something in the same store in the meantime, and
    /// this gives nothing when it finds nothing to change.
    pub(crate) async fn change<T: DeserializeOwned>(
        &self,
        store: &str,
        key: &str,
        change: impl Fn(Option<T>) -> Result<Vec<Change>>,
    ) -> Result<Option<Saving>> {
        loop {
            let before = lock(&self.0.queue).count(store);
            let changes = change(self.read(store, key).await?)?;
            if changes.is_empty() {
                return Ok(None);
            }
            let mut queue = lock(&self.0.queue);
            if queue.count(store) == before {
                let saving = queue.hand_in(changes);
                self.0.signals.news.notify_one();
                return Ok(Some(saving));
            }
        }
    }

    /// Waits until everything that was handed in is on the disk. It does not
    /// wait for better times: when something cannot be saved, it says so.
    pub async fn flush(&self) -> Result<()> {
        let written = self.write(Vec::new());
        self.0.signals.hurry.notify_one();
        written.await
    }

    /// Reads an entry, also when it is not on the disk yet.
    pub async fn read<T: DeserializeOwned>(&self, store: &str, key: &str) -> Result<Option<T>> {
        let handed_in = {
            let queue = lock(&self.0.queue);
            let mut changes = queue.writing.iter().chain(&queue.waiting).flat_map(|batch| &batch.changes);
            changes.rfind(|change| change.is_for(store, key)).map(|change| change.value.clone())
        };
        match handed_in {
            Some(None) => Ok(None),
            Some(Some(value)) => serde_json::from_str(&whole_letters(value.get())).map(Some).map_err(Failure::hidden),
            None => self.0.keeper.ask(Service::Store, "get", &json!({ "storeName": store, "key": key })).await,
        }
    }

    /// Everything in a store that holds little, what was handed in included.
    pub async fn read_all<T: DeserializeOwned>(&self, store: &str) -> Result<Vec<T>> {
        // When nothing can be written, reading still works.
        let _ = self.flush().await;
        self.0.keeper.ask(Service::Store, "getAllFromIndex", &json!({ "storeName": store, "indexName": "id" })).await
    }

    /// The names of everything in a store, what was handed in included.
    pub(crate) async fn names(&self, store: &str) -> Result<BTreeSet<String>> {
        let _ = self.flush().await;
        self.0.keeper.ask(Service::Store, "keys", &json!({ "storeName": store })).await
    }

    /// Why the last changes are not saved, in a sentence for the learner. Nothing when all is well.
    pub fn trouble(&self) -> watch::Receiver<Option<Cow<'static, str>>> {
        self.0.trouble.subscribe()
    }
}

/// Writes step after step for as long as someone has the writer.
async fn write_all(writer: Weak<Inner>, signals: Arc<Signals>) {
    let mut pause = None;
    loop {
        match pause {
            None => signals.news.notified().await,
            Some(pause) => drop(timeout(pause, signals.hurry.notified()).await),
        }
        loop {
            let Some(writer) = writer.upgrade() else { return };
            if pause.is_some() {
                // A store that could not write does not recover by itself.
                let _ = writer.keeper.restart().await;
            }
            let Some(step) = lock(&writer.queue).take_step() else { break };
            let result = writer.write_step(step).await;
            pause = match &result {
                Ok(()) => None,
                Err(_) => Some(pause.map_or(FIRST_PAUSE, |pause: Duration| (pause * 2).min(LONGEST_PAUSE))),
            };
            writer.trouble.send_replace(result.as_ref().err().map(|failure| match failure {
                Failure::Told(sentence) => sentence.clone(),
                Failure::Hidden(_) => NOT_SAVED.into(),
            }));
            let mut queue = lock(&writer.queue);
            queue.answer(&result);
            if result.is_err() {
                break;
            }
            queue.writing.clear();
        }
    }
}

impl Inner {
    async fn write_step(&self, step: String) -> Result<()> {
        self.keeper.ask_in_json::<()>(Service::Store, "batch", &step).await.inspect_err(|failure| {
            if let Failure::Hidden(cause) = failure {
                keating_core::note!("a change was not saved: {cause}");
            }
        })?;
        let folder = self.folder.clone();
        let _ = tokio::task::spawn_blocking(move || to_disk(&folder)).await;
        Ok(())
    }
}

/// The store leaves it to the system when its log reaches the disk, which can
/// take half a minute. A power cut in that time would take a whole answer away.
fn to_disk(folder: &Path) {
    if !cfg!(unix) {
        // Windows does not let a second program near the file.
        return;
    }
    let logs = std::fs::read_dir(folder.join("db")).into_iter().flatten().flatten().map(|entry| entry.path());
    let newest = logs.filter(|path| path.extension().is_some_and(|extension| extension == "log")).max();
    if let Some(log) = newest.and_then(|path| std::fs::File::open(path).ok()) {
        let _ = log.sync_data();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch(changes: &[(&str, u32)]) -> Batch {
        let change = |(key, value): &(&str, u32)| Change::put("s", *key, value).unwrap();
        Batch { changes: changes.iter().map(change).collect(), done: Vec::new() }
    }

    fn step(queue: &mut Queue) -> Vec<String> {
        let Some(step) = queue.take_step() else { return Vec::new() };
        let step: serde_json::Value = serde_json::from_str(&step).unwrap();
        let changes = step["mutations"].as_array().unwrap();
        changes.iter().map(|change| format!("{}{}", change["key"].as_str().unwrap(), change["value"])).collect()
    }

    #[test]
    fn only_the_newest_version_that_waits_is_written() {
        let mut queue = Queue::default();
        queue.push(batch(&[("a", 1), ("b", 1)]));
        queue.push(batch(&[("a", 2)]));
        queue.push(batch(&[("c", 1)]));
        queue.push(batch(&[("a", 3)]));
        assert_eq!(step(&mut queue), ["a1", "b1", "c1", "a3"], "a batch of two is not torn apart");

        // It could not be written, and in the meantime there is something newer.
        queue.push(batch(&[("c", 2)]));
        queue.push(batch(&[("a", 4), ("b", 4)]));
        assert_eq!(step(&mut queue), ["c2", "a4", "b4"]);
        queue.writing.clear();
        assert_eq!(step(&mut queue), Vec::<String>::new());
    }

    #[test]
    fn keys_and_what_is_too_large_do_not_get_in() {
        let refusal = Change::put(PROVIDER_KEYS_STORE, "openai", "key").unwrap_err();
        assert_eq!(refusal, told("Provider credentials require secure credential storage."));
        assert!(Change::put("s", "k", &"x".repeat(MAX_VALUE - 3)).is_ok());
        let refusal = Change::put("s", "k", &"x".repeat(MAX_VALUE - 2)).unwrap_err();
        assert!(refusal.to_string().contains("too large"));
    }

    #[test]
    fn a_step_has_a_size() {
        let mut queue = Queue::default();
        for key in ["a", "b", "c"] {
            let change = Change::put("s", key, &"x".repeat(MAX_STEP / 2)).unwrap();
            queue.push(Batch { changes: vec![change], done: Vec::new() });
        }
        for left in [2, 1, 0] {
            queue.take_step().unwrap();
            assert_eq!((queue.writing.len(), queue.waiting.len()), (1, left));
            queue.writing.clear();
        }
    }

    #[test]
    fn nobody_waits_behind_what_cannot_be_written() {
        let mut queue = Queue::default();
        let large = Change::put("s", "a", &"x".repeat(MAX_STEP)).unwrap();
        let replies = [large, Change::remove("s", "b")].map(|change| {
            let (reply, saving) = oneshot::channel();
            queue.push(Batch { changes: vec![change], done: vec![reply] });
            saving
        });
        queue.take_step().unwrap();
        assert_eq!((queue.writing.len(), queue.waiting.len()), (1, 1));
        queue.answer(&Err(told("The disk is full.")));
        for mut reply in replies {
            assert_eq!(reply.try_recv(), Ok(Err(told("The disk is full."))));
        }
    }

    #[cfg(feature = "fake")]
    #[tokio::test]
    async fn a_change_is_asked_again_when_the_entry_changed_in_the_meantime() {
        let folder = tempfile::tempdir().unwrap();
        let store = crate::fake::open(folder.path());
        let (writer, seen) = (&store.0.writer, std::cell::RefCell::new(Vec::new()));
        let add = |known: Option<u32>| {
            seen.borrow_mut().push(known);
            Ok(vec![Change::put("s", "a", &(known.unwrap_or_default() + 10))?])
        };
        // The first one reads while the second one writes.
        let (added, _) = tokio::join!(writer.change("s", "a", add), async {
            drop(writer.write(vec![Change::put("s", "a", &1).unwrap()]));
        });
        added.unwrap().unwrap().await.unwrap();
        assert_eq!((seen.take(), writer.read("s", "a").await), (vec![None, Some(1)], Ok(Some(11))));
        assert!(writer.change("s", "a", |_: Option<u32>| Ok(Vec::new())).await.unwrap().is_none());
    }
}
