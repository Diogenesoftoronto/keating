//! Coming up: what returns to the learner, on the day it should, and a round
//! through the cards that are due, and what matters most to the learner.

mod board;
mod bookmarks;
mod card_text;
mod deck;
mod decks;
mod desk;
mod editor;
mod edits;
mod facts;
mod package;
mod parts;
mod round;
mod screen;
mod today;
mod transfer;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use screen::ReviewScreen;

/// Its place names a page: nothing for what is coming up, or one of the details below.
pub const SCREEN: Screen = Screen {
    path: "review",
    name: "Coming up",
    glyph: Glyph::Calendar,
    keys: Some("secondary-2"),
    open: |detail, window, cx| {
        let detail = detail.to_owned();
        cx.new(|cx| ReviewScreen::new(&detail, window, cx)).into()
    },
};

/// A round through all cards that are due, or with `round/` and the id of a deck, through that deck's.
pub const ROUND: &str = "round";

/// All decks. With the id of one behind it, `deck/`, the cards of that deck.
pub const DECKS: &str = "decks";
pub const DECK: &str = "deck";
