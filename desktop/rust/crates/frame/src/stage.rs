//! Opens screens in tests, without a window: with a store in memory and a tutor
//! whose answers come from the test. For tests only.

use std::{cell::RefCell, path::Path, rc::Rc, sync::Arc, time::Duration};

use gpui::{App, Pixels, Size, Task, Window};
use keating_contracts::{
    first_run::{End, FIRST_RUN},
    message::{Message, Role},
};
use keating_kit::studio::{Stage, Studio};
use keating_store::{Store, fake::Memory};
use keating_tutor::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
};
use serde_json::Value;
use tokio::runtime::Runtime;

use crate::{ActiveKeating as _, LastThings, Place, Screen, Services, Shell, keys, shell};

/// The app of a test, with its own empty data folder.
pub struct Theatre {
    pub studio: Studio,
    pub memory: Arc<Memory>,
    /// The pages that the app opened in the learner's browser.
    pub visited: Rc<RefCell<Vec<String>>>,
    folder: tempfile::TempDir,
    pub runtime: Runtime,
    last: LastThings,
}

impl Theatre {
    /// Prepares the app. `answers` is the tutor: [`Script`] reads its answers from a list.
    pub fn new(answers: impl Answers + 'static, screens: &'static [Screen]) -> Self {
        Self::with(|_| Services::only(Arc::new(answers)), screens)
    }

    /// The same with more than a tutor: an account, a search of the web, a workspace.
    pub fn with(services: impl FnOnce(&Store) -> Services, screens: &'static [Screen]) -> Self {
        let theatre = Self {
            studio: Studio::new(),
            memory: Arc::default(),
            visited: Rc::default(),
            folder: tempfile::tempdir().expect("a folder for the test"),
            runtime: Runtime::new().expect("a runtime for the test"),
            last: LastThings::default(),
        };
        let mut theatre = theatre.start(services, screens);
        let over = End::Completed.to_value(0);
        let saving = theatre.studio.cx.update(|cx| cx.keating().store.settings().set(FIRST_RUN, &over));
        theatre.run(saving).expect("the store in memory takes everything");
        theatre
    }

    /// Makes this somebody who has never opened the app. The learners of the other tests have the first run behind
    /// them.
    pub fn newcomer(mut self) -> Self {
        let removing = self.studio.cx.update(|cx| cx.keating().store.settings().remove(FIRST_RUN));
        self.run(removing).expect("the store in memory takes everything");
        self
    }

    fn start(mut self, services: impl FnOnce(&Store) -> Services, screens: &'static [Screen]) -> Self {
        let runtime = self.runtime.handle().clone();
        let _guard = runtime.enter();
        let store = self.memory.store(self.folder.path());
        self.runtime.block_on(store.ready()).expect("the store in memory opens");
        let visited = self.visited.clone();
        let browser = Rc::new(move |page: &str, _: &mut App| visited.borrow_mut().push(page.to_owned()));
        let (services, handle) = (Services { browser, ..services(&store) }, runtime.clone());
        self.last = self.studio.cx.update(move |cx| crate::init(store, services, screens, handle, cx));
        self
    }

    /// Closes the app and starts it again on the same folder, as on the next day.
    pub fn restart(self, answers: impl Answers + 'static, screens: &'static [Screen]) -> Self {
        self.restart_with(|_| Services::only(Arc::new(answers)), screens)
    }

    pub fn restart_with(self, services: impl FnOnce(&Store) -> Services, screens: &'static [Screen]) -> Self {
        let Self { mut studio, memory, visited, folder, runtime, last } = self;
        // As the program ends: first the window goes, then what the learner did last is saved.
        let store = studio.cx.update(|cx| cx.keating().store.clone());
        drop(studio);
        runtime.block_on(async {
            last.done().await;
            // Some tests have a disk that takes nothing.
            store.close().await.ok();
        });
        Self { studio: Studio::new(), memory, visited, folder, runtime, last: LastThings::default() }
            .start(services, screens)
    }

    /// Runs something that waits for the disk or the network, such as a server that the test brings.
    pub fn run<T>(&self, work: impl Future<Output = T>) -> T {
        self.runtime.block_on(work)
    }

    pub fn folder(&self) -> &Path {
        self.folder.path()
    }

    /// Gives the learner a key, so that the tutor can answer.
    pub fn connect(&mut self) {
        let store = self.studio.cx.update(|cx| cx.keating().store.clone());
        self.runtime.block_on(store.keys().set("anthropic", "not-a-real-key")).expect("the key is saved");
        let refreshing = self.studio.cx.update(keys::refresh);
        self.finish(refreshing).expect("the keys are read");
    }

