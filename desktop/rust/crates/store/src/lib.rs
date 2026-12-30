//! Everything a learner has in Keating.
//!
//! It lies in the learner's store, in the data folder of the Electron app. A
//! Node program opens it (`keeper`), every change goes through one queue
//! (`writer`), and what a screen shows is in memory. Provider keys and sign-ins
//! are not in the store: `keating_core::credentials` keeps them.
//!
//! # Together with the Electron app
//!
//! A learner can go from the Electron app to this one, and back. Both use the
//! folder `@keating/desktop`, and only one of them can have its store open.
//!
//! **Shared:** conversations (`sessions`, `sessions-metadata`), providers that the
//! learner added (`custom-providers`), and keys and sign-ins (`credentials.v1.json`,
//! locked with the key that the system keeps for `@keating/desktop`), and courses
//! (`courses`). Each app finds them as the other one left them.
//!
//! **Brought over:** everything else, which the Electron app keeps in its page.
//! That is the learner's work (`keating-db`), homework with its files
//! (`keating-submissions`), settings and how far they are in each activity (local
//! storage), and the end of conversations that were too long for that app.
//! `import` looks for it at every start and remembers what it took. What only
//! one app changed since then counts. Of what both changed, the later version
//! counts, and when nothing says which one that is, both stay. What the learner
//! removed here stays removed, unless they went on with it there afterwards. Work
//! in lessons gets the names under which this app looks for it: see `lost`.
//!
//! **Not seen by the Electron app:** what the learner does here, except for what
//! is shared. That app reads only its page. The way back is the file of
//! `Store::export`, which its settings can bring in: see `portable`.
//!
//! The files of the page are read where they lie, and not from a copy. Nothing
//! here can write to them, the Electron app cannot be running while the store is
//! open here, and a copy would be one more place with a learner's private work.

pub mod activities;
mod carried;
mod checkpoint;
pub mod chromium;
pub mod codebases;
pub mod courses;
#[cfg(feature = "fake")]
pub mod fake;
pub mod files;
mod homework;
pub mod import;
pub mod keeper;
mod keys;
pub mod learning;
mod lost;
mod materials;
pub mod portable;
pub mod providers;
pub mod sessions;
pub mod settings;
mod shown;
pub mod sources;
mod start;
pub mod tasks;
pub mod teaching;
pub mod writer;

use std::{
    borrow::Cow,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use jiff::{
    Timestamp,
    tz::{Offset, TimeZone},
};
use keating_contracts::time;
use keating_core::{
    failure::{Failure, Result, told},
    folders::DataFolder,
};
use serde_json::json;
use tokio::sync::watch;

pub use keys::{KeyringChoice, Keys};
pub use start::START;

use crate::{
    activities::Activities,
    codebases::Codebases,
    courses::Courses,
    files::Files,
    import::{Imported, Importer},
    keeper::{Keeper, Plan, Service, Stats},
    learning::Learning,
    providers::Providers,
    sessions::{SUMMARIES, Sessions},
    settings::{SETTINGS, Settings},
    start::Start,
    tasks::Tasks,
    teaching::Teaching,
    writer::Writer,
};

/// So long nothing must have changed before the next start is prepared.
const QUIET: Duration = Duration::from_secs(1);

/// How the store was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Found {
    Whole,
    /// There is less in it than the last time, although it only grows. Damaged
    /// files open like an empty store, without a word. The learner should read `LESS`.
    Less,
}

pub const LESS: &str = "Some of your saved lessons are missing. The files in Keating's data folder are damaged or were \
                        replaced. If you have a backup of the folder \"p2p\", close Keating and put it back.";

/// Everything the learner has. A handle that can be cloned and used from everywhere.
#[derive(Clone)]
pub struct Store(Arc<Inner>);

struct Inner {
    data: DataFolder,
    keeper: Keeper,
    writer: Writer,
    sessions: Sessions,
    settings: Settings,
    learning: Learning,
    teaching: Teaching,
    activities: Activities,
    codebases: Codebases,
    tasks: Tasks,
    files: Files,
    courses: Courses,
    providers: Providers,
    keys: Arc<Keys>,
    imported: watch::Sender<Option<Imported>>,
    /// How often the store had been written when the last run ended.
    last_length: u64,
    opening: Mutex<watch::Receiver<Option<Result<Found>>>>,
}

