//! How a machine looks: the shelf and the arrows, the states, the events on them, and the marker.

use gpui::{Hsla, SharedString, rgb};
use keating_contracts::{
    document::chart::{Area, Point, Size},
    interactive::state_machine::{MachineRun, Route, StateKind, Task},
};
use keating_kit::{ActiveLook as _, Colours};

use super::{Aim, Plan, icons};
use crate::interactive::{
    outline::{Step, outline},
    pen::{From, Pen, Stroke, Tints, at, face, mix, stroke},
};

/// The round corners of a state.
pub(super) const CORNER: f32 = 11.0;
/// How large the marker is, with room for a finger.
pub(super) const MARKER: f32 = 32.0;

/// The colours of a machine. Each event has one of its own.
pub(super) struct Paint {
    of: Colours,
    tints: Tints,
    events: [Hsla; 8],
    bare: Hsla,
}

impl Paint {
    pub fn new(pen: &Pen) -> Self {
        let (events, bare) = if pen.cx.look().is_dark() {
            ([0x78b0f2, 0xeeb25a, 0x6fd39a, 0xb498fa, 0xf07d8f, 0x55cfd0, 0xe690c6, 0xbccb6c], 0x9aa89f)
        } else {
            ([0x2f78d0, 0xc97d12, 0x2b9257, 0x8458e8, 0xd4475d, 0x12989a, 0xbf4f94, 0x75852a], 0x7d8a82)
        };
        Self {
            of: pen.cx.colours(),
            tints: Tints::new(pen.cx),
            events: events.map(|colour| rgb(colour).into()),
            bare: rgb(bare).into(),
        }
    }

    fn event(&self, event: Option<usize>) -> Hsla {
        event.map_or(self.bare, |event| self.events[event % self.events.len()])
    }
}

/// Words with the middle of their letters at a spot.
fn centred(pen: &mut Pen, words: &SharedString, spot: Point, size: f32, colour: Hsla) {
    pen.words(words, at(spot.x, spot.y + size * 0.36), From::Middle, face(size).strong(), colour);
}

/// Everything under the states: the shelf or the input that is read, the arrows, and what the learner aims at.
pub(super) fn ground(pen: &mut Pen, run: &MachineRun, plan: &Plan, aim: Option<&Aim>, paint: &Paint) {
    let (canvas, of, tints) = (&plan.canvas, &paint.of, &paint.tints);
    let width = canvas.size.width;
    if aim.is_some_and(|aim| aim.is_shelf) {
        let shelf = Area { x: 4.0, y: 3.0, width: width - 8.0, height: canvas.top - 11.0 };
        pen.block(shelf, 10.0, Some(tints.accent.opacity(0.1)), None);
    }
    let end = canvas.top - if run.read().is_some() { 2.0 } else { 4.0 };
    pen.line(&[at(8.0, end), at(width - 8.0, end)], stroke(of.ink_soft.opacity(0.45), 1.0).dashed(3.0, 4.0));
    if let Some((input, step)) = run.read() {
        let place = run.shown_input().unwrap_or(0) + 1;
        let caption = format!("Input {place} of {}", run.machine().inputs.len()).into();
        pen.words(&caption, at(10.0, 11.0), From::Left, face(10.5), of.ink_soft);
        for (place, (event, area)) in input.events.iter().zip(canvas.tape(input)).enumerate() {
            let (now, is_read) = (place == step && run.can_step(), place < step);
            let share = if is_read { 0.45 } else { 1.0 };
            let hue = paint.event(Some(*event));
            let look = Look {
                fill: mix(hue, if now { 0.3 } else { 0.18 }, of.card).opacity(share),
                edge: stroke(hue.opacity(share), if now { 2.6 } else { 1.4 }),
                words: mix(hue, 0.4, of.ink).opacity(share),
            };
            let words = run.machine().events[*event].clone().into();
            pen.inside(at(area.x, area.y), 1.0, |pen| chip(pen, &words, area, canvas.event_size(), look));
        }
    }

    let is_checked = run.machine().task != Task::Trace && run.shown_input().is_some();
    for (arrow, route) in plan.arrows.iter().zip(&plan.routes) {
        let has = |wanted: &dyn Fn(usize) -> bool| arrow.transitions.iter().any(|one| wanted(*one));
        let is_visited = has(&|one| run.step_on(one).is_some());
        let is_wrong = has(&|one| run.is_wrong(one));
        let is_bare = !has(&|one| run.transitions()[one].event.is_some());
        let share = if is_checked && !is_visited && !is_wrong { 0.38 } else { 1.0 };
        let (line, head) = match (is_visited, is_wrong) {
            (true, _) => (stroke(tints.accent, 2.6), tints.accent),
            (_, true) => (stroke(tints.warn, 2.2), tints.warn),
            _ => (stroke(of.ink.opacity(0.52 * share), 1.6), of.ink.opacity(0.62 * share)),
        };
        let line = if is_bare { line.dashed(5.0, 4.0) } else { line };
        draw_arrow(pen, route, Some(of.paper), line, head);
    }
    let Some(aim) = aim else { return };
    if let Some((route, is_there)) = &aim.arrow {
        if *is_there {
            draw_arrow(pen, route, None, stroke(tints.accent.opacity(0.75), 3.0), tints.accent);
        } else {
            draw_arrow(pen, route, Some(of.paper), stroke(tints.accent, 2.0).dashed(6.0, 4.0), tints.accent);
        }
    }
    if let Some(ring) = aim.ring {
        let edge = stroke(tints.accent.opacity(0.85), 1.6).dashed(5.0, 4.0);
        pen.block(ring, 12.0_f32.min(ring.height / 2.0), None, Some(edge));
    }
}

