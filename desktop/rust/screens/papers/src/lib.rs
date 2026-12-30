//! Papers: an open index of them, any other by its link or from a file, and a
//! place to read one, mark it, answer questions that its own words settle, and
//! ask about it.
//!
//! What a paper is and says comes from the program in `desktop/contract/reader`,
//! which has the rules of the web app. What the learner does with it is a record
//! in their store, with the rules of `keating_contracts::paper`. Whatever a
//! paper says was written by strangers: it is shown and quoted, never followed.

mod about;
mod aside;
mod check;
mod desk;
mod gallery;
mod open;
mod opening;
mod paper;
mod parts;
mod pictures;
mod printer;
mod read;
mod round;
mod rows;
mod screen;
mod set;
mod tutor;
mod workspace;

use gpui::{AnyView, App, BorrowAppContext as _, Global, Window, prelude::*};
use keating_core::{
    environment,
    folders::{DataFolder, Resources},
    reader::Reader,
};
use keating_frame::{Screen, place};
use keating_kit::Glyph;

const PATH: &str = "papers";

/// `Place::new("papers", "arxiv/2201.11903")` opens a paper by the address that it has in the web app after `/papers/`.
pub const SCREEN: Screen = Screen { path: PATH, name: "Papers", glyph: Glyph::Doc, keys: Some("secondary-4"), open };

fn open(detail: &str, window: &mut Window, cx: &mut App) -> AnyView {
    match place::split(detail) {
        ("", _) => cx.new(|cx| gallery::Gallery::new(window, cx)).into(),
        (address, lesson) => screen::open(address, lesson, window, cx).into(),
    }
}

/// What the screen has besides what all screens share.
struct Papers {
    reader: Reader,
    /// The address of a strange site that the learner has just said to ask.
    allowed: Option<String>,
}

impl Global for Papers {}

/// Says where the program is that reads papers, and where their files are kept. Call it once, after
/// `keating_frame::init`.
pub fn init(resources: &Resources, data: &DataFolder, cx: &mut App) {
    cx.set_global(Papers { reader: Reader::new(resources, data, &environment::own()), allowed: None });
}

fn reader(cx: &App) -> Reader {
    cx.global::<Papers>().reader.clone()
}

/// The learner has said that this address may be fetched.
fn allow(paper: &str, cx: &mut App) {
    cx.update_global(|papers: &mut Papers, _| papers.allowed = Some(paper.to_owned()));
}