    pub fn open(&mut self, place: Place, size: Size<Pixels>) -> Stage<Shell> {
        self.studio.open(size, move |window, cx| shell(place, window, cx))
    }

    /// Waits until the store, the tutor or a program has led to this. Fails after ten seconds, and then shows what
    /// is on the page instead.
    #[track_caller]
    pub fn until(&mut self, stage: &Stage<Shell>, what: &str, mut is_so: impl FnMut(&mut Window, &mut App) -> bool) {
        for _ in 0..1_000 {
            if self.studio.act(stage, &mut is_so) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let picture = self.studio.photograph(stage, "what-is-there-instead");
        let there = self.studio.names(stage).join("\n  ");
        panic!("this did not happen in ten seconds: {what}\nOn the page ({}):\n  {there}", picture.display());
    }

    /// Waits for the page that the app opens in the learner's browser, and takes it.
    #[track_caller]
    pub fn page(&mut self, stage: &Stage<Shell>) -> String {
        let visited = self.visited.clone();
        self.until(stage, "a page in the browser", move |_, _| !visited.borrow().is_empty());
        self.visited.borrow_mut().pop().unwrap_or_default()
    }
}

impl Theatre {
    /// Waits for something that a screen would wait for. Fails after ten seconds.
    #[track_caller]
    pub fn finish<T: 'static>(&mut self, task: Task<T>) -> T {
        let done = Rc::new(RefCell::new(None));
        let place = done.clone();
        self.studio.cx.update(|cx| {
            cx.spawn(async move |_| *place.borrow_mut() = Some(task.await)).detach();
        });
        for _ in 0..1_000 {
            self.studio.cx.run_until_parked();
            if let Some(done) = done.borrow_mut().take() {
                return done;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the task was not done in ten seconds");
    }
}

/// What the tutor said last in the lesson that was opened last. Empty until it is done with it. For
/// [`Theatre::until`].
pub fn last_answer(cx: &App) -> String {
    let lesson = cx.keating().lessons.read(cx).last().map(|lesson| lesson.read(cx)).filter(|lesson| !lesson.is_busy());
    lesson.and_then(|lesson| lesson.last_reply()).map(|reply| reply.read(cx).text()).unwrap_or_default()
}

/// A tutor that gives these answers one after the other, word by word.
pub struct Script(pub Vec<String>);

/// The same with tools: each line is one step of the tutor.
pub struct Play(pub Vec<Line>);

pub enum Line {
    Say(&'static str),
    /// Uses a tool with these arguments. The next line comes when the tool has answered.
    Use(&'static str, Value),
    /// Decides when it is its turn, by what the tutor was told.
    Then(fn(&Step) -> Line),
}

impl Answers for Script {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        let text = self.0.get(turn(&step)).map(String::as_str);
        Box::pin(async move { say(&step, text, live).await })
    }
}

impl Answers for Play {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        Box::pin(async move {
            // A question beside the lesson, such as the one for a title, is not in the script.
            if step.session.is_empty() {
                return say(&step, None, live).await;
            }
            let turn = turn(&step);
            let decided = match self.0.get(turn) {
                Some(Line::Then(decide)) => Some(decide(&step)),
                _ => None,
            };
            let (name, arguments) = match decided.as_ref().or_else(|| self.0.get(turn)) {
                Some(Line::Use(name, arguments)) => (*name, arguments.clone()),
                Some(Line::Say(text)) => return say(&step, Some(text), live).await,
                Some(Line::Then(_)) | None => return say(&step, None, live).await,
            };
            let mut message = Message::answer(&step.model, crate::now());
            let id = format!("call_{turn}");
            for change in [Change::ToolCallStarted(0, id, name.to_owned()), Change::ToolCallEnded(0, arguments)] {
                change.apply(&mut message);
                live.changed(change);
            }
            message.set("stopReason", "toolUse");
            message
        })
    }
}

/// How often the tutor has spoken before.
fn turn(step: &Step) -> usize {
    step.messages.iter().filter(|message| message.role() == Role::Assistant).count()
}

async fn say(step: &Step, text: Option<&str>, live: &mut dyn Live) -> Message {
    let mut message = Message::answer(&step.model, crate::now());
    let text = if step.session.is_empty() { "" } else { text.unwrap_or("I have nothing more to say.") };
    let mut tell = |change: Change| {
        change.apply(&mut message);
        live.changed(change);
    };
    tell(Change::TextStarted(0));
    for word in text.split_inclusive(' ') {
        tell(Change::Text(0, word.to_owned()));
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    tell(Change::TextEnded(0));
    message.set("stopReason", "stop");
    message
}
