//! What the whole app has in common.

use std::sync::Arc;

use gpui::{App, AppContext as _, Entity, Global, TaskExt as _, WeakEntity};
use keating_store::Store;
use keating_tutor::answers::Answers;
use tokio::runtime::Handle;

use crate::{Connected, Lessons, Screen, Shell, keys};

pub struct Keating {
    /// Everything the learner has.
    pub store: Store,
    /// Where the tutor's answers come from.
    pub answers: Arc<dyn Answers>,
    /// The lessons that are open, also while another screen is shown.
    pub lessons: Entity<Lessons>,
    /// Who the learner can ask. Nothing until it has been read.
    pub connected: Option<Connected>,
    /// Every screen of the app, in the order of the menu.
    pub screens: &'static [Screen],
    pub(crate) runtime: Handle,
    pub(crate) shell: WeakEntity<Shell>,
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

/// Puts the parts together. Call it once, after `keating_kit::init` and before the first window.
pub fn init(store: Store, answers: Arc<dyn Answers>, screens: &'static [Screen], runtime: Handle, cx: &mut App) {
    let lessons = cx.new(|_| Lessons::default());
    let shell = WeakEntity::new_invalid();
    cx.set_global(Keating { store, answers, lessons, connected: None, screens, runtime, shell });
    cx.on_app_quit(Lessons::leave_all).detach();
    crate::look::follow_settings(cx);
    crate::shell::bind_keys(cx);
    keys::refresh(cx).detach_and_log_err(cx);
}
