//! The frame around the pages of this screen.

use gpui::{AnyView, App, Context, IntoElement, Render, Window, div, prelude::*};
use keating_frame::{Place, go, place};

use crate::{NEW, SCREEN, desk::Desk, list::CourseList, planning::Planning, workspace::Workspace};

pub struct CoursesScreen {
    page: AnyView,
}

impl CoursesScreen {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let desk = Desk::shared(cx);
        let (page, lesson) = place::split(detail);
        let page = match page {
            NEW => cx.new(|cx| Planning::new(desk, lesson, window, cx)).into(),
            "" => cx.new(|cx| CourseList::new(desk, window, cx)).into(),
            _ => Workspace::open(&desk, detail, window, cx).into(),
        };
        Self { page }
    }
}

impl Render for CoursesScreen {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().child(self.page.clone())
    }
}

/// Leads to a page of this screen.
pub fn show(detail: impl Into<gpui::SharedString>, window: &mut Window, cx: &mut App) {
    go(Place::new(SCREEN.path, detail), window, cx);
}
