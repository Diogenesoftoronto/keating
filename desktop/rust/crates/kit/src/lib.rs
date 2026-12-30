//! Keating's look and its controls, drawn natively.

pub mod aloud;
pub mod assets;
pub mod button;
pub mod chart;
pub mod choice;
pub mod dress;
pub mod field;
pub mod fonts;
pub mod glyph;
pub mod look;
pub mod maths;
pub mod menu;
pub mod pattern;
pub mod picture;
pub mod plots;
pub mod prose;
pub mod sheet;
pub mod slider;
#[cfg(feature = "driver")]
pub mod studio;
pub mod surface;
pub mod tip;
mod toolkit;
pub mod viewport;
pub mod waiting;
pub mod words;

pub use aloud::AloudExt;
pub use assets::Assets;
pub use button::{button, icon_button};
pub use chart::ChartView;
pub use choice::{checkbox, chip, choice, door, doors, segmented, select, switch, tabs};
pub use dress::{Dress, page};
pub use field::{search_field, text_area, text_field};
pub use glyph::{Glyph, icon};
pub use gpui;
pub use look::{ActiveLook, Choices, Colours, Look, Scheme, TextScale, Typeface, rem};
pub use menu::{Entry, item, menu};
pub use picture::picture;
pub use plots::{amount, bar_list, calendar, chart_title, stack_bar, stat, timeline};
pub use prose::{exact_prose, one_line, prose, prose_state, set_prose, still_prose};
pub use sheet::{confirm, sheet};
pub use slider::slider;
pub use surface::{Status, alarm, app_bar, avatar, card, facts, key, meter, note, status_dot, sub_bar, warning};
pub use toolkit::set_look;
pub use viewport::Viewport;
pub use waiting::{empty, loading, loading_block};
pub use words::{Named, eyebrow, heading, headline, hint, named, question, words};

use gpui::App;

/// Prepares the toolkit, the typefaces and the look. Call it once, before the first window.
pub fn init(choices: Choices, cx: &mut App) {
    gpui::init(cx);
    cx.text_system().add_fonts(fonts::all()).expect("the app's own typefaces can be read");
    cx.set_global(picture::Album::default());
    set_look(choices, cx);
}
