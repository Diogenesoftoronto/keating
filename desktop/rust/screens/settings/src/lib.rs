//! Everything a learner can choose, in one place that can be searched.
//!
//! [`groups`] names every section, and [`rows`] every single setting. A place names either of them, as in the web
//! app: `Place::new("settings", "models.providers")` opens a section, `Place::new("settings", "text-size")` leads to
//! one setting. Each section is a view of its own.

mod account;
mod developer;
pub mod first_start;
mod getting_around;
pub mod groups;
mod health;
mod interface;
mod jobs;
mod memory;
mod offline;
mod own_models;
mod parts;
mod picker;
mod privacy;
mod profile;
mod providers;
mod reading;
mod rows;
mod screen;
mod servers;
mod teaching;
mod web_search;
mod your_data;
mod zoom;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use first_start::WELCOME;
pub use screen::SettingsScreen;

pub const SCREEN: Screen = Screen {
    path: "settings",
    name: "Settings",
    glyph: Glyph::Gear,
    keys: Some("secondary-,"),
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        cx.new(|cx| SettingsScreen::new(&detail, window, cx)).into()
    },
};
