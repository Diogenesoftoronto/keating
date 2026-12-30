//! Planning a new course with Keating: a conversation that ends in a course.

use std::sync::Arc;

use gpui::{App, AppContext as _, Context, Entity, IntoElement, Render, Task, WeakEntity, Window, div, prelude::*};
use keating_chat::{Chat, Starter, Welcome};
use keating_frame::{ActiveKeating as _, Place, Subject, everywhere, leave, profile};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, app_bar, button, dress, icon, icon_button, named, rem,
};
use tokio::sync::mpsc::unbounded_channel;

use crate::{NEW, SCREEN, desk::Desk, hand::Hand, screen::show};

pub struct Planning {
    desk: Entity<Desk>,
    chat: Entity<Chat>,
    /// The course that came out of it.
    made: Option<String>,
    _hearing: Task<()>,
}

impl Planning {
    pub fn new(desk: Entity<Desk>, lesson: Option<&str>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let (news, mut heard) = unbounded_channel();
        let learner = profile(cx).text("preferredName").to_owned();
        let subject = Subject {
            about: "courses:new".to_owned(),
            name: "A new course".to_owned(),
            place: Place::new(SCREEN.path, NEW),
            tutor: Arc::new(Hand { store: cx.keating().store.clone(), course: None, learner, news }),
            citations: None,
        };
        let welcome = Welcome {
            title: "What would you love to understand?".into(),
            description: "Tell Keating what you want to learn and bring any notes or readings. You’ll shape the \
                          outline together before building the course."
                .into(),
            starters: vec![
                Starter::new(
                    "Plan",
                    "Help me design a course. Start by asking about the learners, outcomes, pace, and material I \
                     already have.",
                    "From a question to an outline",
                ),
                Starter::new(
                    "Create",
                    "Help me assemble a course from my saved lesson plans, quizzes, visuals, and flashcards.",
                    "From what you made with Keating before",
                ),
            ],
        };
        let chat = cx.new(|cx| Chat::beside(subject, welcome, lesson, window, cx));
        let hearing = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while let Some(course) = heard.recv().await {
                let heard = this.update(cx, |page, cx| {
                    page.made = Some(course);
                    cx.notify();
                });
                if heard.is_err() {
                    return;
                }
            }
        });
        Self { desk, chat, made: None, _hearing: hearing }
    }

    /// The way into the course, as soon as there is one.
    fn made(&self, cx: &App) -> Option<impl IntoElement + use<>> {
        let (id, of) = (self.made.clone()?, cx.colours());
        let shelf = self.desk.read(cx).shelf.as_ref()?;
        let title = shelf.courses.iter().find(|course| course.id == id)?.title.clone();
        let says = format!("“{title}” is among your courses now.");
        Some(
            div()
                .flex_none()
                .flex()
                .items_center()
                .gap(rem(0.5))
                .px(rem(1.0))
                .py(rem(0.4))
                .border_b_1()
                .border_color(of.line)
                .bg(of.wash)
                .ui(0.625, cx)
                .child(icon(Glyph::Check))
                .child(
                    named("made", gpui::Role::Status, says.clone())
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .font_weight(dress::SEMIBOLD)
                        .child(says)
                        .aloud(),
                )
                .child(
                    button("open-made", "Open the course")
                        .accent()
                        .after(Glyph::Right)
                        .on_click(move |_, window, cx| show(id.clone(), window, cx)),
                ),
        )
    }
}

impl Render for Planning {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let others = self.chat.update(cx, |chat, cx| chat.others("new courses", cx));
        let back = icon_button("back", Glyph::Left, "Back to courses")
            .on_click(|_, window, cx| leave(Place::at(SCREEN.path), window, cx));
        let bar =
            app_bar("Plan with Keating").subtitle("A new course").start(back).children(others).child(everywhere(cx));
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(of.paper)
            .text_color(of.ink)
            .child(bar)
            .children(self.made(cx))
            .child(div().flex_1().min_h_0().w_full().max_w(rem(44.0)).mx_auto().child(self.chat.clone()))
    }
}
