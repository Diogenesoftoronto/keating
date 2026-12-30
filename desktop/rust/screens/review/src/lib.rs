//! Coming up: what returns to the learner, on the day it should, and a round
//! through the cards that are due, and what matters most to the learner.

mod assignment;
mod assignments;
mod attached;
mod behind;
mod board;
mod bookmarks;
mod card_text;
mod check;
mod deck;
mod decks;
mod desk;
mod dues;
mod editor;
mod edits;
mod facts;
mod goals;
mod package;
mod parts;
mod plan;
mod round;
mod screen;
mod talk;
mod today;
mod transfer;

use gpui::AppContext as _;
use keating_frame::Screen;
use keating_kit::Glyph;

pub use screen::ReviewScreen;
pub use transfer::{read as read_decks, take as keep_decks};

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

/// The work that a lesson gave the learner, with its key behind it.
pub const ASSIGNMENT: &str = "assignment";

/// A check that a lesson left open, with its id behind it.
pub const CHECK: &str = "check";

/// What the learner works towards, and their study plans.
pub const GOALS: &str = "goals";

/// One study plan, with the name of its document behind it.
pub const PLAN: &str = "plan";