/// An arrow, with its ground around it where it crosses another one.
fn draw_arrow(pen: &mut Pen, route: &Route, ground: Option<Hsla>, line: Stroke, head: Hsla) {
    let [start, first, second, end] = route.curve;
    let way = [Step::Move(start), Step::Curve(first, second, end)];
    if let Some(ground) = ground {
        pen.outline(&way, None, Some(stroke(ground, 6.0)));
    }
    pen.outline(&way, None, Some(line));
    let (sine, cosine) = (end.y - second.y).atan2(end.x - second.x).sin_cos();
    let side = |y: f32| Step::Line(at(end.x - 8.0 * cosine - y * sine, end.y - 8.0 * sine + y * cosine));
    pen.outline(&[Step::Move(end), side(4.5), side(-4.5), Step::Close], Some(head), None);
}

/// A state, with its corner in the corner of the picture. Its kind stands above it.
pub(super) fn state(pen: &mut Pen, run: &MachineRun, plan: &Plan, state: usize, paint: &Paint) {
    let (of, tints, canvas) = (&paint.of, &paint.tints, &plan.canvas);
    let one = &run.machine().states[state];
    let Size { width, height } = canvas.state;
    let (is_reached, is_trouble) = (run.is_reached(state), run.trouble() == Some(state));
    let usual = mix(of.ink, 0.42, of.line);
    let edge = match one.kind {
        Some(StateKind::Goal) => stroke(tints.accent, 1.4),
        Some(StateKind::Error) => stroke(tints.warn, 1.4).dashed(4.0, 3.0),
        Some(StateKind::Start) => stroke(usual, 1.8),
        None => stroke(usual, 1.4),
    };
    let edge = match () {
        () if is_trouble => stroke(tints.warn, 2.4),
        () if run.at() == Some(state) => Stroke { colour: tints.accent, width: 2.4, ..edge },
        () => edge,
    };
    let fill = if is_reached { mix(tints.accent, 0.12, of.card) } else { of.card };
    let area = Area { x: 0.0, y: 0.0, width, height };
    pen.block(area, CORNER, Some(fill), Some(edge));
    if one.kind == Some(StateKind::Goal) {
        let inner = Area { x: 3.5, y: 3.5, width: width - 7.0, height: height - 7.0 };
        pen.block(inner, 8.0, None, Some(stroke(mix(tints.accent, 0.7, of.line), 1.2)));
    }

    let mut left = 8.0;
    if let Some(icon) = one.icon {
        let size = if canvas.is_narrow { 15.0 } else { 17.0 };
        pen.inside(at(7.0, height / 2.0 - 8.0), size / 24.0, |pen| {
            for line in icons::lines(icon) {
                pen.outline(&outline(line), None, Some(stroke(of.ink_soft, 1.9)));
            }
        });
        left += canvas.icon();
    }
    let (lines, size) = &plan.names[state];
    let first = height / 2.0 - (lines.len() - 1) as f32 / 2.0 * (size + 2.0) + size * 0.36;
    pen.lines(lines, at(left, first), From::Left, face(*size).strong(), size + 2.0, of.ink);

    if let Some(kind) = one.kind {
        let words = match kind {
            StateKind::Start => "START",
            StateKind::Goal => "GOAL",
            StateKind::Error => "ERROR",
        };
        // An arrow that goes through these words stops beside them.
        let face = face(9.5).strong();
        let ground = Area { x: 0.0, y: -15.0, width: face.width(words, pen.window, pen.cx) + 4.0, height: 9.0 };
        pen.block(ground, 2.0, Some(of.paper), None);
        pen.words(&words.into(), at(2.0, -7.0), From::Left, face, of.ink_soft);
    }
    if one.kind == Some(StateKind::Start) {
        let (from, tip) = if canvas.is_narrow { (-16.0, 5.0) } else { (-20.0, 6.5) };
        let (line, end) = (stroke(of.ink.opacity(0.55), 1.6), at(-3.0, height / 2.0));
        pen.line(&[at(from, end.y), end], line);
        pen.tip(end, at(from, end.y), tip, line);
    }
    if is_trouble || is_reached {
        let spot = |x: f32, y: f32| at(width - 3.0 + x, y);
        let sign = stroke(of.card, 2.2);
        let colour = if is_trouble { tints.warn } else { tints.accent };
        pen.disc(spot(0.0, 0.0), 8.0, Some(colour), Some(stroke(of.paper, 2.0)));
        if is_trouble {
            pen.line(&[spot(-3.0, -3.0), spot(3.0, 3.0)], sign);
            pen.line(&[spot(3.0, -3.0), spot(-3.0, 3.0)], sign);
        } else {
            pen.line(&[spot(-3.5, 0.0), spot(-1.0, 2.6), spot(3.8, -2.6)], sign);
        }
    }
}

