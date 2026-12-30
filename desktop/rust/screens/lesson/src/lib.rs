//! The first screen of the app: a lesson, and the list of all lessons beside it.

mod first_run;
mod list;
mod screen;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use screen::LessonScreen;

/// Its place names a lesson; without a name it opens the last one.
pub const SCREEN: Screen = Screen {
    path: "lesson",
    name: "Lesson",
    glyph: Glyph::Message,
    keys: Some("secondary-1"),
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        cx.new(|cx| LessonScreen::new(&detail, window, cx)).into()
    },
};

/// The detail of a [`keating_frame::Place`] that begins a new lesson.
pub const NEW: &str = "new";
