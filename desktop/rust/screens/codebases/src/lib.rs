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
//! GPUI view that is made with it, and one line in the list that the app gives to [`set_views`]:
//!
//! ```ignore
//! View {
//!     path: "map",
//!     name: "Map",
//!     glyph: Glyph::Shapes,
//!     shows: &["part"],
//!     count: |_| None,
//!     open: |study, window, cx| cx.new(|cx| Map::new(study, window, cx)).into(),
//! }
//! ```
//!
//! From there on it is in the row above the page, the reader writes links to it, and every [`Address`] whose scheme is
//! in `shows` leads there. Pages that the reader writes are drawn with [`blocks::blocks`], and [`panes`] puts a list
//! and a margin beside them.

pub mod address;
mod ask;
pub mod blocks;
pub mod code;
pub mod data;
mod dress;
mod files;
mod finder;
mod inline;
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

use std::sync::OnceLock;

use gpui::{AnyView, App, AppContext as _, Entity, SharedString, Window};
use keating_frame::Screen;
use keating_kit::Glyph;

pub use address::Address;
pub use screen::Codebases;
pub use study::{Go, Remark, Study, StudyEvent};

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

/// What it is, how it came to be this way, and where to begin.
pub const OVERVIEW: View = View {
    path: "overview",
    name: "Overview",
    glyph: Glyph::Book,
    shows: &["at"],
    count: |_| None,
    open: |study, window, cx| cx.new(|cx| overview::OverviewPage::new(study, window, cx)).into(),
};

/// The code itself, with what is known about each file.
pub const FILES: View = View {
    path: "files",
    name: "Files",
    glyph: Glyph::Folder,
    // A map of the parts, further up in the list, would show `part`.
    shows: &["code", "part"],
    count: |_| None,
    open: |study, window, cx| cx.new(|cx| files::FilesPage::new(study, window, cx)).into(),
};

static CHOSEN: OnceLock<&'static [View]> = OnceLock::new();

/// Says which views a codebase has, in the order of the row. The first one opens at the start. Some of them come from
/// crates that need this one, so the program names them all, before its first window. Called again, this does nothing.
pub fn set_views(views: &'static [View]) {
    CHOSEN.set(views).ok();
}

/// Every view of a codebase, in the order of the row.
pub fn views() -> &'static [View] {
    CHOSEN.get().copied().unwrap_or(&[OVERVIEW, FILES])
}
