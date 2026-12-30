//! What Keating's sounds may do: whether they play, which of them, and how loud each kind is.

use gpui::{AnyElement, AnyView, App, SharedString, Window, div, prelude::*};
use keating_contracts::sound::{SoundCategory, SoundSettings};
use keating_frame::{change_ui_settings, ui_settings};
use keating_kit::{Dress as _, Glyph, button, choice, rem, segmented, slider};

use crate::{
    interface::Page,
    rows::{ROWS, row, rows, saved_hint},
};

/// What a kind sounds like, for its Preview button and for the slider when it is let go.
fn example(category: SoundCategory) -> (&'static str, &'static str, &'static str) {
    match category {
        SoundCategory::Interface => ("sound-interface", "chat.send", "interface sounds"),
        SoundCategory::Learning => ("sound-learning", "quiz.correct", "answer sounds"),
        SoundCategory::Companion => ("sound-companion", "companion.happy", "companion sounds"),
        SoundCategory::Games => ("sound-games", "arcade.start", "game sounds"),
        SoundCategory::Music => ("sound-music", "arcade.win", "music"),
    }
}

/// Saves a choice, and lets the next sound follow it at once.
fn change(change: impl FnOnce(&mut SoundSettings), cx: &mut App) {
    change_ui_settings(|settings| change(&mut settings.sound), cx);
    keating_sound::configure(ui_settings(cx).sound);
}

/// A volume from 0 to 100. Letting go of it plays the example, so that the change can be heard.
fn volume(
    id: &'static str,
    value: f64,
    is_on: bool,
    cue: &'static str,
    set: impl Fn(&mut SoundSettings, f64) + 'static,
    cx: &App,
) -> AnyElement {
    let label = ROWS.iter().find(|setting| setting.id == id).map_or("", |setting| setting.label);
    let slide = slider(SharedString::from(format!("{id}-volume")), label, value as f32, move |value, _, cx| {
        change(|sound| set(sound, f64::from(value)), cx);
    });
    div()
        .flex()
        .items_center()
        .gap(rem(0.4))
        .child(
            div()
                .w(rem(6.5))
                .flex()
                .child(slide.step(5.0).disabled(!is_on).on_settle(move |_, _, _| keating_sound::preview(cue))),
        )
        .child(
            div()
                .min_w(rem(1.35))
                .text_right()
                .mono(0.56, cx)
                .when(!is_on, |this| this.opacity(0.45))
                .child(format!("{value}%")),
        )
        .into_any_element()
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    Page::open(draw, cx)
}

fn draw(_: &mut Window, cx: &mut App) -> AnyElement {
    let sound = ui_settings(cx).sound;
    let is_on = !sound.muted;
    let off = (!is_on).then_some("Turn sound on to choose what plays and how loud.");
    let choices = [choice(false, "Everything"), choice(true, "Essential only")];
    let plays = segmented("what-plays", "What plays", choices, sound.essential_only, |essential_only, _, cx| {
        change(|sound| sound.essential_only = essential_only, cx);
    });
    let mut list = vec![
        row("sound").why(off).switch(is_on, |is_on, _, cx| {
            change(|sound| sound.muted = !is_on, cx);
            if is_on {
                keating_sound::preview("chat.reply.complete");
            }
        }),
        row("sound-essential").control(plays.disabled(!is_on)),
        row("sound-volume").control(volume(
            "sound-volume",
            sound.volume,
            is_on,
            "quiz.correct",
            |sound, volume| sound.volume = volume,
            cx,
        )),
    ];
    list.extend(SoundCategory::ALL.map(|category| {
        let (id, cue, name) = example(category);
        let set = move |sound: &mut SoundSettings, level| sound.levels.set(category, level);
        row(id).control(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .child(volume(id, sound.levels.of(category), is_on, cue, set, cx))
                .child(
                    button(SharedString::from(format!("{id}-preview")), "Preview")
                        .small()
                        .glyph(Glyph::Speaker)
                        .named(format!("Preview {name}"))
                        .disabled(!is_on)
                        .on_click(move |_, _, _| keating_sound::preview(cue)),
                ),
        )
    }));
    div()
        .flex()
        .flex_col()
        .gap(rem(0.55))
        .child(rows(list.into_iter().map(IntoElement::into_any_element), cx))
        .child(saved_hint(cx))
        .into_any_element()
}
