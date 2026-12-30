//! While something is on its way, and when there is nothing yet.

use std::time::Duration;

use gpui::{
    Animation, AnimationExt as _, AnyElement, App, Div, ElementId, IntoElement, ParentElement, RenderOnce, Role,
    SharedString, Window, div, prelude::*, px, relative,
};
use smallvec::SmallVec;

use crate::{
    ActiveLook as _, AloudExt as _,
    dress::{Dress as _, SEMIBOLD},
    glyph::{Glyph, icon},
    look::rem,
    words::named,
};

/// Says what the learner waits for, with three dots that take turns.
pub fn loading(label: impl Into<SharedString>, cx: &App) -> impl IntoElement {
    let (label, of) = (label.into(), cx.colours());
    let dot = |index: usize| {
        let dot = div().size(px(3.0)).bg(of.green_deep);
        if cx.reduce_motion() {
            return dot.into_any_element();
        }
        let round = Animation::new(Duration::from_millis(900)).repeat();
        dot.with_animation(("dot", index), round, move |dot, now| {
            let step = ((now + 1.0 - index as f32 / 3.0) % 1.0 * 3.0).floor();
            dot.opacity(1.0 - step * 0.375)
        })
        .into_any_element()
    };
    named(ElementId::Name(format!("loading {label}").into()), Role::Status, label.clone())
        .flex()
        .flex_none()
        .items_center()
        .gap(rem(0.3365))
        .py(rem(0.1442))
        .px(rem(0.3846))
        .framed(of.line)
        .bg(of.card)
        .text_color(of.ink_soft)
        .mono(0.4808, cx)
        .font_weight(SEMIBOLD)
        .child(div().flex().gap(px(2.0)).children((0..3).map(dot)))
        .child(SharedString::from(label.to_uppercase()))
        .aloud()
}

/// The same in the middle of a part of the page that is still empty.
pub fn loading_block(label: impl Into<SharedString>, cx: &App) -> Div {
    div()
        .flex()
        .items_center()
        .justify_center()
        .min_h(rem(3.4615))
        .p(rem(0.5769))
        .rounded(rem(0.1923))
        .bg(cx.colours().paper_deep)
        .child(loading(label, cx))
}

/// Nothing here yet: a title, one sentence as its children, and what to do next.
#[derive(IntoElement)]
pub struct Empty {
    title: SharedString,
    sentence: Option<SharedString>,
    glyph: Option<Glyph>,
    actions: SmallVec<[AnyElement; 2]>,
}

pub fn empty(title: impl Into<SharedString>) -> Empty {
    Empty { title: title.into(), sentence: None, glyph: None, actions: SmallVec::new() }
}

impl Empty {
    pub fn sentence(mut self, sentence: impl Into<SharedString>) -> Self {
        self.sentence = Some(sentence.into());
        self
    }

    pub fn glyph(mut self, glyph: Glyph) -> Self {
        self.glyph = Some(glyph);
        self
    }
}

impl ParentElement for Empty {
    fn extend(&mut self, actions: impl IntoIterator<Item = AnyElement>) {
        self.actions.extend(actions);
    }
}

impl RenderOnce for Empty {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        div()
            .relative()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(rem(0.3365))
            .min_h(rem(5.7692))
            .py(rem(1.1538))
            .px(rem(0.7692))
            .rounded(rem(0.1923))
            .overflow_hidden()
            .text_center()
            .text_color(of.ink)
            .child(crate::pattern::grid(cx))
            .children(self.glyph.map(|glyph| div().relative().child(icon(glyph).size(20.0).lit(true))))
            .child(
                crate::heading(2, self.title, cx).relative().ui(0.7212, cx).px(rem(0.2885)).bg(of.paper.opacity(0.78)),
            )
            .children(self.sentence.map(|sentence| {
                crate::words(sentence)
                    .relative()
                    .max_w(rem(20.0))
                    .px(rem(0.2885))
                    .bg(of.paper.opacity(0.78))
                    .ui(0.5769, cx)
                    .line_height(relative(1.5))
                    .text_color(of.ink_soft)
            }))
            .children((!self.actions.is_empty()).then(|| {
                div()
                    .relative()
                    .flex()
                    .flex_wrap()
                    .justify_center()
                    .gap(rem(0.2885))
                    .mt(rem(0.2885))
                    .children(self.actions)
            }))
    }
}
