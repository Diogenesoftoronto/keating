//! Where the learner can be, and how they get there.

use gpui::{AnyView, App, SharedString, Window};
use keating_kit::Glyph;

use crate::ActiveKeating as _;

/// A screen and what it shows, like the address of a page: `Place::new("lesson", id)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub screen: SharedString,
    /// Which lesson, which part of the settings. Empty for the screen's own choice.
    pub detail: SharedString,
}

impl Place {
    pub fn new(screen: impl Into<SharedString>, detail: impl Into<SharedString>) -> Self {
        Self { screen: screen.into(), detail: detail.into() }
    }

    /// A screen as it opens by itself.
    pub fn at(screen: impl Into<SharedString>) -> Self {
        Self::new(screen, "")
    }
}

/// What the app knows of a screen. The screen is an ordinary GPUI view that fills the window.
#[derive(Clone, Copy)]
pub struct Screen {
    /// Its name in a [`Place`].
    pub path: &'static str,
    /// Its name for the learner, in the menu.
    pub name: &'static str,
    pub glyph: Glyph,
    /// The keys that open it from anywhere, as GPUI writes them: `secondary-,` is Ctrl or Command with a comma.
    pub keys: Option<&'static str>,
    /// Makes the view. It is made anew each time the learner comes here; what must
    /// outlive that belongs into the store, or into [`crate::Lessons`].
    pub open: fn(detail: &str, window: &mut Window, cx: &mut App) -> AnyView,
}

/// Takes the learner to a place.
pub fn go(place: Place, window: &mut Window, cx: &mut App) {
    if let Some(shell) = cx.keating().shell.upgrade() {
        // The caller may be the screen that is about to be replaced.
        window.defer(cx, move |window, cx| shell.update(cx, |shell, cx| shell.go(place, window, cx)));
    }
}

/// Takes the learner back to where they were before.
pub fn go_back(window: &mut Window, cx: &mut App) {
    if let Some(shell) = cx.keating().shell.upgrade() {
        window.defer(cx, move |window, cx| shell.update(cx, |shell, cx| shell.go_back(window, cx)));
    }
}

/// Says what the screen shows now, when it went on by itself. The way back then leads there.
pub fn stay(detail: impl Into<SharedString>, cx: &mut App) {
    if let Some(shell) = cx.keating().shell.upgrade() {
        let detail = detail.into();
        // The caller may be drawn by the shell just now.
        cx.defer(move |cx| shell.update(cx, |shell, _| shell.stay(detail)));
    }
}