impl Store {
    /// Opens what the learner has. This does not wait: the list and the
    /// settings are at once what they were when Keating was closed, and
    /// `ready` tells when the store is open. Must be called in a Tokio runtime.
    pub fn open(plan: Plan, keyring: KeyringChoice) -> Self {
        let data = plan.data.clone();
        let start = Start::read(&data);
        #[cfg(not(feature = "fake"))]
        let clock = Arc::new(now_millis);
        #[cfg(feature = "fake")]
        let clock = fake::clock(plan.fake.clone());
        let reader = plan.reader.clone();
        let keeper = Keeper::new(plan);
        let writer = Writer::new(keeper.clone(), data.store());
        let learning = Learning::new(writer.clone(), clock.clone());
        let sessions = Sessions::new(writer.clone(), learning.clone(), start.sessions);
        let activities = Activities::new(writer.clone());
        let keys = Arc::new(Keys::new(data.credentials(), keyring, keeper.clone()));
        let store = Self(Arc::new(Inner {
            tasks: Tasks::new(writer.clone(), sessions.clone(), activities.clone(), clock.clone()),
            files: Files::new(&data, writer.clone()),
            courses: Courses::new(&data, keys.clone(), clock.clone()),
            settings: Settings::new(writer.clone(), start.settings),
            teaching: Teaching::new(writer.clone(), clock.clone()),
            learning,
            codebases: Codebases::new(writer.clone(), reader),
            sessions,
            activities,
            imported: watch::Sender::default(),
            providers: Providers::new(writer.clone()),
            keys,
            last_length: start.length,
            opening: Mutex::new(watch::channel(None).1),
            data,
            keeper,
            writer,
        }));
        store.start_opening();
        tokio::spawn(prepare_next_start(Arc::downgrade(&store.0)));
        store
    }

    fn start_opening(&self) -> watch::Receiver<Option<Result<Found>>> {
        let (result, opening) = watch::channel(None);
        *self.0.opening.lock().unwrap_or_else(PoisonError::into_inner) = opening.clone();
        let inner = self.0.clone();
        tokio::spawn(async move {
            let found = inner.load().await;
            let is_open = found.is_ok();
            let _ = result.send(Some(found));
            if is_open {
                inner.import().await;
            }
        });
        opening
    }

    /// Waits until the store is open and the list is the one of the store. After
    /// a failure this tries again, so it can be asked whenever the learner says so.
    pub async fn ready(&self) -> Result<Found> {
        let opening = self.0.opening.lock().unwrap_or_else(PoisonError::into_inner).clone();
        let has_failed = matches!(&*opening.borrow(), Some(Err(_)));
        let mut opening = if has_failed { self.start_opening() } else { opening };
        let result = opening.wait_for(Option::is_some).await.map(|result| result.clone());
        result.ok().flatten().unwrap_or_else(|| Err(told("Keating is closing.")))
    }

    pub fn sessions(&self) -> &Sessions {
        &self.0.sessions
    }

    pub fn settings(&self) -> &Settings {
        &self.0.settings
    }

    /// The learner's work: goals, decks, answers, results, and what they say.
    pub fn learning(&self) -> &Learning {
        &self.0.learning
    }

    /// How the tutor tried to teach better, and which of its rules are in use.
    pub fn teaching(&self) -> &Teaching {
        &self.0.teaching
    }

    /// How far the learner is in the activities of their lessons.
    pub fn activities(&self) -> &Activities {
        &self.0.activities
    }

    /// What the learner has done with codebases, and the program that reads them.
    pub fn codebases(&self) -> &Codebases {
        &self.0.codebases
    }

    /// What the learner writes in the tasks of their lessons.
    pub fn tasks(&self) -> &Tasks {
        &self.0.tasks
    }

    /// The files that they add to it.
    pub fn files(&self) -> &Files {
        &self.0.files
    }

    /// What they learn and teach in courses.
    pub fn courses(&self) -> &Courses {
        &self.0.courses
    }

    /// What was taken over from the Electron app at this start, once that is done.
    pub fn imported(&self) -> watch::Receiver<Option<Imported>> {
        self.0.imported.subscribe()
    }

    /// Model providers that the learner added.
    pub fn providers(&self) -> &Providers {
        &self.0.providers
    }

    /// Provider keys and sign-ins.
    pub fn keys(&self) -> &Keys {
        &self.0.keys
    }

    /// The host behind the store, for the parts of Keating that are still JavaScript.
    pub fn keeper(&self) -> &Keeper {
        &self.0.keeper
    }

    /// Why the last changes are not saved, in a sentence for the learner. Nothing when all is well.
    pub fn trouble(&self) -> watch::Receiver<Option<Cow<'static, str>>> {
        self.0.writer.trouble()
    }

    pub fn stats(&self) -> watch::Receiver<Stats> {
        self.0.keeper.stats()
    }

    /// Saves everything and closes the store. When something cannot be saved
    /// this says why, and the store stays open: the learner can make space on the
    /// disk and close again, or leave all the same with `leave`.
    pub async fn close(&self) -> Result<()> {
        self.0.writer.flush().await?;
        self.0.prepare_start().await;
        self.0.keeper.close().await;
        Ok(())
    }

    /// Closes the store without what could not be saved.
    pub async fn leave(&self) {
        self.0.keeper.close().await;
    }
}

