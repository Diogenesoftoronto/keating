//! Where the learner writes. Enter sends, Shift with Enter begins a new line.
//! Passages that the message is about wait above it, each with room for a comment.

use gpui::{
    AppContext as _, Context, Entity, EventEmitter, Focusable as _, IntoElement, Render, SharedString, Subscription,
    Window, base,
    base::input::{Escape, InputEvent},
    component::{
        Sizable as _,
        input::{Textarea, TextareaState},
    },
    div,
    prelude::*,
    px, relative,
};
use keating_contracts::{
    model::ThinkingLevel,
    passage_quote::{PREVIEW_UNITS, Passage, Quote},
    quote_draft::{Added, QuoteDraft, Waiting},
};
use keating_frame::Draft;
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, dress, hint, icon_button, item, menu, named, rem, words,
};

pub(crate) enum ComposerEvent {
    Send(String),
    Stop,
    Think(ThinkingLevel),
    /// The learner wants to see where a waiting passage comes from.
    Reveal(Quote),
}

pub(crate) struct Composer {
    text: Entity<TextareaState>,
    quotes: QuoteDraft,
    /// The comment that is being written, and on which quote.
    comment: Option<(u64, Entity<TextareaState>)>,
    /// What came of the last passage that was added.
    note: Option<SharedString>,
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
        Self {
            text,
            quotes: QuoteDraft::default(),
            comment: None,
            note: None,
            is_busy: false,
            thinking: None,
            _typing: typing,
        }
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

    /// Takes a passage along with the next message.
    pub(crate) fn quote(&mut self, passage: Passage, window: &mut Window, cx: &mut Context<Self>) {
        let added = self.quotes.add(passage);
        // A passage that was added stands there to see. Only something unexpected needs words.
        self.note = (!matches!(added, Added::New { is_cut: false, .. })).then(|| added.to_string().into());
        self.focus(window, cx);
        cx.notify();
    }

    /// What is not sent yet.
    pub(crate) fn draft(&self, cx: &gpui::App) -> Draft {
        Draft { words: self.text.read(cx).value().to_string(), quotes: self.quotes.clone() }
    }

