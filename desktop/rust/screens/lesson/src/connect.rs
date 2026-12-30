//! Before the first lesson: who should answer. The learner pastes a key.

use gpui::{
    AppContext as _, Context, Entity, EventEmitter, IntoElement, Render, SharedString, Task, WeakEntity, Window,
    component::input::InputState, div, prelude::*, relative,
};
use keating_frame::{keys, sentence};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, card, eyebrow, hint, item, menu, rem, text_field, words,
};
use keating_tutor::models::{self, Provider};

pub(crate) struct Connect {
    provider: &'static Provider,
    key: Entity<InputState>,
    problem: Option<SharedString>,
    _saving: Option<Task<()>>,
}

/// A key was saved, so somebody can answer now.
pub(crate) struct ConnectedNow;

impl EventEmitter<ConnectedNow> for Connect {}

impl Connect {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let key = cx.new(|cx| InputState::new(window, cx).masked(true).placeholder("Paste your key"));
        Self { provider: &models::providers()[0], key, problem: None, _saving: None }
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let key = self.key.read(cx).value().trim().to_owned();
        if key.is_empty() {
            self.problem = Some("Paste the key first. You find it on the provider's own page.".into());
            cx.notify();
            return;
        }
        let saving = keys::connect(&self.provider.id, key, cx);
        self.problem = None;
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = saving.await;
            this.update(cx, |connect, cx| {
                connect._saving = None;
                match result {
                    Ok(()) => cx.emit(ConnectedNow),
                    Err(failure) => connect.problem = Some(sentence(failure, "The key could not be saved. Try again.")),
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }
}

impl Render for Connect {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let view = cx.weak_entity();
        let choices = models::providers().iter().map(|provider| {
            let view = view.clone();
            Entry::from(
                item(provider.name.clone(), move |_, cx| {
                    view.update(cx, |connect, cx| {
                        connect.provider = provider;
                        connect.problem = None;
                        cx.notify();
                    })
                    .ok();
                })
                .chosen(provider.id == self.provider.id),
            )
        });
        let page = self.provider.key_page.clone();
        card()
            .hard()
            .w_full()
            .max_w(rem(24.0))
            .gap(rem(0.5))
            .child(eyebrow("Who should answer?", cx))
            .child(
                words("Keating asks a language model for you. Connect one with a key from its provider.")
                    .ui(0.625, cx)
                    .line_height(relative(1.5)),
            )
            .child(
                menu(
                    "provider",
                    "Provider",
                    button("provider-button", self.provider.name.clone()).after(Glyph::Chev),
                    choices.collect::<Vec<_>>(),
                )
                .to_the_right(),
            )
            .child(text_field("API key", &self.key).problem(self.problem.clone()))
            .child(hint("The key stays on this computer, encrypted by your system's keyring.", cx))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.4))
                    .child(
                        button("connect", if self._saving.is_some() { "Connecting" } else { "Connect" })
                            .accent()
                            .disabled(self._saving.is_some())
                            .on_click(cx.listener(|connect, _, _, cx| connect.save(cx))),
                    )
                    .child(
                        button("key-page", "Where do I get a key?")
                            .ghost()
                            .after(Glyph::Ext)
                            .on_click(move |_, _, cx| cx.open_url(&page)),
                    )
                    .text_color(of.ink),
            )
    }
}