impl Inner {
    /// Opens the store and reads what it holds, unless nothing was written since the last run.
    async fn load(&self) -> Result<Found> {
        self.keeper.open(Service::Store).await?;
        let length = self.keeper.stats().borrow().writable_length;
        if length != self.last_length || length == 0 {
            let (summaries, settings) = tokio::try_join!(self.read_all(SUMMARIES), self.read_all(SETTINGS))?;
            self.sessions.load(summaries);
            self.settings.load(settings);
        }
        Ok(if length < self.last_length { Found::Less } else { Found::Whole })
    }

    fn importer(&self) -> Importer {
        Importer {
            profile: self.data.path().to_owned(),
            writer: self.writer.clone(),
            sessions: self.sessions.clone(),
            learning: self.learning.clone(),
            activities: self.activities.clone(),
            teaching: self.teaching.clone(),
            settings: self.settings.clone(),
            tasks: self.tasks.clone(),
            files: self.files.clone(),
        }
    }

    /// Takes over what the Electron app kept in its page since the last time.
    async fn import(&self) {
        match self.importer().run(&self.keys).await {
            Ok(imported) => drop(self.imported.send_replace(Some(imported))),
            Err(cause) => keating_core::note!("what the Electron app kept was not taken over: {cause}"),
        }
    }

    async fn read_all<T: serde::de::DeserializeOwned>(&self, store: &str) -> Result<Vec<T>> {
        self.keeper.ask(Service::Store, "getAllFromIndex", &json!({ "storeName": store, "indexName": "id" })).await
    }

    /// Writes down what the next start shows. A failure only makes that start slower.
    async fn prepare_start(&self) {
        let sessions = self.sessions.list().borrow().to_vec();
        let start = |length| Start::new(length, sessions, self.settings.entries());
        // After this the store has at least what is written down here, and nobody was faster in between.
        let written = self.writer.flush().await;
        let stats = self.keeper.ask::<Stats>(Service::Store, "stats", &json!({})).await;
        let kept = match (written, stats) {
            (Ok(()), Ok(stats)) => start(stats.writable_length).write(&self.data).map_err(Failure::hidden),
            (Err(failure), _) | (_, Err(failure)) => Err(failure),
        };
        if let Err(cause) = kept {
            keating_core::note!("the next start was not prepared: {cause}");
        }
    }
}

/// Prepares the next start whenever the list or a setting has changed and then stayed the same for a moment.
async fn prepare_next_start(store: std::sync::Weak<Inner>) {
    let Some((mut list, mut settings)) = store.upgrade().map(|store| (store.sessions.list(), store.settings.changes()))
    else {
        return;
    };
    loop {
        tokio::select! {
            changed = list.changed() => if changed.is_err() { return },
            changed = settings.changed() => if changed.is_err() { return },
        }
        loop {
            list.mark_unchanged();
            settings.mark_unchanged();
            tokio::time::sleep(QUIET).await;
            if !list.has_changed().unwrap_or(false) && !settings.has_changed().unwrap_or(false) {
                break;
            }
        }
        let Some(store) = store.upgrade() else { return };
        store.prepare_start().await;
    }
}

/// Runs all of them at the same time.
pub(crate) async fn join_all<T>(futures: Vec<impl Future<Output = T>>) -> Vec<T> {
    let mut futures: Vec<_> = futures.into_iter().map(Box::pin).collect();
    let mut results: Vec<Option<T>> = futures.iter().map(|_| None).collect();
    std::future::poll_fn(|context| {
        for (future, result) in futures.iter_mut().zip(&mut results) {
            if result.is_none()
                && let std::task::Poll::Ready(done) = future.as_mut().poll(context)
            {
                *result = Some(done);
            }
        }
        if results.iter().all(Option::is_some) { std::task::Poll::Ready(()) } else { std::task::Poll::Pending }
    })
    .await;
    results.into_iter().flatten().collect()
}

/// In milliseconds since 1970.
pub(crate) fn now_millis() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64)
}

/// What a clock on the learner's wall shows, as the time of the world. Both are in milliseconds since 1970.
pub fn local(wall: i64) -> i64 {
    let shown = Timestamp::from_millisecond(wall).map(|moment| Offset::UTC.to_datetime(moment));
    shown.and_then(|shown| TimeZone::system().to_timestamp(shown)).map_or(wall, |moment| moment.as_millisecond())
}

/// The moment as the web app writes it.
pub fn now() -> String {
    time::format(now_millis()).unwrap_or_default()
}

/// A name for something new, like `crypto.randomUUID()`.
pub fn new_id() -> String {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let number = u128::from_be_bytes(bytes);
    let part = |from: u32, digits: usize| format!("{:0digits$x}", number >> from & ((1 << (digits * 4)) - 1));
    [part(96, 8), part(80, 4), part(64, 4), part(48, 4), part(0, 12)].join("-")
}