struct Look {
    fill: Hsla,
    edge: Stroke,
    words: Hsla,
}

impl Look {
    fn usual(hue: Hsla, of: &Colours) -> Self {
        Self { fill: mix(hue, 0.18, of.card), edge: stroke(hue, 1.4), words: mix(hue, 0.4, of.ink) }
    }
}

/// An event with its corner in the corner of the picture.
fn chip(pen: &mut Pen, words: &SharedString, Area { width, height, .. }: Area, size: f32, look: Look) {
    let area = Area { x: 0.0, y: 0.0, width, height };
    pen.block(area, height / 2.0, Some(look.fill), Some(look.edge));
    centred(pen, words, at(width / 2.0, height / 2.0), size, look.words);
}

pub(super) fn on_shelf(pen: &mut Pen, run: &MachineRun, plan: &Plan, event: usize, paint: &Paint) {
    let words = run.machine().events[event].clone().into();
    let look = Look::usual(paint.event(Some(event)), &paint.of);
    chip(pen, &words, plan.canvas.shelf[event], plan.canvas.event_size() + 0.5, look);
}

/// The event of a transition, and at which step the shown input took it.
pub(super) fn on_arrow(pen: &mut Pen, run: &MachineRun, plan: &Plan, transition: usize, paint: &Paint) {
    let (of, tints, one) = (&paint.of, &paint.tints, run.transitions()[transition]);
    let hue = paint.event(one.event);
    let usual = Look::usual(hue, of);
    let step = run.step_on(transition);
    let look = match one.event {
        None => Look { fill: of.paper, edge: usual.edge.dashed(3.0, 2.5), ..usual },
        Some(_) if one.is_given && run.can_edit() => {
            Look { fill: mix(hue, 0.08, of.card), edge: stroke(mix(hue, 0.55, of.line), 1.4), ..usual }
        }
        Some(_) => usual,
    };
    let edge = match step {
        _ if run.is_wrong(transition) => Stroke { colour: tints.warn, width: 2.2, ..look.edge },
        Some(_) => Stroke { width: 2.0, ..look.edge },
        None => look.edge,
    };
    let words = one.event.map_or_else(|| "?".into(), |event| run.machine().events[event].clone().into());
    chip(pen, &words, plan.events[transition], plan.canvas.event_size(), Look { edge, ..look });
    if let Some(step) = step {
        let middle = at(0.0, 1.0);
        pen.disc(middle, 7.5, Some(tints.accent), Some(stroke(of.paper, 1.5)));
        let face = face(9.5).bold();
        pen.words(&step.to_string().into(), at(middle.x, middle.y + 3.4), From::Middle, face, of.card);
    }
}

/// The marker in the middle of its picture. The smaller one only shows where an input is.
pub(super) fn marker(pen: &mut Pen, is_small: bool) {
    let (of, accent) = (pen.cx.colours(), Tints::new(pen.cx).accent);
    let (radius, core) = if is_small { (8.5, 3.4) } else { (10.5, 4.0) };
    let middle = at(MARKER / 2.0, MARKER / 2.0);
    pen.disc(middle, radius, Some(accent), Some(stroke(of.paper, 2.5)));
    pen.disc(middle, core, Some(of.card), None);
}
