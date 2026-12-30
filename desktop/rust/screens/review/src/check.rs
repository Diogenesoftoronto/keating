//! A check that a lesson left open: what it wants the learner to go through,
//! and a field to answer in their own words. The answer goes to the lesson that
//! the check came from.

use gpui::{
    AppContext as _, Context, Entity, IntoElement, Render, SharedString, Subscription, WeakEntity, Window,
    component::input::{InputEvent, TextareaState},
    div,
    prelude::*,
};
use keating_frame::{ActiveKeating as _, Lessons, Place, go, leave, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, dress, empty, heading, icon_button, rem, text_area, warning,
    words,
};
use serde_json::Value;

use crate::{SCREEN, board::ask, card_text::tutor_text, desk::Desk, parts};

pub struct CheckView {
    desk: Entity<Desk>,
    id: String,
    answer: Entity<TextareaState>,
    problem: Option<SharedString>,
    is_sending: bool,
    _watching: [Subscription; 2],
}

impl CheckView {
    pub fn new(desk: Entity<Desk>, id: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // It stays while the learner looks at something else.
        let before = desk.read(cx).answers.get(&id).cloned().unwrap_or_default();
        let answer = cx.new(|cx| {
            TextareaState::new(window, cx).auto_grow(5, 16).placeholder("What would you say?").default_value(before)
        });
        let watching = [
            cx.observe(&desk, |_, _, cx| cx.notify()),
            cx.subscribe(&answer, |this: &mut Self, answer, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    let (id, words) = (this.id.clone(), answer.read(cx).value().to_string());
                    this.desk.update(cx, |desk, _| desk.answers.insert(id, words));
                    cx.notify();
                }
            }),
        ];
        Self { desk, id, answer, problem: None, is_sending: false, _watching: watching }
    }

    fn check<'a>(&self, cx: &'a gpui::App) -> Option<&'a Value> {
        self.desk.read(cx).checks.iter().find(|check| check["id"] == self.id.as_str())
    }

    /// Tells the tutor in the lesson that left the check open. When that lesson is gone, a new one begins.
    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(check), words) = (self.check(cx), self.answer.read(cx).value().trim().to_owned()) else { return };
        if words.is_empty() || self.is_sending {
            return;
        }
        let topic = check["topic"].as_str().unwrap_or("this").to_owned();
        let list = check["checklist"].as_str().unwrap_or_default().trim().to_owned();
        let message = format!(
            "This is my answer to the open check on {topic}.\n\n{list}\n\nMy answer: {words}\n\nTell me what holds and \
             what is missing."
        );
        let Some(session) = check["sessionId"].as_str().map(str::to_owned) else {
            self.sent(cx);
            return ask(&message, window, cx);
        };
        self.is_sending = true;
        let opening = Lessons::open(&session, None, cx);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let opened = opening.await;
            this.update_in(cx, |this, window, cx| {
                this.is_sending = false;
                match opened {
                    Ok(Some(lesson)) => {
                        lesson.update(cx, |lesson, cx| lesson.ask(&message, cx));
                        let id = lesson.read(cx).id().to_owned();
                        this.sent(cx);
                        go(Place::new("lesson", id), window, cx);
                    }
                    Ok(None) => {
                        this.sent(cx);
                        ask(&message, window, cx);
                    }
                    Err(failure) => {
                        let general = "The lesson could not be opened, so your answer was not sent. Try again.";
                        this.problem = Some(sentence(failure, general));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// The answer is in the lesson now.
    fn sent(&mut self, cx: &mut Context<Self>) {
        let id = self.id.clone();
        self.desk.update(cx, |desk, _| desk.answers.remove(&id));
    }

    fn complete(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (store, id) = (cx.keating().store.clone(), self.id.clone());
        let saving = work(async move { store.learning().at_once().complete_check(&id, true).await }, cx);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update_in(cx, |this, window, cx| match saved {
                Ok(()) => {
                    this.desk.update(cx, |desk, cx| desk.say("Check marked complete.", cx));
                    leave(Place::new(SCREEN.path, ""), window, cx);
                }
                Err(failure) => {
                    let general = "This check could not be marked as complete. Try again.";
                    this.problem = Some(sentence(failure, general));
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }
}

impl Render for CheckView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let check = self.check(cx).cloned();
        let bar = app_bar("Open check").start(
            icon_button("back", Glyph::Left, "Back to what is coming up")
                .on_click(|_, window, cx| leave(Place::new(SCREEN.path, ""), window, cx)),
        );
        let page = parts::page(&format!("check {}", self.id), &self.desk, cx).for_reading();
        let page = match (parts::not_read(&self.desk, cx), check) {
            (Some(waiting), _) => page.child(waiting),
            (None, None) => page.child(
                empty("This check is done").sentence("You marked it complete. Everything else is one step back."),
            ),
            (None, Some(check)) => {
                let text = |field: &str| check[field].as_str().unwrap_or_default().to_owned();
                let of = cx.colours();
                let now = self.desk.read(cx).now;
                let left = check["createdAt"].as_i64().map(|at| format!("Left open {}", parts::ago(at, now)));
                let words_there = !self.answer.read(cx).value().trim().is_empty();
                let checklist = tutor_text(SharedString::from(format!("check {}", self.id)), &text("checklist"), cx);
                page.child(
                    parts::panel(cx)
                        .p(rem(0.8))
                        .gap(rem(0.5))
                        .child(heading(1, text("topic"), cx).ui(0.95, cx).font_weight(dress::BOLD))
                        .children(left.map(|left| words(left).ui(0.5769, cx).text_color(of.ink_soft)))
                        .child(checklist),
                )
                .child(
                    parts::panel(cx)
                        .p(rem(0.8))
                        .gap(rem(0.5))
                        .child(
                            text_area("Your answer, in your own words", &self.answer).disabled(self.is_sending).hint(
                                "Keating answers in the lesson. The check stays here until you mark it complete.",
                            ),
                        )
                        .children(self.problem.clone().map(|problem| warning(problem, cx)))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .gap(rem(0.35))
                                .child(
                                    button("send", "Answer in the lesson")
                                        .primary()
                                        .glyph(Glyph::Send)
                                        .disabled(!words_there || self.is_sending)
                                        .on_click(cx.listener(|this, _, window, cx| this.send(window, cx))),
                                )
                                .child(
                                    button("complete", "Mark checklist complete")
                                        .glyph(Glyph::Check)
                                        .on_click(cx.listener(|this, _, window, cx| this.complete(window, cx))),
                                ),
                        ),
                )
            }
        };
        div().size_full().flex().flex_col().child(bar).child(page).children(parts::notice(&self.desk, cx))
    }
}
