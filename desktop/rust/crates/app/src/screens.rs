//! Every screen of the app, in the order of the menu. The first one opens at the start.

use keating_frame::Screen;

pub static SCREENS: &[Screen] = &[
    keating_screen_lesson::SCREEN,
    keating_screen_review::SCREEN,
    keating_screen_codebases::SCREEN,
    keating_screen_papers::SCREEN,
    keating_screen_progress::SCREEN,
    keating_screen_courses::SCREEN,
    keating_screen_arcade::SCREEN,
    keating_screen_settings::SCREEN,
];

/// Gives the screens what other crates add to them. Call it before the first window.
pub fn furnish() {
    keating_screen_codebases::bring(keating_screen_codebase_map::VIEWS);
    keating_screen_codebases::bring(keating_screen_codebase_course::VIEWS);
}
