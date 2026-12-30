//! An open paper: its name, the ways to work with it, and what the learner writes beside it.

use std::{rc::Rc, sync::Arc};

use gpui::{App, Context, Entity, FocusHandle, IntoElement, Render, Window, div, prelude::*, px};
use keating_contracts::paper::OWN;
use keating_frame::everywhere;
use keating_kit::{ActiveLook as _, Glyph, app_bar, button, choice, rem, sheet, tabs};
use serde_json::{Value, json};

use crate::{
    about::About,
    aside::{Aside, Tab},
    check::Check,
    desk::{Desk, View, Wish},
    paper::Paper,
    read::Read,
    round::Questions,
    screen::back,
    tutor::Tutor,
};

/// From this width on there is room for the paper and Keating side by side.
const BESIDE: f32 = 1_100.0;

pub(crate) struct Workspace {
    desk: Entity<Desk>,
    view: View,
    about: Entity<About>,
    read: Entity<Read>,
    check: Entity<Check>,
    aside: Entity<Aside>,
    tutor: Entity<Tutor>,
    round: Option<Entity<Questions>>,
    /// Whether the learner opened or closed what is beside the paper. Until then the width of the window decides.
    panel: Option<bool>,
    /// The button that opens it, which gets the keyboard back.
    toggle: FocusHandle,
}

impl Workspace {
    pub(crate) fn new(desk: Entity<Desk>, lesson: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&desk, window, Self::hear).detach();
        let state = desk.read(cx);
        // They have been in the text before, so they go back to it.
        let begun =
            state.opened.has_begun() || state.opened.place().is_some_and(|place| place.page > 1 || place.block > 3);
        let view = if begun || state.paper.key == OWN { View::Read } else { View::About };
        let workspace = cx.weak_entity();
        let sight =
            move |cx: &App| workspace.upgrade().map(|workspace| workspace.read(cx).sight(cx)).unwrap_or_default();
        // Whoever comes back to a chat about the paper finds it open.
        let (view, panel) = if lesson.is_some() { (View::Read, Some(true)) } else { (view, None) };
        let tutor = cx.new(|cx| Tutor::new(desk.clone(), lesson, Rc::new(sight), cx));
        Self {
            about: cx.new(|cx| About::new(desk.clone(), window, cx)),
            read: cx.new(|cx| Read::new(desk.clone(), window, cx)),
            check: cx.new(|cx| Check::new(desk.clone(), window, cx)),
            aside: cx.new(|cx| Aside::new(desk.clone(), tutor.clone(), window, cx)),
            round: None,
            tutor,
            panel,
            toggle: cx.focus_handle(),
            desk,
            view,
        }
    }

    pub(crate) fn paper(&self, cx: &App) -> Arc<Paper> {
        self.desk.read(cx).paper.clone()
    }

    /// Nothing more of what the learner does with this paper is kept.
    pub(crate) fn forget(&self, cx: &mut App) {
        self.desk.update(cx, |desk, _| desk.forget());
    }

    /// Opens a lesson about this paper beside it.
    pub(crate) fn open_lesson(&mut self, lesson: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.tutor.update(cx, |tutor, cx| tutor.open_lesson(lesson, window, cx));
        self.open_chat(window, cx);
    }

    /// What the learner has before them, in the words of the web app's `PaperSight`.
    fn sight(&self, cx: &App) -> Value {
        let read = self.read.read(cx);
        let (page, section) = read.at();
        let view = match self.view {
            View::About => "about",
            View::Read => "read",
            View::Check => "check",
        };
        let mut sight = json!({ "view": view, "page": page, "section": section });
        if let Some(picked) = read.picked() {
            sight["picked"] = picked.into();
        }
        let waiting = self.round.as_ref().and_then(|round| round.read(cx).waiting().cloned());
        if let Some(prompt) = waiting.and_then(|question| question.question["prompt"].as_str().map(str::to_owned)) {
            sight["question"] = prompt.into();
        }
        sight
    }

    fn open_chat(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.aside.update(cx, |aside, cx| {
            aside.tab = Tab::Chat;
            cx.notify();
        });
        self.open_aside(true, window, cx);
    }

    fn has_room(window: &Window, cx: &App) -> bool {
        window.viewport_size().width >= px(BESIDE) * cx.look().scale()
    }

    /// Questions start without help, which can still be asked for.
    fn is_aside_open(&self, window: &Window, cx: &App) -> bool {
        self.panel.unwrap_or_else(|| self.view == View::Read && self.round.is_none() && Self::has_room(window, cx))
    }

    fn show(&mut self, view: View, window: &Window, cx: &mut Context<Self>) {
        (self.view, self.round) = (view, None);
        self.tell_help(window, cx);
        cx.notify();
    }

    /// Notes whether something that explains the matter is on the screen, for the questions that wait.
    fn tell_help(&self, window: &Window, cx: &mut Context<Self>) {
        let is_seen = self.is_aside_open(window, cx) || (self.view == View::Read && self.round.is_none());
        self.desk.update(cx, |desk, _| desk.help.see(is_seen));
    }

    fn hear(&mut self, _: &Entity<Desk>, wish: &Wish, window: &mut Window, cx: &mut Context<Self>) {
        match wish.clone() {
            Wish::Show(view) => self.show(view, window, cx),
            Wish::GoTo { target, returns } => {
                let returns = returns && self.view == View::Read;
                self.read.update(cx, |read, cx| read.go_to(&target, returns, window, cx));
                self.uncover(window, cx);
            }
            Wish::Section(section) => {
                self.read.update(cx, |read, cx| read.go_to_section(section, window, cx));
                self.uncover(window, cx);
            }
            Wish::Practise(round) => {
                self.panel = None;
                self.round = None;
                // What is beside the paper closes before the first question comes, so it is no help with it.
                self.desk.update(cx, |desk, _| desk.help.see(false));
                self.round = Some(cx.new(|cx| Questions::new(self.desk.clone(), round, window, cx)));
                cx.notify();
            }
            Wish::EndRound => self.show(self.view, window, cx),
            Wish::Explain(picked) => {
                self.aside.update(cx, |aside, cx| aside.explain(picked, window, cx));
                self.open_aside(true, window, cx);
            }
            Wish::Saved => {
                if self.is_aside_open(window, cx) {
                    self.aside.update(cx, |aside, cx| {
                        aside.tab = Tab::Notes;
                        cx.notify();
                    });
                }
            }
            Wish::Ask(request) => {
                self.open_chat(window, cx);
                self.tutor.update(cx, |tutor, cx| tutor.ask(request, window, cx));
            }
            Wish::CloseAside => {
                self.open_aside(false, window, cx);
                window.focus(&self.toggle, cx);
            }
        }
    }

    /// Brings the text into view, from under whatever lies over it.
    fn uncover(&mut self, window: &Window, cx: &mut Context<Self>) {
        if !Self::has_room(window, cx) {
            self.panel = Some(false);
        }
        self.show(View::Read, window, cx);
    }

    fn open_aside(&mut self, is_open: bool, window: &Window, cx: &mut Context<Self>) {
        self.panel = Some(is_open);
        self.tell_help(window, cx);
        cx.notify();
    }
}

