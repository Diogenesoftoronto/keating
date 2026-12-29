//! Keating's look and its controls, drawn natively.

pub mod fonts;
pub mod look;
mod toolkit;

pub use gpui;
pub use look::{ActiveLook, Choices, Colours, Look, Scheme, TextScale};
pub use toolkit::set_look;

use gpui::App;

/// Prepares the toolkit, the typefaces and the look. Call it once, before the first window.
pub fn init(choices: Choices, cx: &mut App) {
    gpui::init(cx);
    cx.text_system().add_fonts(fonts::all()).expect("the app's own typefaces can be read");
    set_look(choices, cx);
}
