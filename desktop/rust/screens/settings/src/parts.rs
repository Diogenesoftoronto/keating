//! Pieces that the longer pages of the settings share.

use gpui::{AnyElement, App, IntoElement, SharedString, div, prelude::*, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, heading, hint, icon, rem, words};

use crate::rows::{Sought, arrival};

/// A part of a page with a title of its own. `id` is the name that leads here.
pub(crate) fn part(
    id: &'static str,
    title: &'static str,
    about: impl Into<SharedString>,
    action: Option<AnyElement>,
    cx: &App,
) -> gpui::Stateful<gpui::Div> {
    let of = cx.colours();
    landing(id, cx).flex().flex_col().gap(rem(0.4)).pt(rem(0.5)).child(
        div()
            .flex()
            .flex_wrap()
            .items_end()
            .gap(rem(0.5))
            .child(
                div()
                    .flex_1()
                    .min_w(rem(12.0))
                    .child(heading(3, title, cx))
                    .child(words(about).ui(0.56, cx).line_height(relative(1.45)).text_color(of.ink_soft)),
            )
            .children(action),
    )
}

/// A place that somebody can be led to. The page scrolls to it once.
pub(crate) fn landing(id: &'static str, cx: &App) -> gpui::Stateful<gpui::Div> {
    let sought = cx.try_global::<Sought>().filter(|sought| sought.id == id).map(|sought| sought.focus.clone());
    div().id(id).relative().when_some(sought, |this, focus| this.track_focus(&focus).child(arrival()))
}

/// Something with a name, a line about it, and what can be done with it.
pub(crate) fn entry(
    glyph: Glyph,
    name: impl Into<SharedString>,
    about: impl Into<SharedString>,
    actions: impl IntoIterator<Item = AnyElement>,
    cx: &App,
) -> gpui::Div {
    let of = cx.colours();
    div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap_x(rem(0.5))
        .gap_y(rem(0.3))
        .p(rem(0.5))
        .child(div().flex_none().text_color(of.ink_soft).child(icon(glyph)))
        .child(
            div()
                .flex_1()
                .min_w(rem(6.0))
                .child(words(name).ui(0.6, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.35)))
                .child(words(about).ui(0.53, cx).line_height(relative(1.4)).text_color(of.ink_soft)),
        )
        .child(div().ml_auto().flex().flex_none().max_w_full().items_center().gap(rem(0.35)).children(actions))
}

/// What opens under an entry.
pub(crate) fn editor(cx: &App) -> gpui::Div {
    let of = cx.colours();
    div().flex().flex_col().gap(rem(0.5)).p(rem(0.6)).border_t_1().border_color(of.line_soft).bg(of.paper_deep)
}

/// Buttons beside each other.
pub(crate) fn actions(buttons: impl IntoIterator<Item = AnyElement>) -> gpui::Div {
    div().flex().flex_wrap().items_center().gap(rem(0.35)).children(buttons)
}

/// Plain sentences in the size of the page.
pub(crate) fn sentence(text: impl Into<SharedString>, cx: &App) -> AnyElement {
    words(text).ui(0.5769, cx).line_height(relative(1.5)).text_color(cx.colours().ink_soft).into_any_element()
}

/// A control with its name above it, for those that show only what is chosen.
pub(crate) fn labelled(label: &'static str, control: impl IntoElement, cx: &App) -> AnyElement {
    div()
        .flex()
        .flex_col()
        .items_start()
        .gap(rem(0.1923))
        .child(div().mono(0.4808, cx).font_weight(dress::SEMIBOLD).text_color(cx.colours().ink_soft).child(label))
        .child(control)
        .into_any_element()
}

/// A place for one answer: its name, the control or the field, and a remark. It can be found by its name in the search.
pub(crate) fn answer(
    id: &'static str,
    label: &'static str,
    control: impl IntoElement,
    remark: &'static str,
    cx: &App,
) -> AnyElement {
    let of = cx.colours();
    let is_sought = cx.try_global::<Sought>().is_some_and(|sought| sought.id == id);
    landing(id, cx)
        .flex()
        .flex_col()
        .flex_1()
        .min_w(rem(8.0))
        .gap(rem(0.22))
        .when(is_sought, |this| this.bg(of.wash))
        .child(
            div()
                .mono(0.4808, cx)
                .font_weight(dress::SEMIBOLD)
                .line_height(relative(1.45))
                .text_color(of.ink_soft)
                .child(label),
        )
        .child(control)
        .when(!remark.is_empty(), |this| this.child(hint(remark, cx)))
        .into_any_element()
}

/// Answers beside each other, where there is room for it.
pub(crate) fn beside(answers: impl IntoIterator<Item = AnyElement>) -> AnyElement {
    div().flex().flex_wrap().items_start().gap(rem(0.7)).children(answers).into_any_element()
}
