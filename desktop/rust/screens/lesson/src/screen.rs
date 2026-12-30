//! The lesson screen.

use gpui::{Context, Entity, IntoElement, Render, Window, div, prelude::*};
use keating_chat::{Chat, ChatEvent};
use keating_contracts::{session::SessionSummary, session_list};
use keating_frame::{ActiveKeating as _, Place, everywhere, go};
use keating_kit::{Glyph, app_bar, icon_button, rem};

use crate::{
    NEW,
    first_run::{self, FirstRun, Over},
    list::{List, ListEvent},
};

pub struct LessonScreen {
    list: Entity<List>,
    is_list_open: bool,
    chat: Entity<Chat>,
    /// Somebody new sees this in the place of everything else.
    first_run: Option<Entity<FirstRun>>,
}

impl LessonScreen {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let list = cx.new(|cx| List::new(window, cx));
        cx.subscribe_in(&list, window, |screen, _, event: &ListEvent, window, cx| match event {
            ListEvent::Open(id) => screen.open(id.clone(), window, cx),
            ListEvent::New => screen.begin(window, cx),
        })
        .detach();
        let chat = cx.new(|cx| Chat::new(window, cx));
        cx.observe(&chat, |_, _, cx| cx.notify()).detach();
        cx.subscribe(&chat, |screen, _, event, cx| {
            if let ChatEvent::Opened(id) = event {
                screen.list.update(cx, |list, cx| list.set_current(id.clone(), cx));
            }
        })
        .detach();
        let mut screen = Self { list, is_list_open: true, chat, first_run: None };
        let sessions = cx.keating().store.sessions().list().borrow().clone();
        let last = || session_list::latest(&sessions, None).map(|session| session.id().to_owned());
        match detail {
            NEW => screen.begin(window, cx),
            "" => match last() {
                Some(id) => screen.open(id, window, cx),
                None => screen.begin(window, cx),
            },
            id => screen.open(id.to_owned(), window, cx),
        }
        if matches!(detail, NEW | "") && first_run::is_wanted(cx) {
            let first_run = cx.new(|cx| FirstRun::new(window, cx));
            cx.subscribe_in(&first_run, window, |screen, _, Over(goal), window, cx| {
                screen.first_run = None;
                screen.chat.update(cx, |chat, cx| match goal {
                    Some(goal) => chat.propose(goal, window, cx),
                    None => chat.focus(window, cx),
                });
                cx.notify();
            })
            .detach();
            screen.first_run = Some(first_run);
        }
        screen
    }

    fn begin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.chat.update(cx, |chat, cx| chat.begin(window, cx));
    }

    fn open(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        // A lesson about a paper or a repository belongs beside it.
        let sessions = cx.keating().store.sessions().list().borrow().clone();
        let home = sessions.iter().find(|session| session.id() == id).and_then(SessionSummary::home);
        if let Some(place) = home.and_then(|home| Place::of_lesson(&home, &id, cx)) {
            return go(place, window, cx);
        }
        self.list.update(cx, |list, cx| list.set_current(Some(id.clone()), cx));
        self.chat.update(cx, |chat, cx| {
            chat.open(id, window, cx);
            chat.focus(window, cx);
        });
    }
}

impl Render for LessonScreen {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(first_run) = &self.first_run {
            return div().size_full().child(first_run.clone());
        }
        let is_list_open = self.is_list_open;
        let title = self.chat.read(cx).title(cx).unwrap_or_else(|| "New lesson".into());
        let models = self.chat.update(cx, |chat, cx| chat.model_menu(cx));
        let bar = app_bar(title)
            .start(
                icon_button("list", Glyph::Panel, if is_list_open { "Hide the lessons" } else { "Show the lessons" })
                    .pressed(is_list_open)
                    .on_click(cx.listener(|screen, _, _, cx| {
                        screen.is_list_open = !screen.is_list_open;
                        cx.notify();
                    })),
            )
            .children(models)
            .child(everywhere(cx));
        div().size_full().flex().flex_col().child(bar).child(
            div()
                .flex_1()
                .min_h_0()
                .flex()
                .when(is_list_open, |this| this.child(div().w(rem(13.0)).flex_none().h_full().child(self.list.clone())))
                .child(div().flex_1().min_w_0().h_full().child(self.chat.clone())),
        )
    }
}
