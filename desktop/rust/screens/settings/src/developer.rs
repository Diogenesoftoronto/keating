//! More of what happens in a lesson, for those who want to see it.

use gpui::{AnyElement, AnyView, App, IntoElement, Window, div, prelude::*};
use keating_frame::{change_ui_settings, ui_settings};
use keating_kit::{hint, rem};

use crate::{
    interface::Page,
    rows::{row, rows, saved_hint},
};

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw, cx)
}

fn draw(_: &mut Window, cx: &mut App) -> AnyElement {
    let settings = ui_settings(cx);
    let mut list = vec![
        row("showToolUi").switch(settings.show_tool_ui, |is_on, _, cx| {
            change_ui_settings(|settings| settings.show_tool_ui = is_on, cx);
        }),
        row("showReasoning").switch(settings.show_reasoning, |is_on, _, cx| {
            change_ui_settings(|settings| settings.show_reasoning = is_on, cx);
        }),
    ];
    if settings.show_reasoning {
        list.push(row("autoExpandReasoning").switch(settings.auto_expand_reasoning, |is_on, _, cx| {
            change_ui_settings(|settings| settings.auto_expand_reasoning = is_on, cx);
        }));
    }
    let list = list.into_iter().map(IntoElement::into_any_element);
    div()
        .flex()
        .flex_col()
        .gap(rem(0.55))
        .child(rows(list, cx))
        .when(!settings.show_reasoning, |this| {
            this.child(hint("Turn on Show reasoning to have it opened by itself.", cx))
        })
        .child(saved_hint(cx))
        .into_any_element()
}
