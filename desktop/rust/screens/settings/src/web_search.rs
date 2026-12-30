//! Whether the tutor may search the web.

use gpui::{AnyElement, AnyView, App, IntoElement, Window, div, prelude::*};
use keating_frame::{change_ui_settings, ui_settings};
use keating_kit::rem;

use crate::{
    interface::Page,
    rows::{row, rows, saved_hint},
};

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw, cx)
}

fn draw(_: &mut Window, cx: &mut App) -> AnyElement {
    let search = row("settings-section-web-search").switch(ui_settings(cx).may_search, |is_on, _, cx| {
        change_ui_settings(|settings| settings.may_search = is_on, cx);
    });
    div()
        .flex()
        .flex_col()
        .gap(rem(0.55))
        .child(rows([search.into_any_element()], cx))
        .child(saved_hint(cx))
        .into_any_element()
}
