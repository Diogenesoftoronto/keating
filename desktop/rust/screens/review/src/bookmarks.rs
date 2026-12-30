//! The cards that the learner marked. It is the setting that the web app has.

use gpui::{App, Task};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, work};

const BOOKMARKS: &str = "keating:card-bookmarks";

/// The ids of the marked cards.
pub fn all(cx: &App) -> Vec<String> {
    cx.keating().store.settings().get(BOOKMARKS).unwrap_or_default()
}

/// Marks a card, or takes the mark away.
pub fn toggle(marked: &mut Vec<String>, card: &str, cx: &App) -> Task<Result<()>> {
    match marked.iter().position(|known| known == card) {
        Some(place) => {
            marked.remove(place);
        }
        None => marked.push(card.to_owned()),
    }
    work(cx.keating().store.settings().set(BOOKMARKS, marked), cx)
}
