//! Codebases: open a repository or a folder, read why it exists and how it came to be this way, look through its
//! files, and ask about it.
//!
//! What a repository means is worked out by the reader, a program of its own (`desktop/contract/reader`) with the
//! rules of the web app. This crate asks it and draws the answers.
//!
//! ## A new view
//!
//! A repository has one [`Study`]. It answers questions about the code (`ask`), holds what the learner did in the web
//! app's own JSON (`progress`, `did`), knows where they are (`here`), and goes elsewhere (`go`). A view is an ordinary
//! GPUI view that is made with it, and one [`View`]:
//!
//! ```ignore
//! View {
//!     path: "map",
//!     name: "Map",
//!     glyph: Glyph::Shapes,
//!     shows: &["map", "part"],
//!     count: |_| None,
//!     open: |study, window, cx| cx.new(|cx| Map::new(study, window, cx)).into(),
//! }
//! ```
//!
//! A view in this crate stands in `VIEWS`. A crate of its own hands its views to [`bring`], which the app and the tests
//! of that crate call before a codebase opens.
//!
//! From there on it is in the row above the page, the reader writes links to it, and every [`Address`] whose scheme is
//! in `shows` leads there. Pages that the reader writes are drawn with [`blocks::blocks`], and [`panes`] puts a list
//! and a margin beside them.

pub mod address;
mod ask;
pub mod blocks;
pub mod code;
pub mod data;
pub mod dress;
pub mod files;
mod finder;
pub mod inline;
mod opening;
mod overview;
pub mod panes;
pub mod reader;
mod screen;
mod shelf;
mod study;
mod timeline;
mod tree;
mod workspace;

use std::sync::{PoisonError, RwLock};

use gpui::{AnyView, App, AppContext as _, Entity, SharedString, Window};
use keating_frame::Screen;
use keating_kit::Glyph;

pub use address::Address;
pub use screen::Codebases;
pub use study::{Go, Remark, Standing, Study, StudyEvent};
pub use timeline::number;

/// Its place names a codebase by its link, or by `folder:` and a path. Without a name it is the first page.
pub const SCREEN: Screen = Screen {
    path: "code",
    name: "Codebases",
    glyph: Glyph::Code,
    keys: Some("secondary-3"),
    open: |detail, window, cx| cx.new(|cx| Codebases::new(detail, window, cx)).into(),
};

/// One way to learn a codebase.
pub struct View {
    /// Its name in an address: `view:files`.
    pub path: &'static str,
    /// Its name for the learner, in the row.
    pub name: &'static str,
    pub glyph: Glyph,
    /// The schemes of the addresses that it shows. When two views show the same, the first in the list does.
    pub shows: &'static [&'static str],
    /// A few letters behind its name, such as how much is due.
    pub count: fn(&Study) -> Option<SharedString>,
    /// Makes the view. It is made when the learner first goes there, and lives as long as the codebase is open. It
    /// reads [`Study::here`] and observes the study for where to go.
    pub open: fn(&Entity<Study>, &mut Window, &mut App) -> AnyView,
}

/// The order of the row, as on the web. The first one opens at the start.
const ORDER: [&str; 7] = ["overview", "course", "films", "map", "files", "practice", "changes"];

/// The views that other crates brought.
static BROUGHT: RwLock<Vec<&'static View>> = RwLock::new(Vec::new());

/// Adds the views of another crate to every codebase that opens from now on. One that is there already is not added
/// again.
pub fn bring(views: &'static [View]) {
    let mut brought = BROUGHT.write().unwrap_or_else(PoisonError::into_inner);
    for view in views {
        if !brought.iter().any(|one| one.path == view.path) {
            brought.push(view);
        }
    }
}

/// Every view of a codebase, in the order of the row.
pub fn views() -> Vec<&'static View> {
    let mut views: Vec<_> = VIEWS.iter().collect();
    views.extend(BROUGHT.read().unwrap_or_else(PoisonError::into_inner).iter());
    views.sort_by_key(|view| ORDER.iter().position(|path| *path == view.path).unwrap_or(ORDER.len()));
    views
}

/// The views of this crate.
static VIEWS: &[View] = &[
    View {
        path: "overview",
        name: "Overview",
        glyph: Glyph::Book,
        shows: &["at"],
        count: |_| None,
        open: |study, window, cx| cx.new(|cx| overview::OverviewPage::new(study, window, cx)).into(),
    },
    View {
        path: "files",
        name: "Files",
        glyph: Glyph::Folder,
        // A map of the parts, further up in the row, shows `part` when there is one.
        shows: &["code", "part"],
        count: |_| None,
        open: |study, window, cx| cx.new(|cx| files::FilesPage::new(study, window, cx)).into(),
    },
];
