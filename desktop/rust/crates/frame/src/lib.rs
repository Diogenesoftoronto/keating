//! What every screen of Keating's desktop app shares: the learner's store, the
//! open lessons, and the way from place to place.
//!
//! ## A new screen
//!
//! A screen is a crate in `screens`. It has an ordinary GPUI view and one constant:
//!
//! ```ignore
//! pub const SCREEN: Screen = Screen {
//!     path: "library",
//!     name: "Library",
//!     glyph: Glyph::Book,
//!     keys: Some("secondary-l"),
//!     open: |detail, window, cx| cx.new(|cx| Library::new(detail, window, cx)).into(),
//! };
//! ```
//!
//! The app knows it after one line in `crates/app/src/screens.rs`. From there on
//! `go(Place::new("library", id), window, cx)` leads to it. It reads and writes through
//! `cx.keating().store`, waits with [`work`], and draws with `keating_kit`.
//! `keating_frame::stage` opens it in a test, without a window.

pub mod bookmarks;
mod browse;
mod chosen;
mod clock;
mod exercise;
pub mod files;
mod keating;
pub mod keys;
mod lesson;
mod look;
pub mod models;
pub mod offline;
pub mod pages;
pub mod pictures;
pub mod place;
pub mod plans;
mod reply;
mod row;
mod shell;
#[cfg(feature = "driver")]
pub mod stage;
mod subject;
mod work;

pub use browse::{Browser, browse, can_browse};
pub use chosen::{AGES, LANGUAGES, change_profile, change_ui_settings, clear_profile, profile, ui_settings};
pub use clock::{day_and_time, day_or_time, due, local, now};
pub use exercise::{Exercise, ExerciseEvent};
pub use keating::{ActiveKeating, Keating, LastThings, Services, init};
pub use keating_contracts::profile::PROFILE;
pub use keys::Connected;
pub use lesson::{Draft, Lesson, LessonEvent, Lessons, Mood, sentence};
pub use look::Theme;
pub use place::{Place, Screen, go, go_back, leave, stay};
pub use reply::{Reply, Shown, ToolUse};
pub use row::{Deed, Row, Said};
pub use shell::{Back, CloseWindow, Larger, Open, Quit, Shell, Smaller, UsualSize, everywhere, shell};
pub use subject::{Citations, Subject};
pub use work::{work, work_to_the_end};

/// Whether something was saved, and if not, why.
pub type Saved = keating_core::failure::Result<()>;
