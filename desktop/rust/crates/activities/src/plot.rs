//! What one number does while another one changes: a dot for each setting, and where the learner is now.

use std::rc::Rc;

use gpui::{
    App, Context, ElementId, Entity, FocusHandle, Hsla, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, RenderOnce, Role, SharedString, Subscription, Window, div, prelude::*, relative,
};
use keating_contracts::document::chart::{Area, Point};
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, dress, named, pattern, rem};

use crate::{
    aloud::aloud,
    pen::{Face, From, Ground, Pen, Stroke, at, face, picture, stroke, zoom},
};

/// The column at the right, for the last number.
const SIDE: f32 = 60.0;
/// From so many dots on they are small.
const MANY: usize = 25;
const SMALL: Face = face(10.0).mono();

#[derive(Clone)]
pub(crate) struct Axis {
    pub name: SharedString,
    /// Writes a number with its unit.
    pub format: Rc<dyn Fn(f64) -> String>,
}

#[derive(IntoElement)]
pub(crate) struct Plot {
    pub id: ElementId,
    /// What the dots show, in a word.
    pub label: SharedString,
    pub across: Axis,
    pub up: Axis,
    /// Where the axis at the bottom begins and ends, and what stands there.
    pub range: [f64; 2],
    pub ends: [SharedString; 2],
    /// From left to right.
    pub points: Rc<[[f64; 2]]>,
    pub now: Option<[f64; 2]>,
}

struct State {
    focus: FocusHandle,
    ground: Ground,
    /// The dot that the learner reads, and whether the keyboard led there.
    read: Option<(usize, bool)>,
    _leaving: Subscription,
}

impl State {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let focus = cx.focus_handle().tab_stop(true);
        let _leaving = cx.on_blur(&focus, window, |state, _, cx| state.show(None, cx));
        Self { focus, ground: Ground::default(), read: None, _leaving }
    }

    fn show(&mut self, read: Option<(usize, bool)>, cx: &mut Context<Self>) {
        if self.read != read {
            self.read = read;
            cx.notify();
        }
    }
}

/// What stands in the place of the dots, when there are none.
fn nothing(cx: &App) -> impl IntoElement + use<> {
    let (title, hint) = ("No finite values at these settings.", "Try another output or adjust a control.");
    named("nothing", Role::Status, format!("{title} {hint}"))
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .h(rem(6.3))
        .mt(rem(0.5))
        .mb(rem(0.3))
        .child(div().px(rem(0.14)).bg(cx.colours().paper).font_weight(dress::SEMIBOLD).child(title))
        .child(div().px(rem(0.14)).bg(cx.colours().paper).text_color(cx.colours().ink_soft).child(hint))
        .aloud()
}

/// Where the numbers stand on the paper, from 0 to 1.
#[derive(Clone, Copy)]
struct Measure {
    across: [f64; 2],
    up: [f64; 2],
}

fn share(value: f64, [least, most]: [f64; 2]) -> f32 {
    if most > least { ((value - least) / (most - least)).clamp(0.0, 1.0) as f32 } else { 0.5 }
}

impl Measure {
    fn spot(&self, [x, y]: [f64; 2], width: f32, height: f32) -> Point {
        at(share(x, self.across) * width, (1.0 - share(y, self.up)) * height)
    }
}

impl Plot {
    fn measure(&self) -> Measure {
        let heights = || self.points.iter().chain(&self.now).map(|point| point[1]);
        Measure {
            across: self.range,
            up: [heights().fold(f64::INFINITY, f64::min), heights().fold(f64::NEG_INFINITY, f64::max)],
        }
    }

    fn words(&self, [x, y]: [f64; 2]) -> SharedString {
        format!("{}, {}, {}", self.label, (self.across.format)(x), (self.up.format)(y)).into()
    }

    /// The dot closest to a place across.
    fn nearest(&self, place: f32) -> Option<usize> {
        let far = |point: &[f64; 2]| (share(point[0], self.range) - place).abs();
        let all = self.points.iter().enumerate();
        all.min_by(|one, two| far(one.1).total_cmp(&far(two.1))).map(|(place, _)| place)
    }
}

