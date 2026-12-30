//! An open paper: its name, the ways to work with it, and Keating beside it.

use std::sync::Arc;

use gpui::{App, Context, Entity, IntoElement, Render, Window, div, prelude::*};
use keating_contracts::paper::OWN;
use keating_frame::everywhere;
use keating_kit::{Glyph, app_bar, choice, tabs};

use crate::{
    about::About,
    desk::{Desk, View, Wish},
    paper::Paper,
    screen::back,
};

pub(crate) struct Workspace {
    desk: Entity<Desk>,
    view: View,
    about: Entity<About>,
}

impl Workspace {
    pub(crate) fn new(desk: Entity<Desk>, lesson: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        _ = lesson;
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&desk, window, Self::hear).detach();
        let state = desk.read(cx);
        // They have been in the text before, so they go back to it.
        let begun =
            state.opened.has_begun() || state.opened.place().is_some_and(|place| place.page > 1 || place.block > 3);
        let view = if begun || state.paper.key == OWN { View::Read } else { View::About };
        Self { about: cx.new(|cx| About::new(desk.clone(), window, cx)), desk, view }
    }

    pub(crate) fn paper(&self, cx: &App) -> Arc<Paper> {
        self.desk.read(cx).paper.clone()
    }

    /// Opens a lesson about this paper beside it.
    pub(crate) fn open_lesson(&mut self, lesson: &str, window: &mut Window, cx: &mut Context<Self>) {
        _ = (lesson, window, cx);
    }

    fn hear(&mut self, _: &Entity<Desk>, wish: &Wish, _: &mut Window, cx: &mut Context<Self>) {
        match wish {
            Wish::Show(view) => self.view = *view,
            _ => self.view = View::Read,
        }
        cx.notify();
    }
}

impl Render for Workspace {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let desk = self.desk.read(cx);
        let paper = desk.paper.clone();
        let summary = desk.progress().summary(desk.now, Some(desk.questions()));
        let year = paper.year.map(|year| year.to_string());
        let licence = paper.licence.as_ref().map(|licence| licence.name.to_string());
        let facts = [Some(paper.short_byline.to_string()), year, licence].into_iter().flatten();
        let facts = facts.filter(|fact| !fact.is_empty()).collect::<Vec<_>>().join(" · ");
        let read = choice(View::Read, "Read").glyph(Glyph::Book);
        let check = choice(View::Check, "Check yourself").glyph(Glyph::Quiz);
        let choices = [
            choice(View::About, "About").glyph(Glyph::Doc),
            if summary.read > 0 { read.count(format!("{}/{}", summary.read, summary.sections)) } else { read },
            if summary.due > 0 { check.count(format!("{} due", summary.due)) } else { check },
        ];
        let view = cx.weak_entity();
        let choose = move |chosen, _: &mut Window, cx: &mut App| {
            view.update(cx, |workspace, cx| {
                workspace.view = chosen;
                cx.notify();
            })
            .ok();
        };
        let page = match self.view {
            View::About => self.about.clone().into_any_element(),
            _ => div().into_any_element(),
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar(paper.title.clone()).subtitle(facts).start(back()).child(everywhere(cx)))
            .child(tabs("paper-views", "Ways to work with this paper", choices, self.view, choose))
            .child(div().flex_1().min_h_0().child(page))
    }
}
