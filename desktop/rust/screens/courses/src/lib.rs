//! Courses: what is being learned and taught, working in one, and building one.

mod asks;
mod assembler;
mod card;
mod desk;
mod exhibit;
mod form;
mod hand;
mod list;
mod outline;
mod palette;
mod paper;
mod parts;
mod planning;
mod rail;
mod reading;
mod review;
mod screen;
mod source;
mod step;
mod workspace;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use screen::CoursesScreen;

/// Its place names a page: nothing for all courses, `new` for planning one with Keating, or the id of a course with a
/// page of it behind: `read/` and the id of a lesson, or `review`.
pub const SCREEN: Screen = Screen {
    path: "courses",
    name: "Courses",
    glyph: Glyph::Layers,
    keys: Some("secondary-6"),
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        cx.new(|cx| CoursesScreen::new(&detail, window, cx)).into()
    },
};

/// Planning a course with Keating. No course has an id this short.
pub const NEW: &str = "new";