impl Render for Workspace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
        let choose = move |chosen, window: &mut Window, cx: &mut App| {
            view.update(cx, |workspace, cx| workspace.show(chosen, window, cx)).ok();
        };
        let (is_open, has_room) = (self.is_aside_open(window, cx), Self::has_room(window, cx));
        let is_beside = is_open && has_room;
        self.read.update(cx, |read, _| read.is_beside = is_beside);
        let page = match &self.round {
            Some(round) => round.clone().into_any_element(),
            None => match self.view {
                View::About => self.about.clone().into_any_element(),
                View::Read => self.read.clone().into_any_element(),
                View::Check => self.check.clone().into_any_element(),
            },
        };
        let toggle = cx.listener(move |workspace, _, window, cx| workspace.open_aside(!is_open, window, cx));
        let toggle =
            button("aside", "Keating").small().glyph(Glyph::Message).track_focus(&self.toggle).on_click(toggle);
        let toggle = if is_open { toggle.primary() } else { toggle };
        self.aside.update(cx, |aside, _| aside.is_over = !has_room);
        let beside = is_beside.then(|| div().flex_none().h_full().w(rem(19.0)).child(self.aside.clone()));
        let over = (is_open && !has_room).then(|| {
            let view = cx.weak_entity();
            let close = move |window: &mut Window, cx: &mut App| {
                view.update(cx, |workspace, cx| workspace.open_aside(false, window, cx)).ok();
            };
            sheet("aside-sheet", "Keating", close).right().child(div().size_full().child(self.aside.clone()))
        });
        let bar = app_bar(paper.title.clone()).start(back()).child(toggle).child(everywhere(cx));
        // Of a file of their own there is sometimes nothing to say.
        let bar = if facts.is_empty() { bar } else { bar.subtitle(facts) };
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(bar)
            .child(tabs("paper-views", "Ways to work with this paper", choices, self.view, choose))
            .child(
                div().flex_1().min_h_0().flex().child(div().flex_1().min_w_0().h_full().child(page)).children(beside),
            )
            .children(over)
    }
}
