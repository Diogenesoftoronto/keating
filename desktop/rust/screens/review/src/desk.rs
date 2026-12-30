//! Everything the learner has to come back to, read from the store and kept
//! fresh. All pages of this screen look at the same one.

use std::{collections::HashMap, time::Duration};

use gpui::{App, AppContext as _, Context, Entity, Global, ScrollHandle, SharedString, Task, WeakEntity};
use keating_contracts::learning::{cards::Deck, homework::Assignment, plans::Plan, queue::Queue};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, local, sentence, work};
use keating_store::learning::VERIFICATIONS;
use keating_tutor::plans::{self, Proposal};
use serde_json::Value;

/// So often the page looks at the clock: a card can become due while the learner looks at it.
const MINUTE: Duration = Duration::from_secs(60);

/// What came of something the learner did.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub words: SharedString,
    pub is_problem: bool,
}

#[derive(Default)]
pub struct Desk {
    /// When this was read, in milliseconds since 1970.
    pub now: i64,
    pub decks: Vec<Deck>,
    pub queue: Queue,
    /// Checks that a lesson left open and that nobody has done yet.
    pub checks: Vec<Value>,
    /// The work that lessons gave the learner. What needs them first comes first.
    pub homework: Vec<Assignment>,
    /// What the learner works towards. Those that are reached come last.
    pub goals: Vec<Value>,
    /// The study plans of the lessons, the one that changed last first.
    pub plans: Vec<Plan>,
    /// Changes to a plan that wait for the learner.
    pub proposals: Vec<Proposal>,
    pub is_read: bool,
    /// Why nothing could be read.
    pub failure: Option<SharedString>,
    pub notice: Option<Notice>,
    /// A file is being read or written.
    pub is_busy: bool,
    /// After so many seconds a round shows the answer by itself. Zero for never.
    pub reveal_after: u32,
    /// Answers to open checks that were not sent yet, by the names of the checks.
    pub answers: HashMap<String, String>,
    /// How far down the learner was on each page.
    scrolls: HashMap<String, ScrollHandle>,
    _reading: Option<Task<()>>,
    _watching: Option<Task<()>>,
    _clock: Option<Task<()>>,
}

struct Read {
    now: i64,
    decks: Vec<Deck>,
    checks: Vec<Value>,
    learner: Value,
    homework: Vec<Assignment>,
    goals: Vec<Value>,
    plans: Vec<Plan>,
    proposals: Vec<Proposal>,
}

struct Shared(Entity<Desk>);

impl Global for Shared {}

impl Desk {
    /// It is read once, stays as long as the app runs, and follows what changes.
    pub fn shared(cx: &mut App) -> Entity<Self> {
        if let Some(shared) = cx.try_global::<Shared>() {
            return shared.0.clone();
        }
        let desk = cx.new(|cx| {
            let mut desk = Self::default();
            desk.watch(cx);
            desk.read_again(cx);
            desk
        });
        cx.set_global(Shared(desk.clone()));
        desk
    }

    fn watch(&mut self, cx: &mut Context<Self>) {
        let mut changes = cx.keating().store.learning().changes();
        self._watching = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while changes.changed().await.is_ok() {
                if this.update(cx, |desk, cx| desk.read_again(cx)).is_err() {
                    return;
                }
            }
        }));
        self._clock = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            loop {
                cx.background_executor().timer(MINUTE).await;
                if this.update(cx, |desk, cx| desk.read_again(cx)).is_err() {
                    return;
                }
            }
        }));
    }

    pub fn read_again(&mut self, cx: &mut Context<Self>) {
        let store = cx.keating().store.clone();
        let reading = work(
            async move {
                let learning = store.learning();
                let read: Result<Read> = async {
                    Ok(Read {
                        decks: learning.decks().await?,
                        checks: learning.all(VERIFICATIONS).await?,
                        learner: learning.learner_state().await?,
                        homework: store.homework(local).await?,
                        goals: learning.goals().await?,
                        plans: store.plans(local).await?,
                        proposals: plans::waiting(&store),
                        now: learning.now(),
                    })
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
                    Ok(read) => desk.take(read),
                    Err(failure) => {
                        desk.failure = Some(sentence(
                            failure,
                            "Your decks and checks could not be read. Close Keating and open it again.",
                        ));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn take(&mut self, read: Read) {
        let Read { now, decks, mut checks, learner, homework, mut goals, plans, proposals } = read;
        goals.sort_by_key(|goal| goal["status"] == "completed");
        self.queue = Queue::new(&decks, &checks, &learner, now);
        checks.retain(|check| check["completed"] != true);
        (self.now, self.decks, self.checks, self.homework) = (now, decks, checks, homework);
        (self.goals, self.plans, self.proposals) = (goals, plans, proposals);
        (self.is_read, self.failure) = (true, None);
    }

    pub fn deck(&self, id: &str) -> Option<&Deck> {
        self.decks.iter().find(|deck| deck.id == id)
    }

    pub fn say(&mut self, words: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.notice = Some(Notice { words: words.into(), is_problem: false });
        cx.notify();
    }

    pub fn complain(&mut self, words: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.notice = Some(Notice { words: words.into(), is_problem: true });
        cx.notify();
    }

    /// Something with a file begins, and nothing else with a file until it is done.
    pub fn work_on(&mut self, words: &'static str, cx: &mut Context<Self>) {
        self.is_busy = true;
        self.say(words, cx);
    }

    pub fn finish(&mut self, result: Result<String>, general: &'static str, cx: &mut Context<Self>) {
        self.is_busy = false;
        match result {
            Ok(words) => self.say(words, cx),
            Err(failure) => self.complain(sentence(failure, general), cx),
        }
    }

    /// Where the learner was on a page when they left it.
    pub fn scroll(&mut self, page: &str) -> ScrollHandle {
        self.scrolls.entry(page.to_owned()).or_default().clone()
    }
}
