//! A clock with two hands.

use std::{f32::consts::TAU, time::Duration};

use gpui::{
    AnyElement, Context, IntoElement, Role, Window,
    base::motion::{Transition, transition},
    div,
    prelude::*,
    px,
};
use keating_contracts::document::{chart::Point, manipulative::State};
use keating_kit::{ActiveLook as _, Glyph, icon_button, named, rem};

use super::ManipulativeView;
use crate::{
    aloud::aloud_if,
    parts::fact,
    pen::{From, Pen, at, face, picture, stroke, zoom},
};

/// The web app draws a clock that is 200 pixels wide, and shows it in this size.
const SIZE: f32 = 0.78;
const GLIDE: Duration = Duration::from_millis(150);

/// The angles of both hands in degrees. From where they are, they take the shorter way.
pub(super) fn turned(hands: [f32; 2], state: &State) -> [f32; 2] {
    let State::Clock { hour, minute } = *state else { return hands };
    let minute = minute as f32;
    let wanted = [((hour % 12) as f32 + minute / 60.0) * 30.0, minute * 6.0];
    [0, 1].map(|hand| wanted[hand] + ((hands[hand] - wanted[hand]) / 360.0).round() * 360.0)
}

pub(super) fn draw(view: &ManipulativeView, window: &mut Window, cx: &mut Context<ManipulativeView>) -> AnyElement {
    let zoom = zoom(window);
    let [hour, minute] = ["hour", "minute"].map(|hand| (hand, view.hands[usize::from(hand == "minute")]));
    let hands =
        [hour, minute].map(|(hand, angle)| transition((hand, "turn"), angle, Transition::new(GLIDE), window, cx));
    let time = view.given.in_short(&view.state);
    let name = if view.is_task() { format!("Your clock shows {time}") } else { format!("A clock showing {time}") };
    let face = named("face", Role::Image, name)
        .relative()
        .flex_none()
        .size(px(200.0 * SIZE * zoom))
        .child(picture(zoom, move |pen| pen.inside(at(0.0, 0.0), SIZE, |pen| draw_clock(pen, hands))));
    let control = |hand: &'static str, name: &'static str, steps: [(&'static str, Glyph, i64); 2]| {
        let steps = steps.map(|(label, glyph, minutes)| {
            icon_button(label, glyph, label)
                .small()
                .disabled(!view.is_open)
                .on_click(cx.listener(move |view, _, _, cx| view.change(|state| state.turn(minutes), cx)))
        });
        named(hand, Role::Group, hand)
            .flex()
            .items_center()
            .gap(rem(0.2))
            .child(fact(name, cx).min_w(rem(2.6)))
            .children(steps)
    };
    let controls = view.is_task().then(|| {
        let minutes = [("Five minutes back", Glyph::Minus, -5), ("Five minutes forward", Glyph::Plus, 5)];
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(control("Hour hand", "Hour", [("Hour back", Glyph::Minus, -60), ("Hour forward", Glyph::Plus, 60)]))
            .child(control("Minute hand", "Minutes", minutes))
    });
    let face = aloud_if(view.has_begun, face);
    div().flex().flex_wrap().items_center().gap(rem(0.7)).child(face).children(controls).into_any_element()
}

fn draw_clock(pen: &mut Pen, hands: [f32; 2]) {
    let of = pen.cx.colours();
    // The spot that is so far from the middle, in the direction of an angle.
    let spot = |degrees: f32, distance: f32| -> Point {
        let (sine, cosine) = (degrees / 360.0 * TAU).sin_cos();
        at(100.0 + sine * distance, 100.0 - cosine * distance)
    };
    pen.disc(spot(0.0, 0.0), 96.0, Some(of.paper_deep), Some(stroke(of.ink, 3.0)));
    for minute in 0..60_u8 {
        let (from, line) =
            if minute.is_multiple_of(5) { (80.0, stroke(of.ink, 3.0)) } else { (86.0, stroke(of.ink_soft, 1.5)) };
        let degrees = f32::from(minute) * 6.0;
        pen.line(&[spot(degrees, from), spot(degrees, 90.0)], line);
    }
    for hour in 1..=12_u8 {
        let middle = spot(f32::from(hour) * 30.0, 66.0);
        let words = hour.to_string().into();
        pen.words(&words, at(middle.x, middle.y + 0.36 * 17.0), From::Middle, face(17.0).strong(), of.ink);
    }
    for (degrees, back, length, line) in
        [(hands[0], -8.0, 44.0, stroke(of.ink, 7.0)), (hands[1], -10.0, 72.0, stroke(of.green_deep, 4.0))]
    {
        pen.line(&[spot(degrees, back), spot(degrees, length)], line);
    }
    pen.disc(spot(0.0, 0.0), 5.0, Some(of.ink), None);
}
