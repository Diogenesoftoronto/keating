//! The small label that appears when the pointer rests on something.

use gpui::{
    AnyView, App, Context, IntoElement, Render, SharedString, StatefulInteractiveElement, Window, div, prelude::*,
};

use crate::{ActiveLook as _, dress::Dress as _, look::rem};

struct Label(SharedString);

impl Render for Label {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        div()
            .mt(rem(0.2))
            .px(rem(0.3365))
            .py(rem(0.1923))
            .framed(of.line_strong)
            .bg(of.card)
            .text_color(of.ink)
            .mono(0.4808, cx)
            .child(self.0.clone())
    }
}

/// Gives an element its tip. A tip only repeats or adds; what a learner needs stands on the page.
pub trait Tip: StatefulInteractiveElement {
    fn tip(self, words: impl Into<SharedString>) -> Self {
        let words = words.into();
        self.tooltip(move |_, cx| view(words.clone(), cx))
    }
}

fn view(words: SharedString, cx: &mut App) -> AnyView {
    cx.new(|_| Label(words)).into()
}

impl<T: StatefulInteractiveElement> Tip for T {}