    pub(crate) fn go_on_with(&mut self, draft: Draft, window: &mut Window, cx: &mut Context<Self>) {
        self.text.update(cx, |text, cx| text.set_value(draft.words, window, cx));
        (self.quotes, self.comment, self.note) = (draft.quotes, None, None);
        cx.notify();
    }

    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.keep_comment(cx);
        let words = self.text.read(cx).value().trim().to_owned();
        if words.is_empty() && self.quotes.quotes().is_empty() {
            return;
        }
        let message = self.quotes.turn(&words).write();
        self.go_on_with(Draft::default(), window, cx);
        cx.emit(ComposerEvent::Send(message));
    }

    fn write_comment(&mut self, waiting: u64, window: &mut Window, cx: &mut Context<Self>) {
        self.keep_comment(cx);
        let quote = self.quotes.quotes().iter().find(|quote| quote.id == waiting);
        let there = quote.and_then(|quote| quote.passage.quote.comment.clone()).unwrap_or_default();
        let comment = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(2, 6)
                .submit_on_enter(true)
                .placeholder("What do you want to ask or say about this?")
                .default_value(there)
        });
        cx.subscribe_in(&comment, window, |composer, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { secondary: true, .. } => composer.send(window, cx),
            InputEvent::PressEnter { .. } => composer.close_comment(window, cx),
            _ => {}
        })
        .detach();
        let place = comment.focus_handle(cx);
        window.focus(&place, cx);
        self.comment = Some((waiting, comment));
        cx.notify();
    }

    /// Takes over the comment that is being written.
    fn keep_comment(&mut self, cx: &mut Context<Self>) {
        if let Some((waiting, comment)) = self.comment.take() {
            self.quotes.comment(waiting, &comment.read(cx).value());
        }
    }

    fn close_comment(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.keep_comment(cx);
        self.focus(window, cx);
        cx.notify();
    }

    fn waiting(&self, index: usize, waiting: &Waiting, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let id = waiting.id;
        let quote = &waiting.passage.quote;
        let (label, short) = (quote.source.label().to_owned(), quote.preview(40));
        let comment = self.comment.as_ref().filter(|(of, _)| *of == id).map(|(_, comment)| comment.clone());
        let is_open = comment.is_some();
        let show = {
            let quote = quote.clone();
            cx.listener(move |_, _: &gpui::ClickEvent, _, cx| cx.emit(ComposerEvent::Reveal(quote.clone())))
        };
        let body = div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .child(
                base::Button::new(("passage", index))
                    .accessibility_label(format!("Quoting {label}: {short}. Show where it comes from."))
                    .w_full()
                    .justify_start()
                    .cursor_pointer()
                    .focus_visible(|style| style.focus_line(cx))
                    .on_click(show)
                    .child(
                        div()
                            .w_full()
                            .line_clamp(2)
                            .font_family(cx.look().fonts.reading.clone())
                            .italic()
                            .text_size(rem(0.625))
                            .line_height(relative(1.45))
                            .child(format!("“{}”", quote.preview(PREVIEW_UNITS))),
                    ),
            )
            .child(hint(format!("From {label}"), cx))
            .map(|this| match comment {
                Some(comment) => this.child(
                    div()
                        .mt(rem(0.1))
                        .p(rem(0.3))
                        .rounded(rem(0.1923))
                        .bg(of.paper_deep)
                        .ui(0.625, cx)
                        .on_action(cx.listener(|composer, _: &Escape, window, cx| {
                            composer.comment = None;
                            composer.focus(window, cx);
                            cx.notify();
                        }))
                        .child(Textarea::new(&comment).appearance(false).aria_label("Your comment on this quote")),
                ),
                None => this.children(
                    quote.comment.clone().map(|comment| words(comment).ui(0.625, cx).line_height(relative(1.45))),
                ),
            });
        div()
            .flex()
            .items_start()
            .gap(rem(0.4))
            .py(rem(0.25))
            .border_b_1()
            .border_color(of.line)
            .child(
                div()
                    .flex_none()
                    .px(rem(0.25))
                    .rounded(rem(0.1202))
                    .bg(of.paper_deep)
                    .mono(0.5288, cx)
                    .text_color(of.ink_soft)
                    .child((index + 1).to_string()),
            )
            .child(body)
            .when(!is_open, |this| {
                let name = if quote.comment.is_some() { "Edit your comment on" } else { "Add a comment to" };
                this.child(
                    icon_button(("comment", index), Glyph::Edit, format!("{name} quote {}", index + 1))
                        .small()
                        .on_click(cx.listener(move |composer, _, window, cx| composer.write_comment(id, window, cx))),
                )
            })
            .child(
                icon_button(("remove quote", index), Glyph::X, format!("Remove quote {} from {label}", index + 1))
                    .small()
                    .on_click(cx.listener(move |composer, _, window, cx| {
                        composer.quotes.remove(id);
                        composer.comment.take_if(|(of, _)| *of == id);
                        composer.note = None;
                        composer.focus(window, cx);
                        cx.notify();
                    })),
            )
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
        let quotes = self.quotes.quotes().to_vec();
        let send = if self.is_busy {
            icon_button("stop", Glyph::Stop, "Stop the answer")
                .bordered()
                .on_click(cx.listener(|_, _, _, cx| cx.emit(ComposerEvent::Stop)))
                .into_any_element()
        } else {
            let has_comment = quotes.iter().any(|waiting| waiting.passage.quote.comment.is_some());
            let label = match quotes.len() {
                0 => "Send",
                _ if has_words || has_comment || self.comment.is_some() => "Send",
                1 => "Ask about this passage",
                _ => "Ask about these passages",
            };
            button("send", label)
                .accent()
                .after(Glyph::Send)
                .disabled(!has_words && quotes.is_empty())
                .on_click(cx.listener(|composer, _, window, cx| composer.send(window, cx)))
                .into_any_element()
        };
        let quotes: Vec<_> =
            quotes.iter().enumerate().map(|(index, waiting)| self.waiting(index, waiting, cx)).collect();
        let quotes = (!quotes.is_empty()).then(|| {
            named("quotes", gpui::Role::List, "Quoted passages for your message").flex().flex_col().children(quotes)
        });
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
                    .children(quotes)
                    .children(self.note.clone().map(|note| hint(note, cx)))
                    .child(Textarea::new(&self.text).appearance(false).large().aria_label("Message Keating"))
                    .child(
                        // In a narrow pane the long words of the button take a line of their own.
                        div()
                            .flex()
                            .flex_wrap()
                            .justify_end()
                            .items_center()
                            .gap(rem(0.3))
                            .child(div().flex_1().flex().children(thinking))
                            .child(send),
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
