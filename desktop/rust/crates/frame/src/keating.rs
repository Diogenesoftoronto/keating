//! What the whole app has in common.

use std::{
    rc::Rc,
    sync::{Arc, Mutex, PoisonError},
};

use gpui::{App, AppContext as _, Entity, Global, Task, TaskExt as _, WeakEntity};
use keating_contracts::model::Model;
use keating_core::{
    offline::{Offline, OfflineStatus},
    workspace::Workspace,
};
use keating_store::Store;
use keating_tutor::{answers::Answers, models::News, notorganic::Account, offline::WithOffline, search::Search};
use tokio::{runtime::Handle, task::JoinHandle};

use crate::{Browser, Connected, Lessons, Screen, Shell, keys};

pub struct Keating {
    /// Everything the learner has.
    pub store: Store,
    /// Where the tutor's answers come from.
    pub answers: Arc<dyn Answers>,
    pub search: Option<Arc<dyn Search>>,
    pub account: Option<Account>,
    pub workspace: Option<Arc<Workspace>>,
    pub(crate) news: Option<Arc<News>>,
    pub(crate) offline: Option<Offline>,
    /// The tutors on this computer, as they were seen the last time.
    pub(crate) tutors: Option<Vec<(Model, OfflineStatus)>>,
    /// Looks at them while one is downloaded.
    pub(crate) looking: Option<Task<()>>,
    pub(crate) browser: Browser,
    /// The lessons that are open, also while another screen is shown.
    pub lessons: Entity<Lessons>,
    /// Who the learner can ask. Nothing until it has been read.
    pub connected: Option<Connected>,
    /// How often it was read. Two readings can overlap, and only the later one counts.
    pub(crate) readings: usize,
    /// Asks those for their models who have to be asked.
    pub(crate) asking: Option<Task<()>>,
    /// Every screen of the app, in the order of the menu.
    pub screens: &'static [Screen],
    pub(crate) runtime: Handle,
    pub(crate) shell: WeakEntity<Shell>,
}

/// Those who do for the app what it cannot do itself.
pub struct Services {
    pub answers: Arc<dyn Answers>,
    /// Searches the web for the tutor.
    pub search: Option<Arc<dyn Search>>,
    /// The learner's account at Not Organic.
    pub account: Option<Account>,
    /// The folder in which the tutor reads and writes files and runs programs.
    pub workspace: Option<Arc<Workspace>>,
    /// Knows which models are new.
    pub news: Option<Arc<News>>,
    /// The tutors that run on this computer.
    pub offline: Option<Offline>,
    /// Shows a page of the web to the learner.
    pub browser: Browser,
}

impl Services {
    /// A tutor who answers, and nothing else.
    pub fn only(answers: Arc<dyn Answers>) -> Self {
        let browser = Rc::new(|page: &str, cx: &mut App| cx.open_url(page));
        Self { answers, search: None, account: None, workspace: None, news: None, offline: None, browser }
    }
}

impl Global for Keating {}

/// How any part of the app gets at it: `cx.keating()`.
pub trait ActiveKeating {
    fn keating(&self) -> &Keating;
}

impl ActiveKeating for App {
    fn keating(&self) -> &Keating {
        self.global()
    }
}

/// What is still being written when the window is gone. The program waits for it before it ends.
#[derive(Clone, Default)]
pub struct LastThings(Arc<Mutex<Vec<JoinHandle<()>>>>);

impl LastThings {
    pub async fn done(&self) {
        let last = std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner));
        for one in last {
            one.await.ok();
        }
    }
}

/// Puts the parts together. Call it once, after `keating_kit::init` and before the first window.
pub fn init(store: Store, services: Services, screens: &'static [Screen], runtime: Handle, cx: &mut App) -> LastThings {
    let Services { answers, search, account, workspace, news, offline, browser } = services;
    let answers = match &offline {
        Some(offline) => Arc::new(WithOffline::new(offline.clone(), answers)) as Arc<dyn Answers>,
        None => answers,
    };
    let lessons = cx.new(|_| Lessons::default());
    let shell = WeakEntity::new_invalid();
    cx.set_global(Keating {
        store,
        answers,
        search,
        account,
        workspace,
        news,
        offline,
        tutors: None,
        looking: None,
        browser,
        lessons,
        connected: None,
        readings: 0,
        asking: None,
        screens,
        runtime,
        shell,
    });
    let last = LastThings::default();
    let things = last.clone();
    cx.on_app_quit(move |cx| {
        // The toolkit waits for a moment only. This may take longer when the disk is slow.
        let leaving = cx.keating().runtime.spawn(Lessons::leave_all(cx));
        things.0.lock().unwrap_or_else(PoisonError::into_inner).push(leaving);
        Task::ready(())
    })
    .detach();
    crate::look::follow_settings(cx);
    crate::pictures::init(cx);
    crate::shell::bind_keys(cx);
    crate::offline::look(cx);
    keys::refresh(cx).detach_and_log_err(cx);
    last
}
