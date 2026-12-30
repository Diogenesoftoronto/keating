//! A number line with the tutor's marks and hops, and a point that the learner moves.

use std::{rc::Rc, time::Duration};

use gpui::{
    AnyElement, App, Context, IntoElement, Role, SharedString, Window,
    base::{
        A11yDisabledExt as _,
        motion::{Transition, transition},
    },
    div,
    prelude::*,
    px,
};
use keating_contracts::document::{
    chart::{Area, Point},
    manipulative::{Jump, Mark, NumberLine, State, shown},
};
use keating_kit::{ActiveLook as _, Colours, hint, named, pattern, rem};

use super::ManipulativeView;
use crate::{
    fitted::fitted,
    outline::Step,
    pen::{Face, From, Pen, at, face, picture, stroke, zoom},
    slide::Slide,
};

/// The numbers begin and end so far from the sides. Like all lengths here, it counts in the web app's pixels.
const SIDE: f32 = 19.0;
/// So far the axis goes on beyond them.
const BEYOND: f32 = 12.5;
/// Half as wide as the learner's point.
const HALF: f32 = 7.3;
/// How high the longest hop is.
const HOP: f32 = 38.0;
/// The middle of the first row of labels is so far above the axis, and the next row is so much higher.
const FIRST: f32 = 20.5;
const ROW: f32 = 13.0;
const LABEL: Face = face(10.4).mono();
const HOP_LABEL: Face = face(11.4).mono().strong();
const GLIDE: Duration = Duration::from_millis(120);

/// Where everything stands on a line so wide.
struct Plan {
    width: f32,
    /// How far down the axis is.
    axis: f32,
    /// The ticks that have a number.
    numbers: Vec<usize>,
    hops: Vec<Hop>,
    /// The label of each mark.
    labels: Vec<Option<Slip>>,
}

struct Hop {
    from: f32,
    to: f32,
    height: f32,
    label: Option<Slip>,
}

/// Words with paper behind them, so that no line runs through. Its place counts from the axis.
struct Slip {
    words: SharedString,
    face: Face,
    paper: Area,
}

impl Slip {
    fn new(words: SharedString, middle: Point, face: Face, window: &Window, cx: &App) -> Self {
        let (width, height) = (face.width(&words, window, cx) + 5.0, face.size + 1.0);
        let paper = Area { x: middle.x - width / 2.0, y: middle.y - height / 2.0, width, height };
        Self { words, face, paper }
    }

    fn touches(&self, other: &Self) -> bool {
        let (one, two) = (self.paper, other.paper);
        let is_beside = one.x + one.width + 3.0 <= two.x || two.x + two.width + 3.0 <= one.x;
        !is_beside && one.y < two.y + two.height && two.y < one.y + one.height
    }

    fn draw(&self, pen: &mut Pen, axis: f32, colour: gpui::Hsla) {
        let ground = Area { y: axis + self.paper.y, ..self.paper };
        let middle = at(ground.x + ground.width / 2.0, ground.y + ground.height / 2.0 + 0.36 * self.face.size);
        let paper = pen.cx.colours().paper;
        pen.block(ground, 0.0, Some(paper), None);
        pen.words(&self.words, middle, From::Middle, self.face, colour);
    }
}

fn words(label: &Option<String>) -> Option<SharedString> {
    label.clone().filter(|label| !label.is_empty()).map(Into::into)
}

fn number_face(line: &NumberLine) -> Face {
    face(if line.ticks().len() > 21 { 10.4 } else { 12.5 }).mono()
}

/// How far to the right a number stands.
fn along(line: &NumberLine, value: f64, width: f32) -> f32 {
    SIDE + line.scale().share(value) as f32 * (width - 2.0 * SIDE)
}

