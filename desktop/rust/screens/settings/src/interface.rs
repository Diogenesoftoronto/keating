//! How Keating looks and moves. Every choice holds at once, in every open window.

use gpui::{AnyElement, AnyView, App, AppContext as _, Context, IntoElement, Render, Window, div, prelude::*};
use keating_contracts::ui_settings::ReplyTypeface;
use keating_frame::{ActiveKeating as _, Theme, change_profile, change_ui_settings, profile, ui_settings};
use keating_kit::{ActiveLook as _, card, chip, choice, eyebrow, rem, segmented, select, still_prose};

use crate::rows::{row, rows, saved_hint};

/// A section without a state of its own: everything it shows is in the store.
pub(crate) struct Page(fn(&mut Window, &mut App) -> AnyElement);

impl Page {
    pub fn open(draw: fn(&mut Window, &mut App) -> AnyElement, cx: &mut App) -> AnyView {
        cx.new(|_| Self(draw)).into()
    }
}

impl Render for Page {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        (self.0)(window, cx)
    }
}

pub(crate) fn display(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw_display, cx)
}

fn draw_display(_: &mut Window, cx: &mut App) -> AnyElement {
    let (theme, profile) = (Theme::of(cx.keating().store.settings()), profile(cx));
    let theme = select("theme", "Theme", Theme::ALL.map(|theme| choice(theme, theme.name())), theme, |theme, _, cx| {
        theme.choose(cx.keating().store.settings());
    });
    let typeface = [
        choice(ReplyTypeface::Serif, "Reading serif"),
        choice(ReplyTypeface::Sans, "Sans"),
        choice(ReplyTypeface::Mono, "Mono"),
    ];
    let typeface =
        segmented("reply-typeface", "Reply typeface", typeface, ui_settings(cx).reply_typeface, |typeface, _, cx| {
            change_ui_settings(|settings| settings.reply_typeface = typeface, cx);
        });
    let sizes = [choice("default", "Default"), choice("large", "Large"), choice("larger", "Larger")];
    let size = ["large", "larger"].into_iter().find(|size| profile.text("textScale") == *size).unwrap_or("default");
    let size = segmented("text-size", "Text size", sizes, size, |size, _, cx| {
        change_profile(|profile| profile.set("textScale", size), cx);
    });
    let list = [
        row("theme").control(theme),
        row("reply-typeface").control(typeface),
        row("text-size").control(size),
        row("contrast").switch(profile.is("highContrast"), |is_on, _, cx| {
            change_profile(|profile| profile.set("highContrast", is_on), cx);
        }),
        row("reading-typeface").switch(profile.is("dyslexiaFriendlyFont"), |is_on, _, cx| {
            change_profile(|profile| profile.set("dyslexiaFriendlyFont", is_on), cx);
        }),
    ];
    div()
        .flex()
        .flex_col()
        .gap(rem(0.55))
        .child(rows(list.map(IntoElement::into_any_element), cx))
        .child(saved_hint(cx))
        .child(preview(cx))
        .into_any_element()
}

/// A reply as it looks now.
fn preview(cx: &App) -> impl IntoElement {
    let of = cx.colours();
    let reply = "Each paused call sits on a stack. The most recent one finishes first, so the `after` lines unwind in \
                 reverse.";
    div().flex().flex_col().gap(rem(0.45)).pt(rem(0.4)).child(eyebrow("Preview", cx)).child(
        card()
            .gap(rem(0.35))
            .bg(of.paper)
            .child(eyebrow("Keating", cx).text_color(of.ink_soft))
            .child(still_prose("preview", reply, cx))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(rem(0.3))
                    .child(chip("preview-1", "Explain another way"))
                    .child(chip("preview-2", "Quiz me")),
            ),
    )
}

pub(crate) fn motion(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw_motion, cx)
}

fn draw_motion(_: &mut Window, cx: &mut App) -> AnyElement {
    let is_reduced = profile(cx).is("reduceMotion");
    let choices = [choice(false, "Follow system"), choice(true, "Reduced")];
    let motion = segmented("motion-mode", "Motion", choices, is_reduced, |is_reduced, _, cx| {
        change_profile(|profile| profile.set("reduceMotion", is_reduced), cx);
    });
    div()
        .flex()
        .flex_col()
        .gap(rem(0.55))
        .child(rows([row("motion-mode").control(motion).into_any_element()], cx))
        .child(saved_hint(cx))
        .into_any_element()
}
