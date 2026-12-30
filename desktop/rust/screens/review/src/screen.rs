//! The frame around the pages of this screen.

use gpui::{AnyView, App, Context, IntoElement, Render, Window, div, prelude::*};
use keating_frame::{Place, go};

use crate::{ROUND, SCREEN, desk::Desk, round::RoundView, today::Today};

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
