//! The frame around the pages of this screen.

use gpui::{AnyView, App, Context, IntoElement, Render, SharedString, Window, div, prelude::*};
use keating_frame::{Place, go};

use crate::{
    RESULTS, SCREEN, TEACHING, activity::Activity, desk::Desk, results::Results, run::RunPage, teaching::Teaching,
    topic::TopicPage,
};

pub struct ProgressScreen {
    page: AnyView,
}

impl ProgressScreen {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let desk = Desk::shared(cx);
        let page = match detail.split_once('/').unwrap_or((detail, "")) {
            (RESULTS, "") => cx.new(|cx| Results::new(desk, window, cx)).into(),
            (RESULTS, key) => {
                let key = key.to_owned();
                cx.new(|cx| TopicPage::new(desk, key, cx)).into()
            }
            (TEACHING, "") => cx.new(|cx| Teaching::new(desk, cx)).into(),
            (TEACHING, id) => {
                let id = id.to_owned();
                cx.new(|cx| RunPage::new(desk, id, cx)).into()
            }
            _ => cx.new(|cx| Activity::new(desk, cx)).into(),
        };
        Self { page }
    }
}

impl Render for ProgressScreen {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().child(self.page.clone())
    }
}

/// Leads to a page of this screen.
pub fn show(detail: impl Into<SharedString>, window: &mut Window, cx: &mut App) {
    go(Place::new(SCREEN.path, detail), window, cx);
}
