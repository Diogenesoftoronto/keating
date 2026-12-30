//! A remark that stands out: something to know, a hint, a check, a warning.

use gpui::{App, ElementId, IntoElement, Role, div, prelude::*, px};
use keating_contracts::document::{Callout, Tone};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, icon, rem, still_prose};

pub(crate) fn callout(callout: &Callout, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let (glyph, colour, kind) = match callout.tone {
        Tone::Info => (Glyph::Info, of.series[0], "Info"),
        Tone::Hint => (Glyph::Bulb, of.amber, "Hint"),
        Tone::Check => (Glyph::Check, of.green, "Check"),
        Tone::Warning => (Glyph::Alert, of.amber, "Warning"),
    };
    let title = callout.title.clone().map(|title| div().ui(0.625, cx).font_weight(dress::SEMIBOLD).child(title));
    div()
        .id(ElementId::Name(format!("callout {}", callout.id).into()))
        .role(Role::Note)
        .aria_label(kind)
        .flex()
        .items_start()
        .gap(rem(0.38))
        .py(rem(0.36))
        .px(rem(0.52))
        .border_l(px(3.0))
        .border_color(colour)
        .child(div().flex_none().mt(px(2.0)).text_color(colour).child(icon(glyph).size(16.0)))
        .child(
            div().flex_1().min_w_0().children(title).child(
                still_prose(
                    ElementId::Name(format!("callout text {}", callout.id).into()),
                    callout.markdown.clone(),
                    cx,
                )
                .text_size(rem(0.625)),
            ),
        )
}