impl Plan {
    fn new(line: &NumberLine, width: f32, window: &Window, cx: &App) -> Self {
        let (ticks, face) = (line.ticks(), number_face(line));
        let last = ticks.len() - 1;
        let gap = (width - 2.0 * SIDE) / last as f32;
        let widest = ticks.iter().map(|tick| face.width(&shown(*tick), window, cx)).fold(0.0, f32::max);
        // The last tick and the marked ones always have a number, and of the others as many as there is room for.
        let is_marked = |tick: &f64| line.marks.iter().any(|mark| shown(mark.value) == shown(*tick));
        let sure: Vec<_> = (0..ticks.len()).filter(|place| *place == last || is_marked(&ticks[*place])).collect();
        let usual = match ticks.len() {
            ..=21 => 1,
            22..=31 => 2,
            _ => 5,
        };
        let mut every = line.label_every.unwrap_or(usual) as usize;
        while every < last && every as f32 * gap < widest + 6.0 {
            every *= 2;
        }
        let has_room = |place: usize| sure.iter().all(|other| place.abs_diff(*other) as f32 * gap >= widest + 4.0);
        let numbers = |place: &usize| sure.contains(place) || (place.is_multiple_of(every) && has_room(*place));

        let longest = line.jumps.iter().map(|jump| (jump.to - jump.from).abs()).fold(0.0, f64::max);
        let hop = |jump: &Jump| {
            let (from, to) = (along(line, jump.from, width), along(line, jump.to, width));
            // A hop inside of another one is lower, so that both can be told apart.
            let height = HOP * (0.5 + 0.5 * ((jump.to - jump.from).abs() / longest) as f32);
            let top = at((from + to) / 2.0, -height);
            Hop {
                from,
                to,
                height,
                label: words(&jump.label).map(|label| Slip::new(label, top, HOP_LABEL, window, cx)),
            }
        };
        let hops: Vec<_> = line.jumps.iter().map(hop).collect();

        // A label that would touch other words stands a row higher.
        let mut order: Vec<_> = (0..line.marks.len()).collect();
        order.sort_by(|one, two| line.marks[*one].value.total_cmp(&line.marks[*two].value));
        let mut labels: Vec<Option<Slip>> = line.marks.iter().map(|_| None).collect();
        for mark in order {
            let Some(label) = words(&line.marks[mark].label) else { continue };
            let mut slip = Slip::new(label, at(along(line, line.marks[mark].value, width), -FIRST), LABEL, window, cx);
            slip.paper.x = slip.paper.x.min(width - slip.paper.width).max(0.0);
            let taken = || hops.iter().filter_map(|hop| hop.label.as_ref()).chain(labels.iter().flatten());
            while taken().any(|other| slip.touches(other)) {
                slip.paper.y -= ROW;
            }
            labels[mark] = Some(slip);
        }
        let slips = hops.iter().filter_map(|hop| hop.label.as_ref()).chain(labels.iter().flatten());
        let highest = slips.map(|slip| -slip.paper.y).chain(hops.iter().map(|hop| hop.height)).fold(24.0, f32::max);
        Self { width, axis: 10.0 + highest, numbers: (0..ticks.len()).filter(numbers).collect(), hops, labels }
    }
}

/// What the tutor drew.
fn draw_line(pen: &mut Pen, line: &NumberLine, plan: &Plan) {
    let (of, axis) = (pen.cx.colours(), plan.axis);
    let x = |value: f64| along(line, value, plan.width);
    for Hop { from, to, height, .. } in &plan.hops {
        let top = axis - height * 4.0 / 3.0;
        let third = (to - from) / 3.0;
        let curve = Step::Curve(at(from + third, top), at(to - third, top), at(*to, axis));
        pen.outline(&[Step::Move(at(*from, axis)), curve], None, Some(stroke(of.amber, 2.0)));
    }
    let marks = || line.marks.iter().zip(&plan.labels);
    for (mark, label) in marks() {
        // A thin line leads from a label in a higher row to its mark.
        if let Some(foot) = label.as_ref().map(|label| label.paper.y + label.paper.height).filter(|foot| *foot < -FIRST)
        {
            pen.line(&[at(x(mark.value), axis), at(x(mark.value), axis + foot)], stroke(of.ink_faint, 1.0));
        }
    }

    let (left, right) = (SIDE - BEYOND, plan.width - SIDE + BEYOND);
    pen.block(Area { x: left, y: axis - 1.0, width: right - left, height: 2.0 }, 0.0, Some(of.ink), None);
    for (tip, way) in [(left - 4.0, 1.0), (right + 4.0, -1.0)] {
        let back = tip + way * 5.0;
        let steps = [Step::Move(at(tip, axis)), Step::Line(at(back, axis - 4.6)), Step::Line(at(back, axis + 4.6))];
        pen.outline(&[&steps[..], &[Step::Close]].concat(), Some(of.ink), None);
    }
    for (place, tick) in line.ticks().into_iter().enumerate() {
        let has_number = plan.numbers.contains(&place);
        let (width, reach, colour) = if has_number { (2.0, 7.0, of.ink) } else { (1.0, 5.0, of.ink_soft) };
        let area = Area { x: x(tick) - width / 2.0, y: axis - reach, width, height: 2.0 * reach };
        pen.block(area, 0.0, Some(colour), None);
        if has_number {
            pen.words(&shown(tick).into(), at(x(tick), axis + 20.0), From::Middle, number_face(line), of.ink);
        }
    }
    for Hop { to, .. } in &plan.hops {
        // The tip comes from above, as the hop does.
        let steps = [at(-4.2, -11.5), at(4.2, -11.5), at(0.0, -4.0)].map(|off| at(to + off.x, axis + off.y));
        let steps = [Step::Move(steps[0]), Step::Line(steps[1]), Step::Line(steps[2]), Step::Close];
        pen.outline(&steps, Some(of.amber), None);
    }
    for label in plan.hops.iter().filter_map(|hop| hop.label.as_ref()) {
        label.draw(pen, axis, of.ink);
    }
    for (mark, label) in marks() {
        pen.disc(at(x(mark.value), axis), 5.0, Some(of.ink), None);
        if let Some(label) = label {
            label.draw(pen, axis, of.ink_soft);
        }
    }
}

