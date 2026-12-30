//! Learning: what the learner did and what it cost, and what Keating keeps of it.

mod activity;
mod days;
mod desk;
mod parts;
mod results;
mod run;
mod said;
mod screen;
mod teaching;
mod time;
mod topic;
mod topics;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use screen::ProgressScreen;

/// Its place names a page: nothing for the activity, or one of the details below.
pub const SCREEN: Screen = Screen {
    path: "usage",
    name: "Learning",
    glyph: Glyph::Trend,
    keys: Some("secondary-5"),
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        cx.new(|cx| ProgressScreen::new(&detail, window, cx)).into()
    },
};

/// What the learner has shown, topic by topic. With the key of one behind it, `results/`, everything about that topic.
pub const RESULTS: &str = "results";

/// How the tutor tried to teach better. With the name of a run behind it, that one.
pub const TEACHING: &str = "teaching";
