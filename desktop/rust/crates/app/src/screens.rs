//! Every screen of the app, in the order of the menu. The first one opens at the start.

use keating_frame::Screen;

pub static SCREENS: &[Screen] = &[
    keating_screen_lesson::SCREEN,
    keating_screen_codebases::SCREEN,
    keating_screen_review::SCREEN,
    keating_screen_settings::SCREEN,
];

/// Hands the views of an open codebase that are crates of their own to its screen. Before the first one opens.
pub fn furnish() {
    keating_screen_codebases::bring(keating_screen_codebase_course::VIEWS);
}
