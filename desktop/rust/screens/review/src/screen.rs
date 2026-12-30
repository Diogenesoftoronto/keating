//! The frame around the pages of this screen.

use gpui::{AnyView, App, Context, IntoElement, Render, Window, div, prelude::*};
use keating_frame::{Place, go};

use crate::{
    ASSIGNMENT, CHECK, DECK, DECKS, GOALS, PLAN, ROUND, SCREEN, assignment::AssignmentView, check::CheckView,
    deck::DeckView, decks::Decks, desk::Desk, goals::Goals, plan::PlanPage, round::RoundView, today::Today,
};

pub struct ReviewScreen {
    page: AnyView,
}

impl ReviewScreen {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let desk = Desk::shared(cx);
        let page = match detail.split_once('/').unwrap_or((detail, "")) {
            (ROUND, deck) => {
                let deck = (!deck.is_empty()).then(|| deck.to_owned());
                cx.new(|cx| RoundView::new(desk, deck, window, cx)).into()
            }
            (DECKS, _) => cx.new(|cx| Decks::new(desk, window, cx)).into(),
            (DECK, id) => {
                let id = id.to_owned();
                cx.new(|cx| DeckView::new(desk, id, window, cx)).into()
            }
            (ASSIGNMENT, key) => {
                let key = key.to_owned();
                cx.new(|cx| AssignmentView::new(desk, key, window, cx)).into()
            }
            (CHECK, id) => {
                let id = id.to_owned();
                cx.new(|cx| CheckView::new(desk, id, window, cx)).into()
            }
            (GOALS, _) => cx.new(|cx| Goals::new(desk, cx)).into(),
            (PLAN, id) => {
                let id = id.to_owned();
                cx.new(|cx| PlanPage::new(desk, id, window, cx)).into()
            }
            _ => cx.new(|cx| Today::new(desk, window, cx)).into(),
        };
        Self { page }
    }
}

impl Render for ReviewScreen {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().child(self.page.clone())
    }
}

/// Leads to a page of this screen.
pub fn show(detail: impl Into<gpui::SharedString>, window: &mut Window, cx: &mut App) {
    go(Place::new(SCREEN.path, detail), window, cx);
}
