//! A sheet for what a deck is called and what it is about.

use gpui::{
    AppContext as _, Context, Entity, EventEmitter, Focusable as _, IntoElement, Render, SharedString, WeakEntity,
    Window,
    component::input::{InputEvent, InputState, TextareaState},
    div,
    prelude::*,
};
use keating_contracts::learning::cards::Deck;
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_kit::{button, rem, sheet, text_area, text_field, warning};

use crate::{
    desk::Desk,
    edits::{self, Facts},
};

/// The sheet is done. After saving, with the id of the deck.
pub struct Closed(pub Option<String>);

pub struct FactsForm {
    desk: Entity<Desk>,
    /// Nothing for a new deck.
    id: Option<String>,
    title: Entity<InputState>,
    topic: Entity<InputState>,
    description: Entity<TextareaState>,
    problem: Option<SharedString>,
    is_saving: bool,
    has_keyboard: bool,
}

impl EventEmitter<Closed> for FactsForm {}

impl FactsForm {
    pub fn new(desk: Entity<Desk>, deck: Option<&Deck>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let id = deck.map(|deck| deck.id.clone());
        let [title, topic, about] = deck
            .map(|deck| [deck.title.clone(), deck.topic.clone(), deck.description.clone().unwrap_or_default()])
            .unwrap_or_default();
        let title = cx.new(|cx| InputState::new(window, cx).default_value(title));
        let topic = cx.new(|cx| InputState::new(window, cx).default_value(topic));
        for field in [&title, &topic] {
            cx.subscribe_in(field, window, |form: &mut Self, _, event: &InputEvent, window, cx| match event {
                InputEvent::PressEnter { .. } => form.save(window, cx),
                InputEvent::Change if form.problem.take().is_some() => cx.notify(),
                _ => {}
            })
            .detach();
        }
        let description = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 5).default_value(about));
        Self { desk, id, title, topic, description, problem: None, is_saving: false, has_keyboard: false }
    }

    fn save(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if self.is_saving {
            return;
        }
        let facts = Facts {
            title: self.title.read(cx).value().trim().to_owned(),
            topic: self.topic.read(cx).value().trim().to_owned(),
            description: self.description.read(cx).value().trim().to_owned(),
        };
        if facts.title.is_empty() {
            self.problem = Some("This deck has no title yet. Give it one, then save.".into());
            cx.notify();
            return;
        }
        let (store, id) = (cx.keating().store.clone(), self.id.clone());
        let is_new = id.is_none();
        let saving = work(async move { edits::save_deck(&store.learning().at_once(), id, facts).await }, cx);
        self.is_saving = true;
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update(cx, |form, cx| {
                form.is_saving = false;
                match saved {
                    Ok(id) => {
                        let words = if is_new { "Deck made. Add its first card." } else { "Deck saved." };
                        form.desk.update(cx, |desk, cx| desk.say(words, cx));
                        cx.emit(Closed(Some(id)));
                    }
                    Err(failure) => {
                        form.problem = Some(sentence(failure, "This deck was not saved. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for FactsForm {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.has_keyboard {
            self.has_keyboard = true;
            let title = self.title.focus_handle(cx);
            window.defer(cx, move |window, cx| window.focus(&title, cx));
        }
        let (view, is_new) = (cx.weak_entity(), self.id.is_none());
        let fields = div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .children(self.problem.clone().map(|problem| warning(problem, cx)))
            .child(text_field("Title", &self.title))
            .child(
                text_field("Topic", &self.topic)
                    .hint("Reviews count towards what you know about it. Empty means the title."),
            )
            .child(text_area("What it is for", &self.description));
        sheet("deck-facts", if is_new { "New deck" } else { "Rename deck" }, move |_, cx| {
            view.update(cx, |_, cx| cx.emit(Closed(None))).ok();
        })
        .child(fields)
        .footer(button("cancel", "Cancel").on_click(cx.listener(|_, _, _, cx| cx.emit(Closed(None)))))
        .footer(
            button("save", if is_new { "Make deck" } else { "Save" })
                .primary()
                .disabled(self.is_saving)
                .on_click(cx.listener(|form, _, window, cx| form.save(window, cx))),
        )
    }
}