/// Words on a slip of paper, so that no line runs through them. The spot is in the middle of one of its sides.
fn slip(pen: &mut Pen, words: &SharedString, spot: Point, from: From, face: Face, [ink, ground]: [Hsla; 2]) {
    let width = face.width(words, pen.window, pen.cx) + 6.0;
    let x = match from {
        From::Left => spot.x,
        From::Middle => spot.x - width / 2.0,
        From::Right => spot.x - width,
    };
    pen.block(Area { x, y: spot.y - 6.5, width, height: 13.0 }, 0.0, Some(ground), None);
    pen.words(words, at(x + 3.0, spot.y + 0.36 * face.size), From::Left, face, ink);
}

fn square(pen: &mut Pen, middle: Point, size: f32, fill: Hsla, edge: Option<Stroke>) {
    let area = Area { x: middle.x - size / 2.0, y: middle.y - size / 2.0, width: size, height: size };
    pen.block(area, 0.0, Some(fill), edge);
}

impl Plot {
    fn draw(&self, read: Option<usize>, pen: &mut Pen) {
        let (of, measure) = (pen.cx.colours(), self.measure());
        let (width, height) = (pen.size.width - SIDE, pen.size.height);
        let upright = |x: f32| [at(x, 0.0), at(x, height)];
        for part in [0.0, 0.5, 1.0] {
            let area = Area { x: 0.0, y: (part * height).round(), width, height: 1.0 };
            pen.block(area, 0.0, Some(of.line_soft), None);
        }
        let size = if self.points.len() < MANY { 7.0 } else { 4.0 };
        let dots: Vec<_> = self.points.iter().map(|point| measure.spot(*point, width, height)).collect();
        for dot in &dots {
            square(pen, *dot, size, of.green_deep, None);
        }
        if let Some((last, dot)) = self.points.last().zip(dots.last()) {
            let words = (self.up.format)(last[1]).into();
            slip(pen, &words, at(width + 3.0, dot.y), From::Left, SMALL.medium(), [of.ink, of.paper]);
        }
        if let Some(now) = self.now {
            let spot = measure.spot(now, width, height);
            pen.line(&upright(spot.x), stroke(of.ink, 1.0).dashed(3.0, 3.0));
            square(pen, spot, 10.5, of.amber, Some(stroke(of.ink, 1.5)));
            let words = SharedString::from(format!("Now {}", (self.up.format)(now[1])));
            let half = SMALL.width(&words, pen.window, pen.cx) / 2.0 + 3.0;
            // In one of the four corners of the square and its line, where the words hide the fewest dots.
            let corners = [(1.0, -1.0), (-1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
            let corners = corners.map(|(right, down)| at(spot.x + right * (half + 7.5), spot.y + down * 11.0));
            let fits = |middle: &Point| {
                (half..=pen.size.width - half).contains(&middle.x) && (4.0..=height - 4.0).contains(&middle.y)
            };
            let hidden = |middle: &Point| {
                dots.iter()
                    .filter(|dot| (dot.x - middle.x).abs() < half + 3.0 && (dot.y - middle.y).abs() < 9.0)
                    .count()
            };
            let middle = corners.into_iter().filter(fits).min_by_key(hidden).unwrap_or(corners[0]);
            slip(pen, &words, middle, From::Middle, SMALL, [of.ink, of.paper]);
        }
        if let Some(point) = read.map(|place| self.points[place]) {
            let spot = measure.spot(point, width, height);
            pen.line(&upright(spot.x), stroke(of.ink, 1.0).dashed(3.0, 3.0));
            square(pen, spot, 9.5, of.green_deep, Some(stroke(of.paper, 1.5)));
            let words = self.words(point);
            let half = SMALL.width(&words, pen.window, pen.cx) / 2.0 + 3.0;
            let y = if spot.y < 24.0 { spot.y + 16.0 } else { spot.y - 16.0 };
            let middle = at(spot.x.min(pen.size.width - half).max(half), y);
            slip(pen, &words, middle, From::Middle, SMALL, [of.paper, of.ink]);
        }
    }

    /// Goes from dot to dot. It begins beside the learner's own setting.
    fn press(&self, event: &KeyDownEvent, state: &Entity<State>, cx: &mut App) {
        if event.keystroke.modifiers.modified() || self.points.is_empty() {
            return;
        }
        let last = self.points.len() - 1;
        let read = state.read(cx).read.map(|(place, _)| place.min(last));
        let begin = || self.now.and_then(|now| self.nearest(share(now[0], self.range))).unwrap_or(0);
        let next = match event.keystroke.key.as_str() {
            "left" | "down" => read.map_or_else(begin, |read| read.saturating_sub(1)),
            "right" | "up" => read.map_or_else(begin, |read| last.min(read + 1)),
            "home" => 0,
            "end" => last,
            "escape" if read.is_some() => {
                cx.stop_propagation();
                return state.update(cx, |state, cx| state.show(None, cx));
            }
            _ => return,
        };
        cx.stop_propagation();
        state.update(cx, |state, cx| state.show(Some((next, true)), cx));
    }
}

impl RenderOnce for Plot {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let (of, plot) = (cx.colours(), Rc::new(self));
        let state = window.use_keyed_state(plot.id.clone(), cx, State::new);
        let State { focus, ground, read, .. } = state.read(cx);
        let read = read.filter(|(place, _)| *place < plot.points.len());
        let said = read.filter(|(_, is_steered)| *is_steered).map(|(place, _)| plot.words(plot.points[place]));

        let has_keyboard = focus.is_focused(window) && window.last_input_was_keyboard();
        let label = |words: SharedString| {
            div().mono(0.48, cx).line_height(relative(1.3)).px(rem(0.14)).bg(of.paper).child(words)
        };
        let drawing = {
            let plot = plot.clone();
            picture(zoom(window), move |pen| plot.draw(read.map(|(place, _)| place), pen))
        };
        let point_at = {
            let (plot, state) = (plot.clone(), state.clone());
            move |position, cx: &mut App| {
                let ground = &state.read(cx).ground;
                let nearest = plot.nearest(ground.spot(position).x / (ground.size().width - SIDE));
                state.update(cx, |state, cx| state.show(nearest.map(|place| (place, false)), cx));
            }
        };
        let (pressing, pressed, left) = (plot.clone(), state.clone(), state.clone());
        let name = format!("{} against {}", plot.up.name, plot.across.name);
        let field = named("dots", Role::Image, name)
            .aria_description("Use the arrow keys to go from dot to dot.")
            .relative()
            .h(rem(6.3))
            .mt(rem(0.5))
            .mb(rem(0.3))
            .track_focus(focus)
            .on_key_down(move |event, _, cx| pressing.press(event, &pressed, cx))
            .on_mouse_down(MouseButton::Left, {
                let point_at = point_at.clone();
                move |event: &MouseDownEvent, _, cx| point_at(event.position, cx)
            })
            .on_mouse_move(move |event: &MouseMoveEvent, _, cx| {
                if event.pressed_button.is_none() {
                    point_at(event.position, cx);
                }
            })
            .on_hover(move |is_here, _, cx| {
                if !is_here {
                    left.update(cx, |state, cx| state.show(None, cx));
                }
            })
            .child(ground.sheet())
            .child(drawing);
        let [least, most] = plot.ends.clone();
        div()
            .id(plot.id.clone())
            .relative()
            .rounded(rem(0.1923))
            .overflow_hidden()
            .bg(of.paper)
            .when(has_keyboard, |this| this.focus_line(cx))
            .pt(rem(0.3))
            .pr(rem(0.58))
            .pb(rem(0.34))
            .pl(rem(0.67))
            .child(pattern::grid(cx))
            .child(div().flex().ml(rem(-0.14)).child(label(plot.up.name.clone()).text_color(of.ink_soft)))
            .child(if plot.points.is_empty() { nothing(cx).into_any_element() } else { field.into_any_element() })
            .child(
                div()
                    .flex()
                    .justify_between()
                    .items_baseline()
                    .gap(rem(0.3))
                    .mr(rem(2.9))
                    .text_color(of.ink_soft)
                    .child(label(least).flex_none())
                    .child(label(plot.across.name.clone()).min_w_0().truncate().text_color(of.ink))
                    .child(label(most).flex_none()),
            )
            .children(said.map(aloud))
    }
}
