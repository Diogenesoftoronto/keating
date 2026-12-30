//! The cards that the learner marked to keep. The web app has the same setting: a list of the cards' names.

use gpui::{App, Task};

use crate::{ActiveKeating as _, Saved, work};

const BOOKMARKS: &str = "keating:card-bookmarks";

/// The names of the marked cards.
pub fn all(cx: &App) -> Vec<String> {
    cx.keating().store.settings().get(BOOKMARKS).unwrap_or_default()
}

/// Marks a card, or takes the mark away.
pub fn toggle(card: &str, cx: &App) -> Task<Saved> {
    let mut marked = all(cx);
    match marked.iter().position(|known| known == card) {
        Some(place) => {
            marked.remove(place);
        }
        None => marked.push(card.to_owned()),
    }
    work(cx.keating().store.settings().set(BOOKMARKS, &marked), cx)
}
