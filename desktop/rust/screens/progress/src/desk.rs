//! Everything that the pages count, read from the store and kept fresh. All pages look at the same one.

use std::{collections::HashMap, sync::Arc};

use gpui::{App, AppContext as _, Context, Entity, Global, ScrollHandle, SharedString, Task, WeakEntity};
use jiff::civil::Date;
use keating_contracts::{
    learning::{
        CARD_REVIEWS, FEEDBACK, LESSON_PLANS, QUESTION_CHECKS, QUIZ_RESULTS,
        evolution::{Change, Run},
        shown::{self, Topic},
        usage::{ASSIGNMENTS, Range},
    },
    session::SessionSummary,
};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_store::learning::VERIFICATIONS;
use serde_json::Value;

use crate::{
    results::Filter,
    teaching::{BENCHMARKS, EVOLUTIONS, IMPROVEMENTS},
};

/// The records that the pages count, by the names of their lists.
const READ: [&str; 11] = [
    LESSON_PLANS,
    "lesson-maps",
    "animations",
    VERIFICATIONS,
    FEEDBACK,
    QUIZ_RESULTS,
    QUESTION_CHECKS,
    CARD_REVIEWS,
    EVOLUTIONS,
    BENCHMARKS,
    IMPROVEMENTS,
];
/// Other wordings of the tutor's instructions that were proposed.
const PROMPTS: &str = "prompt-evolutions";
/// Those that a lesson makes about a topic. A learner who met one has only seen it.
const MADE: [&str; 3] = [LESSON_PLANS, "lesson-maps", "animations"];

/// What the learner looks at on the page of activity. They find it again when they come back from a lesson.
#[derive(Default)]
pub struct Looking {
    pub day: Option<Date>,
    pub year: Option<i16>,
    /// The longest lessons instead of the latest.
    pub is_deep: bool,
    /// The way into the topics, by the keys of the branches.
    pub topics: Vec<String>,
    /// Which kind of remark, by its signal.
    pub remark: Option<&'static str>,
    pub has_whole_timeline: bool,
    /// Which topics, and the words in their names.
    pub filter: Filter,
    pub sought: String,
}

#[derive(Default)]
pub struct Desk {
    /// When this was read, in milliseconds since 1970.
    pub now: i64,
    /// The newest first.
    pub sessions: Arc<Vec<SessionSummary>>,
    records: HashMap<&'static str, Vec<Value>>,
    /// The lessons with their topics, as the learner's profile keeps them.
    pub lessons: Vec<Value>,
    /// What the learner has shown, topic by topic.
    pub topics: Vec<Topic>,
    /// The attempts to teach better, once somebody asked for them.
    pub tried: Option<Arc<Vec<Run>>>,
    /// Why the last choice about one was not kept, or why they could not be read.
    pub trouble: Option<SharedString>,
    /// Topics that the web app had filed by a model.
    pub filed: Value,
    pub range: Range,
    pub looking: Looking,
    pub is_read: bool,
    /// Why nothing could be read.
    pub failure: Option<SharedString>,
    /// How far down the learner was on each page.
    scrolls: HashMap<String, ScrollHandle>,
    _reading: Option<Task<()>>,
    _trying: Option<Task<()>>,
    _watching: Vec<Task<()>>,
}

struct Read {
    now: i64,
    records: HashMap<&'static str, Vec<Value>>,
    learner: Value,
    topics: Vec<Topic>,
}

struct Shared(Entity<Desk>);

impl Global for Shared {}

impl Desk {
    /// It is read once, stays as long as the app runs, and follows what changes.
    pub fn shared(cx: &mut App) -> Entity<Self> {
        if let Some(shared) = cx.try_global::<Shared>() {
            let desk = shared.0.clone();
            // What is recent changes with the clock too.
            desk.update(cx, |desk, cx| desk.read_again(cx));
            return desk;
        }
        let desk = cx.new(|cx| {
            let settings = cx.keating().store.settings();
            let range = Range::named(&settings.text(Range::KEPT_AS).unwrap_or_default());
            let filed = settings.get(ASSIGNMENTS).unwrap_or_default();
            let mut desk = Self { range, filed, ..Self::default() };
            desk.watch(cx);
            desk.read_again(cx);
            desk
        });
        cx.set_global(Shared(desk.clone()));
        desk
    }

