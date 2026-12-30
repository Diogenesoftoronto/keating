//! The names of a lesson, said aloud first and then turned over, and kept for later when the learner wants them.

use std::{collections::HashSet, sync::Arc};

use gpui::{
    Context, Entity, EventEmitter, IntoElement, Render, Role, SharedString, Task as Doing, Window, base, div,
    prelude::*, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, dress, icon, named, rem};
use keating_screen_codebases::{
    Study,
    blocks::{self, LineOf, Page},
    inline::plain,
};
use serde_json::json;

use crate::{
    data::{Card, Cards},
    learn::{keep, kept},
    parts::{doors, prompt, remark, room},
    step::{Around, Onward, deed},
};

pub(crate) struct CardsStep {
    study: Entity<Study>,
    task: Cards,
    around: Around,
    turned: HashSet<String>,
    /// The cards of this repository that are kept already, once that is known.
    kept: Option<HashSet<String>>,
    is_keeping: bool,
    trouble: Option<SharedString>,
    _looking: Doing<()>,
    _keeping: Option<Doing<()>>,
}

impl EventEmitter<Onward> for CardsStep {}

impl CardsStep {
    pub(crate) fn new(study: &Entity<Study>, task: Cards, around: Around, cx: &mut Context<Self>) -> Self {
        let looking = kept(&task.deck, cx);
        let looking = cx.spawn(async move |this, cx| {
            // When it cannot be read, keeping them says so.
            let ids = looking.await.unwrap_or_default();
            this.update(cx, |step: &mut Self, cx| {
                step.kept = Some(ids.into_iter().collect());
                cx.notify();
            })
            .ok();
        });
        let turned = task.cards.iter().filter(|_| around.is_done).map(|card| card.id.clone()).collect();
        Self {
            study: study.clone(),
            task,
            around,
            turned,
            kept: None,
            is_keeping: false,
            trouble: None,
            _looking: looking,
            _keeping: None,
        }
    }

    pub(crate) fn set_around(&mut self, around: Around, cx: &mut Context<Self>) {
        self.around = around;
        cx.notify();
    }

    fn done(&mut self, cx: &mut Context<Self>) {
        let did = deed("read", &self.task.id, json!({}));
        self.study.update(cx, |study, cx| study.did(did, cx));
        cx.emit(Onward);
    }

    fn keep(&mut self, cx: &mut Context<Self>) {
        (self.is_keeping, self.trouble) = (true, None);
        let keeping = keep(&self.task.deck, Arc::new(self.task.cards.clone()), cx);
        self._keeping = Some(cx.spawn(async move |this, cx| {
            let result = keeping.await;
            this.update(cx, |step, cx| {
                step.is_keeping = false;
                match result {
                    Ok(()) => {
                        let ids = step.task.cards.iter().map(|card| card.id.clone());
                        step.kept.get_or_insert_default().extend(ids);
                        step.done(cx);
                    }
                    Err(_) => {
                        let says = "The cards could not be saved on this device. You can go on without them.";
                        step.trouble = Some(says.into());
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn card(&self, card: &Card, room: f32, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_turned = self.turned.contains(&card.id);
        let front = div()
            .min_w_0()
            .ui(0.625, cx)
            .font_weight(dress::SEMIBOLD)
            .line_height(relative(1.5))
            .child(LineOf(card.md.clone()));
        let frame = div()
            .flex()
            .flex_col()
            .min_w_0()
            .min_h(rem(5.0))
            .framed(of.line)
            .bg(if is_turned { of.paper_deep } else { of.card });
        let id = SharedString::from(format!("card {}", card.id));
        if is_turned {
            let page = Page::new(format!("back {}", card.id), Study::goes(&self.study), room - 1.2).note();
            let name = format!("{}: {}", plain(&card.md), card.back);
            return named(id, Role::Group, name)
                .child(
                    frame
                        .px(rem(0.58))
                        .pt(rem(0.48))
                        .pb(rem(0.53))
                        .gap(rem(0.24))
                        .child(front)
                        .child(blocks::blocks(&card.blocks, &page, window, cx).text_color(of.ink_soft)),
                )
                .into_any_element();
        }
        let turned = card.id.clone();
        frame
            .hover(|style| style.border_color(of.ink))
            .child(
                base::Button::new(id)
                    .accessibility_label(format!("{}. Turn over", plain(&card.md)))
                    .aria_expanded(false)
                    .flex()
                    .flex_col()
                    .flex_1()
                    .items_start()
                    .justify_between()
                    .gap(rem(0.43))
                    .w_full()
                    .px(rem(0.58))
                    .py(rem(0.48))
                    .text_left()
                    .cursor_pointer()
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_click(cx.listener(move |step, _, _, cx| {
                        step.turned.insert(turned.clone());
                        cx.notify();
                    }))
                    .child(front)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(rem(0.29))
                            .ui(0.5769, cx)
                            .text_color(of.green_deep)
                            .child(icon(Glyph::Refresh).size(12.0))
                            .child("Turn over"),
                    ),
            )
            .into_any_element()
    }
}

impl Render for CardsStep {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let count = self.task.cards.len();
        let are_turned = self.turned.len() == count;
        let are_held =
            self.kept.as_ref().is_some_and(|kept| self.task.cards.iter().all(|card| kept.contains(&card.id)));
        let whole = room(window, 0.0, crate::parts::WIDEST);
        let columns = ((whole + 0.53) / 13.03).floor().clamp(1.0, 3.0) as u16;
        let room = (whole - 0.53 * f32::from(columns - 1)) / f32::from(columns);
        let cards = self.task.cards.clone();
        let cards: Vec<_> =
            cards.iter().map(|card| self.card(card, room, window, cx).into_any_element()).collect();
        let ways = if are_held {
            doors()
                .child(
                    button("next-cards", self.around.next.clone())
                        .primary()
                        .glyph(Glyph::Right)
                        .on_click(cx.listener(|step, _, _, cx| step.done(cx))),
                )
                .child(remark("kept", "These are kept with your cards and come back when they are due.", cx))
        } else {
            doors()
                .child(
                    button("keep", "Keep them for review")
                        .primary()
                        .glyph(Glyph::Bookmark)
                        .disabled(!are_turned || self.is_keeping || self.kept.is_none())
                        .on_click(cx.listener(|step, _, _, cx| step.keep(cx))),
                )
                .child(
                    button("without", "Go on without them")
                        .ghost()
                        .disabled(!are_turned)
                        .on_click(cx.listener(|step, _, _, cx| step.done(cx))),
                )
        };
        let turned = (!are_turned)
            .then(|| remark("turned", &format!("{} of {count} turned over", self.turned.len()), cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.53))
            .w_full()
            .child(prompt(&self.task.md, cx))
            .child(remark("how-cards", "Say what each one is for, then turn it over.", cx))
            .child(
                named("cards", Role::List, plain(&self.task.md))
                    .grid()
                    .grid_cols(columns)
                    .gap(rem(0.53))
                    .children(cards),
            )
            .child(ways.children(turned))
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx)))
    }
}
