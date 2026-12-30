//! Opens screens in tests, without a window: with a store in memory and a tutor
//! whose answers come from the test. For tests only.

use std::{path::Path, sync::Arc, time::Duration};

use gpui::{App, Pixels, Size, Window};
use keating_contracts::message::Message;
use keating_kit::studio::{Stage, Studio};
use keating_store::fake::Memory;
use keating_tutor::answers::{Answers, Boxed, Live, Step};
use tokio::runtime::Runtime;

use crate::{Place, Screen, Shell, shell};

/// The app of a test, with its own empty data folder.
pub struct Theatre {
    pub studio: Studio,
    pub memory: Arc<Memory>,
    folder: tempfile::TempDir,
    runtime: Runtime,
}

impl Theatre {
    /// Prepares the app. `answers` is the tutor: [`Script`] reads its answers from a list.
    pub fn new(answers: impl Answers + 'static, screens: &'static [Screen]) -> Self {
        let folder = tempfile::tempdir().expect("a folder for the test");
        let theatre = Self {
            studio: Studio::new(),
            memory: Arc::new(Memory::default()),
            folder,
            runtime: Runtime::new().expect("a runtime for the test"),
        };
        theatre.start(Arc::new(answers), screens)
    }

    fn start(mut self, answers: Arc<dyn Answers>, screens: &'static [Screen]) -> Self {
        let handle = self.runtime.handle().clone();
        let _guard = handle.enter();
        let store = self.memory.store(self.folder.path());
        self.runtime.block_on(store.ready()).expect("the store in memory opens");
        let runtime = handle.clone();
        self.studio.cx.update(move |cx| crate::init(store, answers, screens, runtime, cx));
        drop(_guard);
        self
    }

    /// Closes the app and starts it again on the same folder, as on the next day.
    pub fn restart(self, answers: impl Answers + 'static, screens: &'static [Screen]) -> Self {
        let Self { studio, memory, folder, runtime } = self;
        drop(studio);
        Self { studio: Studio::new(), memory, folder, runtime }.start(Arc::new(answers), screens)
    }

    /// Runs something that waits for the disk or the network, such as a server that the test brings.
    pub fn run<T>(&self, work: impl Future<Output = T>) -> T {
        self.runtime.block_on(work)
    }

    pub fn folder(&self) -> &Path {
        self.folder.path()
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
}

/// A tutor that gives these answers one after the other, word by word.
pub struct Script(pub Vec<String>);

impl Answers for Script {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        Box::pin(async move {
            use keating_contracts::message::Role;
            use keating_tutor::answer::Change;
            let turn = step.messages.iter().filter(|message| message.role() == Role::Assistant).count();
            let text = self.0.get(turn).map_or("I have nothing more to say.", String::as_str);
            let mut message = Message::answer(&step.model, crate::now());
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
        })
    }
}