    fn watch(&mut self, cx: &mut Context<Self>) {
        let store = &cx.keating().store;
        let (mut changes, mut list) = (store.learning().changes(), store.sessions().list());
        self.sessions = list.borrow_and_update().clone();
        let records = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while changes.changed().await.is_ok() {
                if this.update(cx, |desk, cx| desk.read_again(cx)).is_err() {
                    return;
                }
            }
        });
        let sessions = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while list.changed().await.is_ok() {
                let sessions = list.borrow_and_update().clone();
                let told = this.update(cx, |desk, cx| {
                    (desk.sessions, desk.now) = (sessions, cx.keating().store.learning().now());
                    cx.notify();
                });
                if told.is_err() {
                    return;
                }
            }
        });
        let mut choices = store.teaching().changes();
        let teaching = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while choices.changed().await.is_ok() {
                let told = this.update(cx, |desk, cx| {
                    if desk.tried.is_some() {
                        desk.read_tried(cx);
                    }
                });
                if told.is_err() {
                    return;
                }
            }
        });
        self._watching = vec![records, sessions, teaching];
    }

    /// Reads the attempts to teach better. To check them takes all their records, so only their pages ask for it.
    pub fn read_tried(&mut self, cx: &mut Context<Self>) {
        let store = cx.keating().store.clone();
        let reading = work(
            async move {
                let prompts = store.learning().all(PROMPTS).await?;
                store.teaching().runs(&prompts, &keating_tutor::prompt::usual(store.settings())).await
            },
            cx,
        );
        self._trying = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let runs = reading.await;
            this.update(cx, |desk, cx| {
                match runs {
                    Ok(runs) => desk.tried = Some(Arc::new(runs)),
                    Err(cause) => {
                        let general = "What was tried could not be read. Close Keating and open it again.";
                        desk.trouble = Some(sentence(cause, general));
                        desk.tried.get_or_insert_default();
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// Takes a rule back, or uses it again. What it changed is read as soon as the store says so.
    pub fn change(&mut self, run: &Run, cx: &mut Context<Self>) {
        self.trouble = None;
        let (store, id, is_back) = (cx.keating().store.clone(), run.id.clone(), run.is_in_use);
        let changing = work(
            async move { store.teaching().change(if is_back { Change::TakeBack(&id) } else { Change::Use(&id) }).await },
            cx,
        );
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let Err(cause) = changing.await else { return };
            this.update(cx, |desk, cx| {
                desk.trouble = Some(sentence(cause, "This change was not kept. Try it again."));
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    pub fn read_again(&mut self, cx: &mut Context<Self>) {
        let store = cx.keating().store.clone();
        let reading = work(
            async move {
                let learning = store.learning();
                let read: Result<Read> = async {
                    let mut records: HashMap<&'static str, Vec<Value>> = HashMap::new();
                    for kind in READ {
                        records.insert(kind, learning.all(kind).await?);
                    }
                    let learner = learning.learner_state().await?;
                    let of = |kind: &str| records.get(kind).map_or(&[][..], Vec::as_slice);
                    let materials: Vec<_> = MADE.iter().flat_map(|kind| of(kind)).collect();
                    let topics = shown::topics(shown::Records {
                        quizzes: of(QUIZ_RESULTS),
                        checks: of(QUESTION_CHECKS),
                        reviews: of(CARD_REVIEWS),
                        materials: &materials,
                        learner: &learner,
                    });
                    Ok(Read { now: learning.now(), records, learner, topics })
                }
                .await;
                read
            },
            cx,
        );
        self._reading = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let read = reading.await;
            this.update(cx, |desk, cx| {
                match read {
                    Ok(Read { now, records, mut learner, topics }) => {
                        (desk.now, desk.records, desk.topics) = (now, records, topics);
                        desk.lessons = match learner["sessions"].take() {
                            Value::Array(lessons) => lessons,
                            _ => Vec::new(),
                        };
                        (desk.is_read, desk.failure) = (true, None);
                    }
                    Err(failure) => {
                        let general = "The records of your work could not be read. Close Keating and open it again.";
                        desk.failure = Some(sentence(failure, general));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    pub fn records(&self, kind: &str) -> &[Value] {
        self.records.get(kind).map_or(&[], Vec::as_slice)
    }

    /// The lessons that were last active in the chosen time.
    pub fn recent(&self) -> impl Iterator<Item = &SessionSummary> {
        self.sessions.iter().filter(|session| self.range.has(session, self.now))
    }

    pub fn choose(&mut self, range: Range, cx: &mut Context<Self>) {
        self.range = range;
        (self.looking.day, self.looking.year) = (None, None);
        // Remembering it is a convenience. The page shows the choice either way.
        drop(cx.keating().store.settings().set_text(Range::KEPT_AS, range.name()));
        cx.notify();
    }

    pub fn look(&mut self, cx: &mut Context<Self>, change: impl FnOnce(&mut Looking)) {
        change(&mut self.looking);
        cx.notify();
    }

    /// Where the learner was on a page when they left it.
    pub fn scroll(&mut self, page: &str) -> ScrollHandle {
        self.scrolls.entry(page.to_owned()).or_default().clone()
    }
}
