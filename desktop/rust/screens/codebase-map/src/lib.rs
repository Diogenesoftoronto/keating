//! What is drawn of a codebase: its map, films about it, and its changes. Each is a view of the codebases screen, which
//! gets them from [`VIEWS`]; what they show is worked out by the reader (`desktop/contract/reader`).

mod beside;
mod film;
mod map;
mod paint;

use gpui::AppContext as _;
use keating_kit::Glyph;
use keating_screen_codebases::View;

/// Hand these to `keating_screen_codebases::bring` before a codebase opens.
pub static VIEWS: &[View] = &[
    View {
        path: "films",
        name: "Films",
        glyph: Glyph::Video,
        shows: &["film"],
        count: |_| None,
        open: |study, window, cx| cx.new(|cx| film::FilmsPage::new(study, window, cx)).into(),
    },
    View {
        path: "map",
        name: "Map",
        glyph: Glyph::Shapes,
        shows: &["map", "part"],
        count: |_| None,
        open: |study, window, cx| cx.new(|cx| map::MapPage::new(study, window, cx)).into(),
    },
];