/// The learner's own point, with its number.
fn draw_point(pen: &mut Pen, x: f32, axis: f32, number: Option<SharedString>, has_keyboard: bool, of: Colours) {
    let spot = at(x, axis);
    let rings = [(4.0, has_keyboard, of.green_deep), (2.0, true, of.paper), (0.0, true, of.green_deep)];
    for (more, _, colour) in rings.into_iter().filter(|(_, is_there, _)| *is_there) {
        pen.disc(spot, HALF + more, Some(colour), None);
    }
    if let Some(number) = number {
        let slip = Slip::new(number, at(x, -20.0), face(12.5).mono().bold(), pen.window, pen.cx);
        slip.draw(pen, axis, of.green_deep);
    }
}

pub(super) fn draw(
    view: &ManipulativeView,
    line: &NumberLine,
    window: &mut Window,
    cx: &mut Context<ManipulativeView>,
) -> AnyElement {
    let (of, zoom, is_free) = (cx.colours(), zoom(window), view.is_open);
    let line = Rc::new(line.clone());
    let point = match (&view.state, &view.given.prompt) {
        (State::NumberLine { value }, Some(prompt)) => Some((*value, prompt.clone())),
        _ => None,
    };
    let point = point.map(|(value, prompt)| {
        let (moving, moved) = (cx.entity(), line.clone());
        let on_change = Rc::new(move |value: f64, _: &mut Window, cx: &mut App| {
            let value = moved.nearest(value);
            moving.update(cx, |view, cx| view.change(|state| *state = State::NumberLine { value }, cx));
        });
        let slide = Slide::new("point", line.scale(), value, HALF, on_change, window, cx).page(5.0);
        let share = line.scale().share(value) as f32;
        (slide, transition(("point", "glide"), share, Transition::new(GLIDE), window, cx), prompt)
    });
    let is_task = point.is_some();

    let plan = {
        let line = line.clone();
        move |width: f32, window: &mut Window, cx: &mut App| Plan::new(&line, width, window, cx)
    };
    let name = line.in_words();
    let drawn = fitted(
        plan,
        |plan| plan.axis + 30.0,
        move |plan, window, cx| {
            let place = |plan: &Plan, share: f32| SIDE + share * (plan.width - 2.0 * SIDE);
            let shown_point = point.as_ref().map(|(slide, share, _)| {
                // Where the tutor's label stands, the number is only below the line.
                let is_labelled = |mark: &Mark| words(&mark.label).is_some() && shown(mark.value) == shown(slide.value);
                let number = (!line.marks.iter().any(is_labelled)).then(|| shown(slide.value).into());
                (place(&plan, *share), number, slide.has_keyboard(window, cx))
            });
            let drawing = {
                let (line, plan) = (line.clone(), plan.clone());
                picture(zoom, move |pen| {
                    draw_line(pen, &line, &plan);
                    if let Some((x, number, has_keyboard)) = shown_point {
                        draw_point(pen, x, plan.axis, number, has_keyboard, of);
                    }
                })
            };
            let Some((slide, _, prompt)) = point else { return div().size_full().child(drawing).into_any_element() };
            let rail = div().absolute().top_0().bottom_0().left(px(SIDE * zoom)).right(px(SIDE * zoom));
            slide
                .control("point", "Your point on the number line", shown(slide.value).into(), is_free, cx)
                .aria_description(prompt)
                .relative()
                .size_full()
                .child(drawing)
                .when(is_free, |this| this.child(rail.child(slide.rail())))
                .a11y_disabled(!is_free)
                .into_any_element()
        },
    );
    let stage = named("line", if is_task { Role::Figure } else { Role::Image }, name)
        .relative()
        .rounded(rem(0.1923))
        .overflow_hidden()
        .bg(of.paper)
        .child(pattern::grid(cx))
        .child(drawn);
    let how =
        is_task.then(|| hint("Press the line or use the arrow keys to move your point.", cx).text_color(of.ink_soft));
    div().flex().flex_col().gap(rem(0.34)).child(stage).children(how).into_any_element()
}
