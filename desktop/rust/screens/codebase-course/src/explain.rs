//! Saying it back in one's own words, and holding that against what a full answer says. A learner's own opinion of it
//! is worth having and proves nothing, so it counts as help at most.

use std::collections::BTreeSet;

use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable as _, IntoElement, Render, Role, SharedString,
    Subscription, Task as Doing, Window, base,
    base::input::InputEvent,
    component::input::TextareaState,
    div,
    prelude::*,
    px, relative,
};
use keating_contracts::code_help::Help;
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, dress, icon, named, rem, text_area};
use keating_screen_codebases::{
    Study,
    blocks::{self, Page},
    dress::Reading as _,
};
use serde_json::json;

use crate::{
    data::Explain,
    learn::{draft, learn, set_draft},
    parts::{doors, prompt, remark, room},
    step::{Around, Onward, asked_again, deed},
};

/// The longest explanation that is kept.
const LONGEST: usize = 4000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Writing,
    Comparing,
    Done,
}

pub(crate) struct ExplainStep {
    study: Entity<Study>,
    task: Explain,
    around: Around,
    phase: Phase,
    field: Entity<TextareaState>,
    draft: String,
    /// The points that the learner found in what they wrote.
    covered: BTreeSet<usize>,
    /// What helped, until the points came into view.
    help: Help,
    is_saving: bool,
    trouble: Option<SharedString>,
    keyboard: FocusHandle,
    _writing: Subscription,
    _saving: Option<Doing<()>>,
}

impl EventEmitter<Onward> for ExplainStep {}

