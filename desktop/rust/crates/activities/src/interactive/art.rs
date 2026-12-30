//! The drawings that a tutor puts on a board, in the colours of the theme.

use gpui::{FontWeight, Hsla};
use keating_contracts::{
    document::chart::{Area, Point},
    interactive::sort_board::{Anchor, Drawing, Form, Shape, Tone},
};
use keating_kit::{ActiveLook as _, Colours};

use super::{
    outline::outline,
    pen::{Face, Family, From, Pen, Tints, at, mix, stroke},
};

/// Draws it with its corner at this spot, some times as large as its own measures.
pub(crate) fn draw(pen: &mut Pen, drawing: &Drawing, corner: Point, scale: f32) {
    let (of, tints) = (pen.cx.colours(), Tints::new(pen.cx));
    pen.inside(corner, scale, |pen| {
        for one in &drawing.shapes {
            shape(pen, one, |tone| colour(tone, &of, &tints));
        }
    });
}

fn colour(tone: Tone, of: &Colours, tints: &Tints) -> Hsla {
    match tone {
        Tone::Ink => of.ink,
        Tone::Muted => of.ink_soft,
        Tone::Line => of.line,
        Tone::Soft => mix(tints.accent, 0.13, of.paper),
        Tone::Paper => of.paper,
        Tone::Accent => tints.accent,
        Tone::C1 => tints.series[0],
        Tone::C2 => tints.series[1],
        Tone::C3 => tints.series[2],
        Tone::C4 => tints.series[3],
        Tone::C5 => tints.series[4],
        Tone::C6 => tints.series[5],
    }
}

fn shape(pen: &mut Pen, shape: &Shape, colour: impl Fn(Tone) -> Hsla) {
    let colour = |tone| colour(tone).opacity(shape.opacity as f32);
    let fill = shape.fill.map(colour);
    let edge = shape.stroke.map(|tone| {
        let edge = stroke(colour(tone), shape.width as f32);
        if shape.is_dashed { edge.dashed(3.5, 3.0) } else { edge }
    });
    let spot = |x: f64, y: f64| at(x as f32, y as f32);
    match &shape.form {
        Form::Circle { x, y, radius } => pen.disc(spot(*x, *y), *radius as f32, fill, edge),
        Form::Ellipse { x, y, radii: [across, down] } => {
            let Point { x, y } = spot(x - across, y - down);
            let area = Area { x, y, width: 2.0 * *across as f32, height: 2.0 * *down as f32 };
            pen.oval(area, fill, edge);
        }
        Form::Rectangle { x, y, width, height, corner } => {
            let Point { x, y } = spot(*x, *y);
            pen.block(Area { x, y, width: *width as f32, height: *height as f32 }, *corner as f32, fill, edge);
        }
        Form::Path(commands) => pen.outline(&outline(commands), fill, edge),
        Form::Text { x, y, words, size, weight, anchor } => {
            let from = match anchor {
                Anchor::Start => From::Left,
                Anchor::Middle => From::Middle,
                Anchor::End => From::Right,
            };
            let face = Face { size: *size as f32, weight: FontWeight(*weight as f32), family: Family::default() };
            if let Some(ink) = fill {
                pen.words(&words.clone().into(), spot(*x, *y), from, face, ink);
            }
        }
    }
}
