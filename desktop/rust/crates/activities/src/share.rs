//! Showing the tutor what a learner made or found, and what became of that.

use gpui::{AnyElement, App, Role, prelude::*};
use keating_contracts::activity::Deed;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, button::Button, named, rem};

use crate::{Act, Known, aloud::aloud_if};

pub(crate) struct Sharing {
    node: String,
    /// Tells a share of this part from other deeds.
    is_share: fn(&Deed) -> bool,
    /// What the tutor has, maybe since another day.
    last: Option<Deed>,
    state: State,
}

/// What became of the last share from here.
#[derive(PartialEq)]
enum State {
    /// Nothing was shared since the last change.
    Not,
    /// Nobody has kept it yet.
    Waiting(Box<Deed>),
    Refused,
    Sent,
}

/// What stands in the foot of a part.
pub(crate) struct Words {
    /// What the button does.
    pub before: &'static str,
    pub sent: &'static str,
    /// The tutor has it, and maybe since another day.
    pub there: &'static str,
    pub refused: &'static str,
    /// The button, before and after.
    pub share: &'static str,
    pub shared: &'static str,
}

impl Sharing {
    pub fn new(node: &str, is_share: fn(&Deed) -> bool, known: &Known) -> Self {
        let mut sharing = Self { node: node.to_owned(), is_share, last: None, state: State::Not };
        sharing.show(known);
        sharing
    }

    /// Brings it up to date with what is saved.
    pub fn show(&mut self, known: &Known) {
        let receipt = known.work.done(&self.node, self.is_share);
        self.last = receipt.map(|receipt| receipt.action.deed.clone());
        if let State::Waiting(deed) = &self.state {
            self.state = if self.last.as_ref() == Some(&**deed) { State::Sent } else { State::Refused };
        }
    }

    /// The learner went on, so there may be something new to share.
    pub fn reopen(&mut self) {
        self.state = State::Not;
    }

    pub fn send(&mut self, deed: Deed, sentence: String) -> Act {
        self.state = State::Waiting(Box::new(deed.clone()));
        Act { node: self.node.clone(), deed, sentence }
    }

    /// Whether the tutor has just this.
    pub fn is_there(&self, is_this: impl FnOnce(&Deed) -> bool) -> bool {
        self.last.as_ref().is_some_and(is_this)
    }

    /// How it stands, for the foot. It takes the room that the button leaves.
    pub fn standing(&self, is_there: bool, words: &Words, cx: &App) -> AnyElement {
        let standing = match self.state {
            State::Refused => words.refused,
            State::Sent => words.sent,
            _ if is_there => words.there,
            _ if self.last.is_some() => "Changed since you last shared.",
            _ => words.before,
        };
        let element = named(standing, Role::Status, standing)
            .flex_1()
            .min_w(rem(8.0))
            .mono(0.5, cx)
            .text_color(cx.colours().ink_soft)
            .child(standing);
        // What the learner did on another day is no news.
        aloud_if(matches!(self.state, State::Refused | State::Sent), element)
    }

    /// The button that shares, without what it does.
    pub fn button(&self, is_there: bool, is_open: bool, words: &Words) -> Button {
        let is_waiting = matches!(self.state, State::Waiting(_));
        let (label, glyph) = if is_there { (words.shared, Glyph::Check) } else { (words.share, Glyph::Send) };
        button("share", label).small().primary().glyph(glyph).disabled(!is_open || is_there || is_waiting)
    }
}
