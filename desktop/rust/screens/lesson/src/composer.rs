//! Where the learner writes. Enter sends, Shift with Enter begins a new line.

use gpui::{
    AppContext as _, Context, Entity, EventEmitter, Focusable as _, IntoElement, Render, SharedString, Subscription,
    Window,
    base::input::InputEvent,
    component::{
        Sizable as _,
        input::{Textarea, TextareaState},
    },
    div,
    prelude::*,
    px,
};
use keating_contracts::model::ThinkingLevel;
use keating_kit::{ActiveLook as _, Dress as _, Entry, Glyph, button, dress, hint, icon_button, item, menu, rem};

pub(crate) enum ComposerEvent {
    Send(String),
    Stop,
    Think(ThinkingLevel),
}

pub(crate) struct Composer {
    text: Entity<TextareaState>,
    is_busy: bool,
    /// How hard the model may think, and what it can choose from. Nothing for a model that does not think.
    thinking: Option<(ThinkingLevel, Vec<ThinkingLevel>)>,
    _typing: Subscription,
}

impl EventEmitter<ComposerEvent> for Composer {}

impl Composer {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let text = cx.new(|cx| {
            TextareaState::new(window, cx).auto_grow(1, 9).submit_on_enter(true).placeholder("Message Keating")
        });
        let typing = cx.subscribe_in(&text, window, |composer, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { secondary: false, .. } => composer.send(window, cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        });
        Self { text, is_busy: false, thinking: None, _typing: typing }
    }

    pub(crate) fn set_state(
        &mut self,
        is_busy: bool,
        thinking: Option<(ThinkingLevel, Vec<ThinkingLevel>)>,
        cx: &mut Context<Self>,
    ) {
        if (self.is_busy, &self.thinking) != (is_busy, &thinking) {
            (self.is_busy, self.thinking) = (is_busy, thinking);
            cx.notify();
        }
    }

    pub(crate) fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        let place = self.text.focus_handle(cx);
        window.focus(&place, cx);
    }

    /// Puts words into the field, in front of what is there.
    pub(crate) fn give_back(&mut self, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.text.update(cx, |text, cx| {
            let there = text.value();
            let all = if there.trim().is_empty() { words.to_owned() } else { format!("{words}\n\n{there}") };
            text.set_value(all, window, cx);
        });
    }

    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let words = self.text.read(cx).value().trim().to_owned();
        if !words.is_empty() {
            self.text.update(cx, |text, cx| text.set_value("", window, cx));
            cx.emit(ComposerEvent::Send(words));
        }
    }
}

fn level_name(level: ThinkingLevel) -> &'static str {
    match level {
        ThinkingLevel::Off => "Off",
        ThinkingLevel::Minimal => "Minimal",
        ThinkingLevel::Low => "Low",
        ThinkingLevel::Medium => "Medium",
        ThinkingLevel::High => "High",
        ThinkingLevel::Xhigh => "Extra high",
        ThinkingLevel::Max => "Most",
    }
}

impl Render for Composer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let has_words = !self.text.read(cx).value().trim().is_empty();
        let has_keyboard = self.text.focus_handle(cx).is_focused(window);
        let thinking = self.thinking.as_ref().map(|(now, levels)| {
            let view = cx.weak_entity();
            let entries = levels.iter().map(|level| {
                let (view, level) = (view.clone(), *level);
                Entry::from(
                    item(level_name(level), move |_, cx| {
                        view.update(cx, |_, cx| cx.emit(ComposerEvent::Think(level))).ok();
                    })
                    .chosen(level == *now),
                )
            });
            let label = SharedString::from(format!("Thinking {}", level_name(*now)));
            menu(
                "thinking",
                "How long the model thinks",
                button("thinking-button", label).ghost().small().glyph(Glyph::Bulb),
                entries.collect::<Vec<_>>(),
            )
            .to_the_right()
        });
        let send = if self.is_busy {
            icon_button("stop", Glyph::Stop, "Stop the answer")
                .bordered()
                .on_click(cx.listener(|_, _, _, cx| cx.emit(ComposerEvent::Stop)))
                .into_any_element()
        } else {
            button("send", "Send")
                .accent()
                .after(Glyph::Send)
                .disabled(!has_words)
                .on_click(cx.listener(|composer, _, window, cx| composer.send(window, cx)))
                .into_any_element()
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.24))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.3))
                    .p(rem(0.4))
                    .border(px(1.5))
                    .border_color(if has_keyboard { of.green_deep } else { of.line_strong })
                    .rounded(rem(0.2404))
                    .bg(of.card)
                    .raised(cx)
                    .ui(0.7212, cx)
                    .child(Textarea::new(&self.text).appearance(false).large().aria_label("Message Keating"))
                    .child(
                        div().flex().items_center().gap(rem(0.3)).children(thinking).child(div().flex_1()).child(send),
                    ),
            )
            .child(
                div()
                    .flex()
                    .justify_center()
                    .child(hint("enter to send // shift+enter for newline", cx).font_weight(dress::MEDIUM)),
            )
    }
}