impl ExplainStep {
    pub(crate) fn new(
        study: &Entity<Study>,
        task: Explain,
        around: Around,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let draft_key = format!("{} {}", study.read(cx).about().progress_key, task.id);
        let written = draft(&draft_key, cx);
        let phase = if around.is_done && around.rested.is_none() && written.is_empty() {
            Phase::Done
        } else {
            Phase::Writing
        };
        let field = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(6, 14)
                .placeholder("Write it as you would tell a colleague. Names are enough, exact wording is not needed.")
                .default_value(written)
        });
        let writing = cx.subscribe(&field, |step, field, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let words = field.read(cx).value().to_string();
                set_draft(&step.draft, &words, cx);
                cx.notify();
            }
        });
        Self {
            study: study.clone(),
            task,
            around,
            phase,
            field,
            draft: draft_key,
            covered: BTreeSet::new(),
            help: Help::default(),
            is_saving: false,
            trouble: None,
            keyboard: cx.focus_handle(),
            _writing: writing,
            _saving: None,
        }
    }

    pub(crate) fn set_around(&mut self, around: Around, cx: &mut Context<Self>) {
        self.around = around;
        cx.notify();
    }

    pub(crate) fn focus(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.phase == Phase::Writing {
            window.focus(&self.field.focus_handle(cx), cx);
        }
        self.phase == Phase::Writing
    }

    fn words(&self, cx: &App) -> String {
        self.field.read(cx).value().trim().chars().take(LONGEST).collect()
    }

    fn show(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // The points come into view now, so what helped is settled before they do.
        let id = self.task.id.clone();
        self.help = self.study.read(cx).help_since(&id);
        self.study.update(cx, |study, _| study.help().reveal(&id));
        self.phase = Phase::Comparing;
        window.focus(&self.keyboard, cx);
        cx.notify();
    }

    fn cannot_say(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.field.update(cx, |field, cx| field.set_value("", window, cx));
        set_draft(&self.draft, "", cx);
        self.show(window, cx);
    }

    fn finish(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_saving {
            return;
        }
        (self.is_saving, self.trouble) = (true, None);
        let more = json!({ "words": self.words(cx), "covered": self.covered.len(), "help": self.help });
        let learning = learn(&self.study, deed("explain", &self.task.id, more), cx);
        self._saving = Some(cx.spawn_in(window, async move |this, cx| {
            let learnt = learning.await;
            this.update(cx, |step, cx| {
                step.is_saving = false;
                match learnt {
                    Ok(_) => {
                        set_draft(&step.draft, "", cx);
                        step.phase = Phase::Done;
                        cx.emit(Onward);
                    }
                    Err(failure) => {
                        step.trouble = Some(sentence(failure, "Your explanation could not be saved. Try it again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let id = self.task.id.clone();
        self.study.update(cx, |study, _| study.help().reveal(&id));
        self.field.update(cx, |field, cx| field.set_value("", window, cx));
        self.covered.clear();
        self.phase = Phase::Writing;
        self.focus(window, cx);
        cx.notify();
    }

    fn points(&self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let go = Study::goes(&self.study);
        // Without words there is nothing to tick.
        let can_tick = self.phase == Phase::Comparing && !self.words(cx).is_empty();
        let rows: Vec<_> = self
            .task
            .points
            .iter()
            .enumerate()
            .map(|(index, point)| {
                let page = Page::new(
                    format!("point {index}"),
                    go.clone(),
                    room(window, 0.0, crate::parts::WIDEST) - 1.4,
                )
                .note();
                let body = blocks::blocks(&point.blocks, &page, window, cx).flex_1().min_w_0();
                let row = div().flex().items_start().gap(rem(0.43));
                if !can_tick {
                    return row
                        .pl(rem(0.53))
                        .border_l_2()
                        .border_color(of.green)
                        .child(body)
                        .into_any_element();
                }
                let is_covered = self.covered.contains(&index);
                let step = cx.weak_entity();
                let ticked = div()
                    .flex()
                    .items_center()
                    .justify_center()
                    .size(rem(0.7692))
                    .border(px(1.5))
                    .rounded(px(2.0))
                    .map(|this| match is_covered {
                        true => this.border_color(of.green_deep).bg(of.green_deep).text_color(of.paper),
                        false => this.border_color(of.ink_soft).bg(of.card),
                    })
                    .children(is_covered.then(|| icon(Glyph::Check).size(11.0).inverse(true)));
                let says = point.blocks.iter().find_map(|block| match block {
                    keating_screen_codebases::data::Block::Text { md, .. } => {
                        Some(keating_screen_codebases::inline::plain(md))
                    }
                    _ => None,
                });
                row.child(
                    base::Checkbox::new(("covered", index))
                        .accessibility_label(format!("I said this: {}", says.unwrap_or_default()))
                        .checked(is_covered)
                        .flex_none()
                        .pt(rem(0.17))
                        .cursor_pointer()
                        .focus_visible(|style| style.focus_line(cx))
                        .on_change(move |_, _, _, cx| {
                            step.update(cx, |step, cx| {
                                if !step.covered.remove(&index) {
                                    step.covered.insert(index);
                                }
                                cx.notify();
                            })
                            .ok();
                        })
                        .child(ticked),
                )
                .child(body)
                .into_any_element()
            })
            .collect();
        div().flex().flex_col().gap(rem(0.43)).children(rows)
    }
}

impl Render for ExplainStep {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let words = self.words(cx);
        let has_words = !words.is_empty();
        let is_writing = self.phase == Phase::Writing;
        let rested = self.around.rested.clone().filter(|_| is_writing && !has_words);
        let rested = rested.map(|says| asked_again(&says, cx).into_any_element());
        let page = div().flex().flex_col().gap(rem(0.53)).w_full().children(rested).child(prompt(&self.task.md, cx));
        if is_writing {
            let is_enough = words.split_whitespace().count() >= self.task.enough;
            return page.child(text_area("Your explanation", &self.field)).child(
                doors()
                    .child(
                        button("compare", "Compare with the code")
                            .primary()
                            .disabled(!is_enough)
                            .on_click(cx.listener(|step, _, window, cx| step.show(window, cx))),
                    )
                    .child(
                        button("cannot-say", "I can't say it yet")
                            .ghost()
                            .on_click(cx.listener(|step, _, window, cx| step.cannot_say(window, cx))),
                    ),
            );
        }
        let is_comparing = self.phase == Phase::Comparing;
        let title = match is_comparing && has_words {
            true => "What a full answer says. Tick what yours said too.",
            false => "What a full answer says",
        };
        let said = has_words.then(|| {
            named("said", Role::Blockquote, words.clone())
                .px(rem(0.58))
                .py(rem(0.43))
                .rounded(rem(0.1923))
                .bg(of.paper_deep)
                .reading(0.673, cx)
                .line_height(relative(1.55))
                .child(words.clone())
        });
        let next = button("next-explain", self.around.next.clone())
            .primary()
            .glyph(Glyph::Right)
            .disabled(self.is_saving)
            .on_click(cx.listener(move |step, _, window, cx| match step.phase {
                Phase::Comparing => step.finish(window, cx),
                _ => cx.emit(Onward),
            }));
        let more = match is_comparing {
            true => {
                let says = match has_words {
                    true => {
                        "Comparing for yourself is practice. The checkpoint asks without the answer beside it."
                    }
                    false => "Read them, then say it again when you come back.",
                };
                remark("compare-note", says, cx).into_any_element()
            }
            false => button("say-again", "Say it again")
                .ghost()
                .glyph(Glyph::Undo)
                .on_click(cx.listener(|step, _, window, cx| step.again(window, cx)))
                .into_any_element(),
        };
        page.children(said)
            .child(
                named("compare", Role::Section, title)
                    .track_focus(&self.keyboard)
                    .flex()
                    .flex_col()
                    .gap(rem(0.43))
                    .child(div().ui(0.673, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.45)).child(title))
                    .child(self.points(window, cx)),
            )
            .child(doors().child(next).child(more))
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx)))
    }
}
