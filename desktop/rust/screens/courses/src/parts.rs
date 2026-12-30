//! Small pieces that the pages of this screen share.

use gpui::{App, Entity, Role, div, prelude::*};
use keating_contracts::learning::anki::thousands;
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, Glyph, icon, icon_button, named, rem};

use crate::desk::Desk;

/// `1 card`, `1,200 cards`.
pub fn count(count: usize, thing: &str) -> String {
    let ending = if count == 1 { "" } else { "s" };
    format!("{} {thing}{ending}", thousands(count))
}

/// What came of the last thing the learner did, along the bottom of the window.
pub fn notice(desk: &Entity<Desk>, cx: &App) -> Option<impl IntoElement + use<>> {
    let (notice, of) = (desk.read(cx).notice.clone()?, cx.colours());
    let (role, colour, glyph) = if notice.is_problem {
        (Role::Alert, of.amber, Glyph::Alert)
    } else {
        (Role::Status, of.green_deep, Glyph::Check)
    };
    let desk = desk.clone();
    let dismiss = icon_button("dismiss", Glyph::X, "Dismiss").small().on_click(move |_, _, cx| {
        desk.update(cx, |desk, cx| {
            desk.notice = None;
            cx.notify();
        });
    });
    let line = named("notice", role, notice.words.clone())
        .flex_none()
        .flex()
        .items_center()
        .gap(rem(0.34))
        .px(rem(1.0))
        .py(rem(0.35))
        .border_t_1()
        .border_color(of.line)
        .bg(of.paper)
        .ui(0.5769, cx)
        .child(div().flex_none().text_color(colour).child(icon(glyph)))
        .child(div().flex_1().min_w_0().child(notice.words))
        .child(dismiss);
    Some(if notice.is_problem { line.aloud_at_once() } else { line.aloud() })
}

/// One name out of several sentences, for a screen reader.
pub fn sentences<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
    let mut name = String::new();
    for part in parts.into_iter().map(str::trim).filter(|part| !part.is_empty()) {
        name.push_str(match name.chars().last() {
            None => "",
            Some('.' | '?' | '!' | '…' | ':') => " ",
            Some(_) => ". ",
        });
        name.push_str(part);
    }
    name
}
