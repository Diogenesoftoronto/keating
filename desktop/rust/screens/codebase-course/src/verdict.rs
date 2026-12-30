//! What is said once there is an answer: how it went, why, the lines that settle it, and what to do next.

use gpui::{
    AnyElement, App, ClickEvent, FocusHandle, IntoElement, KeyDownEvent, Role, SharedString, Window, div, prelude::*,
    px, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, icon, rem};
use keating_screen_codebases::{
    blocks::{self, LineOf, Page},
    inline::plain,
};

use crate::{
    data::{Told, Verdict},
    excerpt::excerpt,
    parts::{doors, faint},
};

type Act = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// The ways on from an answer.
pub(crate) struct Ways {
    pub next: SharedString,
    pub on_next: Act,
    /// The words of the button that asks it once more.
    pub again: Option<(&'static str, Act)>,
}

/// The reason, the right answer in words, the code as it is written, and the lines.
pub(crate) fn settles(told: &Told, page: &Page, window: &mut Window, cx: &mut App) -> Vec<AnyElement> {
    let mut parts = Vec::new();
    if !told.key.is_empty() {
        parts.push(key(told, cx));
    }
    if let Some(written) = &told.excerpt {
        parts.push(excerpt(format!("written {}", page.id), written, None, cx));
    }
    if !told.blocks.is_empty() {
        parts.push(blocks::blocks(&told.blocks, page, window, cx).into_any_element());
    }
    if let Some(aside) = &told.aside {
        parts.push(faint(aside, cx).into_any_element());
    }
    parts
}

/// The right answer in words, for controls that cannot show it.
fn key(told: &Told, cx: &App) -> AnyElement {
    let of = cx.colours();
    let is_pairs = told.key.iter().any(|row| row.note.is_some());
    let rows = told.key.iter().enumerate().map(|(index, row)| {
        let words = div().min_w_0().child(LineOf(row.md.clone()));
        let line = div().flex().gap(rem(0.48)).ui(0.625, cx).line_height(relative(1.5));
        match &row.note {
            Some(note) => line
                .flex_col()
                .gap(px(0.0))
                .child(words.font_weight(dress::SEMIBOLD))
                .child(div().text_color(of.ink_soft).child(LineOf(note.clone()))),
            None => line
                .child(div().flex_none().mono(0.5288, cx).text_color(of.ink_faint).child(format!("{}.", index + 1)))
                .child(words),
        }
    });
    let says = told.key.iter().map(|row| match &row.note {
        Some(note) => format!("{}: {}", plain(&row.md), plain(note)),
        None => plain(&row.md),
    });
    let says = says.collect::<Vec<_>>().join("; ");
    keating_kit::named(SharedString::from(format!("key {}", told.md)), Role::List, format!("The right answer: {says}"))
        .flex()
        .flex_col()
        .gap(rem(if is_pairs { 0.34 } else { 0.17 }))
        .pl(rem(0.53))
        .border_l_2()
        .border_color(of.green)
        .children(rows)
        .into_any_element()
}

/// The answer to one question, with everything that settles it. It has the keyboard when it appears, and Enter goes on.
pub(crate) fn verdict(
    told: &Told,
    keyboard: &FocusHandle,
    page: &Page,
    ways: Ways,
    window: &mut Window,
    cx: &mut App,
) -> impl IntoElement + use<> {
    let of = cx.colours();
    let is_right = told.result == Verdict::Right;
    let (glyph, colour) = match told.glyph.as_str() {
        "check" => (Glyph::Check, of.green_deep),
        "x" => (Glyph::X, of.red),
        _ => (Glyph::Bulb, of.ink_soft),
    };
    let says = match (told.says.is_empty(), told.md.is_empty()) {
        (true, _) => told.md.clone(),
        (false, true) => format!("**{}**", told.says),
        (false, false) => format!("**{}** {}", told.says, told.md),
    };
    let words = div()
        .flex()
        .gap(rem(0.34))
        .child(div().flex_none().pt(rem(0.17)).text_color(colour).child(icon(glyph).size(14.0)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(blocks::text(&says, page, cx).text_size(rem(0.673)).line_height(relative(1.5))),
        );
    let on_next = std::rc::Rc::new(ways.on_next);
    let next = on_next.clone();
    let mut row = doors().child(
        button(SharedString::from(format!("next {}", page.id)), ways.next)
            .primary()
            .glyph(Glyph::Right)
            .on_click(move |event, window, cx| next(event, window, cx)),
    );
    if let Some((label, act)) = ways.again {
        row = row.child(
            button(SharedString::from(format!("again {}", page.id)), label).ghost().glyph(Glyph::Undo).on_click(act),
        );
    }
    if !is_right && !told.ask.is_empty() {
        let (go, ask) = (page.go.clone(), told.ask.clone());
        row = row.child(
            button(SharedString::from(format!("work {}", page.id)), "Work through it with Keating")
                .ghost()
                .glyph(Glyph::Message)
                .on_click(move |_, window, cx| {
                    for address in &ask {
                        go(address, window, cx);
                    }
                }),
        );
    }
    let handle = keyboard.clone();
    keating_kit::named(SharedString::from(format!("verdict {}", page.id)), Role::Status, plain(&says))
        .track_focus(keyboard)
        .on_key_down(move |event: &KeyDownEvent, window, cx| {
            if event.keystroke.key == "enter" && !event.is_held && handle.is_focused(window) {
                cx.stop_propagation();
                on_next(&ClickEvent::default(), window, cx);
            }
        })
        .flex()
        .flex_col()
        .gap(rem(0.48))
        .px(rem(0.62))
        .py(rem(0.53))
        .border_l(px(3.0))
        .map(|this| if is_right { this.border_color(of.green) } else { this.border_dashed().border_color(of.red) })
        .bg(of.paper_deep)
        .child(words)
        .children(settles(told, page, window, cx))
        .child(row.pt(rem(0.1)))
}
