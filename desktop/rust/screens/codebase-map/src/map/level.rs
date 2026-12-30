//! One level of the map: its boxes, what each holds, and how they depend on each other.

use std::{cell::Cell, rc::Rc};

use gpui::{
    AnyElement, App, Bounds, Context, FontWeight, IntoElement, Pixels, Role, SharedString, Styled, Window, base,
    canvas, div, fill, point,
    prelude::{FluentBuilder, *},
    px, relative, size,
};
use keating_activities::drawing::{Family, From, Pen, Stroke, at, face, mix, picture, stroke};
use keating_contracts::document::chart::{Area, Point};
use keating_kit::{ActiveLook as _, Glyph, choice, dress, icon, named, select, tip::Tip as _};
use keating_screen_codebases::blocks::RowsOf;

use super::{
    MapPage, Pointed,
    data::{Arrow, Heat, Level, Lit, Mode, Part, Picture, Rect, SizeStands, State},
    line::Trace,
    zoom::Pose,
};
use crate::paint::{ink, warmth};

/// One of the web app's rem in pixels, at the usual text size.
pub const REM: f32 = 20.8;
/// Letters in the pictures of what a box holds: their size, and the room beside them.
const LETTERS: (f32, f32) = (10.0, 5.0);
/// So wide is the head of an arrow, and so far it goes past the end of its line.
const TIP: (f32, f32) = (9.0, 1.125);

/// A level with its arrows as points.
pub struct Shown {
    pub level: Level,
    /// How large the learner's text was when it was laid out. It is drawn that way until a new one comes.
    pub unit: f32,
    pub traces: Vec<Trace>,
    pub tracks: Vec<Trace>,
}

impl Shown {
    pub fn new(level: Level, unit: f32) -> Self {
        let traces = level.lines.iter().map(|line| Trace::read(&line.d)).collect();
        let tracks = level.tracks.iter().map(|track| Trace::read(&track.d)).collect();
        Self { level, unit, traces, tracks }
    }

    pub fn part(&self, id: &str) -> Option<&Part> {
        self.level.boxes.iter().find(|one| one.id == id)
    }
}

/// How a level is drawn at this moment.
#[derive(Clone, Copy)]
struct Hand {
    pose: Pose,
    /// How much larger than usual the learner's text is.
    unit: f32,
    /// The level is on its way out, or not at rest yet.
    is_moving: bool,
}

impl Hand {
    fn long(&self, length: f32) -> Pixels {
        px(length * self.pose.scale)
    }

    /// The size of letters. While the level grows it goes in steps, so that not every moment needs letters of its own.
    fn letters(&self, web: f32) -> Pixels {
        let scale = if self.is_moving { (self.pose.scale.log2() * 4.0).round().exp2().powf(0.25) } else { 1.0 };
        px(web * REM * self.unit * scale)
    }

    fn rem(&self, web: f32) -> Pixels {
        px(web * REM * self.unit * self.pose.scale)
    }

    fn stand<T: Styled>(&self, one: T, place: &Rect) -> T {
        one.absolute()
            .left(self.long(place.x))
            .top(self.long(place.y))
            .w(self.long(place.width))
            .h(self.long(place.height))
    }
}

/// The heat of a moment.
type Now = Option<(Rc<Heat>, usize)>;

impl MapPage {
    /// The level at rest or on its way. `keep` learns where it stands in the window.
    pub(super) fn level(
        &self,
        shown: &Rc<Shown>,
        pose: Pose,
        is_leaving: bool,
        keep: Option<Rc<Cell<Bounds<Pixels>>>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let level = &shown.level;
        let is_moving = self.moving.is_some();
        let hand = Hand { pose, unit: shown.unit, is_moving };
        let mode = if is_leaving && self.mode_shown() != Mode::Heat { Mode::Links } else { self.mode_shown() };
        let heat: Now = if is_leaving {
            self.moving.as_ref().and_then(|moving| moving.heat.clone()).filter(|_| mode == Mode::Heat)
        } else {
            self.heat.clone().filter(|_| mode == Mode::Heat)
        }
        .map(|heat| {
            let step = self.step(&heat);
            (heat, step)
        });
        let pointed = if is_leaving || is_moving { None } else { self.pointed_now(window) };
        let lit = pointed.as_ref().and_then(|pointed| level.lit.get(&pointed.key())).cloned().map(Rc::new);
        let is_blank = !is_leaving && self.is_blank();
        let boxes: Vec<_> = level
            .boxes
            .iter()
            .enumerate()
            .map(|(index, part)| match is_blank {
                true => self.blank_box(shown, index, part, &hand, lit.as_deref(), pointed.as_ref(), cx),
                false => self.part(shown, part, &hand, &heat, lit.as_deref(), pointed.as_ref(), is_leaving, cx),
            })
            .collect();
        let start = level
            .start
            .as_ref()
            .filter(|_| pointed.is_none() && !is_moving && mode == Mode::Links)
            .and_then(|id| shown.part(id))
            .map(|part| start_here(part, hand.unit));
        let label = if is_blank { "Parts without their names" } else { "Parts on this level" };
        let group = named(SharedString::from(format!("parts of {}", level.id)), Role::Group, label)
            .absolute()
            .size_full()
            .children(boxes);
        let route = (mode == Mode::Route && !is_leaving).then(|| self.route(shown, &hand, window, cx));
        div()
            .absolute()
            .left(px(pose.x))
            .top(px(pose.y))
            .w(hand.long(level.width))
            .h(hand.long(level.height))
            .opacity(pose.opacity)
            .children(keep.map(|keep| {
                canvas(move |bounds, _, _| keep.set(bounds), |_, (), _, _| ()).absolute().inset_0().size_full()
            }))
            .child(dots(pose.scale))
            .child(arrows(shown.clone(), pose.scale, lit, mode, heat))
            .child(group)
            .children(route)
            .children(start)
            .into_any_element()
    }

    /// The clothes of a box that both kinds share.
    #[allow(clippy::too_many_arguments)]
    fn frame<T: Styled + FluentBuilder>(
        &self,
        one: T,
        part: &Part,
        hand: &Hand,
        heat: &Now,
        lit: Option<&Lit>,
        pointed: Option<&Pointed>,
        cx: &App,
    ) -> T {
        let of = cx.colours();
        let is_pointed = matches!(pointed, Some(Pointed::Box(id)) if *id == part.id);
        let is_dim = lit.is_some_and(|lit| !lit.boxes.contains(&part.id));
        let is_there = heat.as_ref().is_none_or(|(heat, step)| heat.is_there(&part.id, *step));
        let (edge, ground, is_dashed) = match heat {
            Some((heat, step)) => (ink(0.38, cx), warmth(heat.shade(&part.id, *step), cx), !is_there),
            None => match part.state {
                State::Untouched => (of.ink_faint, of.card, true),
                State::Started => (of.ink, of.card, false),
                State::Checked => (of.green_deep, of.wash, false),
            },
        };
        let shadow = |colour, offset: f32, spread: f32| gpui::BoxShadow {
            color: colour,
            offset: point(px(offset), px(offset)),
            blur_radius: px(0.0),
            spread_radius: px(spread),
            inset: false,
        };
        let shadows = if is_pointed {
            vec![shadow(of.line_strong, 3.0, 0.0)]
        } else if part.kind == "group" {
            vec![shadow(of.ink_faint, 3.0, -0.5), shadow(of.card, 3.0, -1.5)]
        } else {
            Vec::new()
        };
        let is_plain = cx.look().choices.high_contrast;
        hand.stand(one, &part.place)
            .border(px(1.5))
            .border_color(if is_pointed { of.ink } else { edge })
            .when(is_dashed || (is_dim && is_plain), |this| this.border_dashed())
            .rounded(hand.rem(0.24))
            .when(is_there, |this| this.bg(ground).shadow(shadows))
            .when(is_dim && !is_plain, |this| this.opacity(0.4))
    }

    #[expect(clippy::too_many_arguments)]
    fn part(
        &self,
        shown: &Shown,
        part: &Part,
        hand: &Hand,
        heat: &Now,
        lit: Option<&Lit>,
        pointed: Option<&Pointed>,
        is_leaving: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let level = &shown.level;
        let of = cx.colours();
        let shape = heat.as_ref().and_then(|(heat, _)| heat.words.get(&part.id)).copied().unwrap_or(part.words);
        let size: SharedString = match heat {
            Some((heat, step)) => heat.says(&part.id, *step).into(),
            None => part.size.clone().into(),
        };
        let is_there = heat.as_ref().is_none_or(|(heat, step)| heat.is_there(&part.id, *step));
        let of_state = match heat {
            Some((heat, step)) => format!("{size} in {}", heat.when[*step]),
            None => {
                level.meanings.iter().find(|one| one.state == part.state).map_or(String::new(), |one| one.name.clone())
            }
        };
        let label = format!("{}{of_state}{}", part.label[0], part.label[1]);
        // Letters that fly past nobody can read, and each size of them has to be drawn anew.
        let has_words = !hand.is_moving || (hand.pose.scale > 0.45 && hand.pose.scale < 3.2);
        let due = (heat.is_none() && part.due > 0).then(|| format!("{} due", part.due));
        let amount = || {
            div()
                .flex()
                .flex_none()
                .gap(hand.rem(0.34))
                .font_family(cx.look().fonts.mono.clone())
                .text_size(hand.letters(0.4808))
                .line_height(relative(1.0))
                .text_color(if heat.is_some() { of.ink } else { of.ink_faint })
                .when(heat.is_some(), |this| this.font_weight(dress::SEMIBOLD))
                .child(size.clone())
                .children(due.clone().map(|due| div().text_color(of.ink).font_weight(dress::BOLD).child(due)))
        };
        let door = (!part.ways.is_empty()).then(|| {
            div()
                .flex()
                .flex_none()
                .items_center()
                .justify_center()
                .size(hand.rem(0.8654))
                .rounded_full()
                .bg(of.ink)
                .text_color(of.paper)
                .child(icon(Glyph::Play).size(11.0))
        });
        let check = (heat.is_none() && part.state == State::Checked)
            .then(|| div().flex_none().text_color(of.green_deep).child(icon(Glyph::Check).size(13.0)));
        let head = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(hand.rem(0.24))
            .min_w_0()
            .min_h(hand.rem(1.0577))
            .children(door)
            .child(name_of(&part.name, shape.wraps, hand, heat.is_some(), cx))
            .children(check)
            .when(shape.size == SizeStands::Name, |this| this.child(amount()));
        let ties = lit.and_then(|lit| lit.ties.get(&part.id));
        let says = match ties {
            Some(ties) => ties.join("\n"),
            None if shape.size == SizeStands::Text => {
                let size = due.iter().fold(size.to_string(), |size, due| format!("{size} {due}"));
                if part.purpose.is_empty() { size } else { format!("{size} · {}", part.purpose) }
            }
            None => part.purpose.clone(),
        };
        let is_dark = ties.is_some() || heat.is_some();
        let says = saying(says, shape.lines, hand.long(part.room), hand, is_dark, cx);
        let words = div()
            .absolute()
            .left(px(9.0 * hand.pose.scale - 1.5))
            .top(px(8.0 * hand.pose.scale - 1.5))
            .bottom(px(8.0 * hand.pose.scale - 1.5))
            .w(hand.long(part.room))
            .flex()
            .flex_col()
            .gap(hand.rem(0.05))
            .overflow_hidden()
            .child(head)
            .child(says)
            .when(shape.size == SizeStands::Bottom, |this| {
                this.child(div().mt_auto().pb(hand.rem(0.05)).child(amount()))
            });
        let drawn = drawn_inside(part, hand, heat, true, cx);
        let id = part.id.clone();
        let is_held = self.held.as_ref().map_or(level.boxes.first().map(|one| &one.id), Some) == Some(&part.id);
        let button = base::Button::new(SharedString::from(format!(
            "part {}{}",
            part.id,
            if is_leaving { " before" } else { "" }
        )))
        .accessibility_label(label)
        .cursor_pointer()
        .text_left()
        .justify_start()
        .when_some(self.handles.get(&part.id).filter(|_| !is_leaving), |this, handle| {
            this.track_focus(&handle.clone().tab_stop(is_held))
        })
        .on_click(cx.listener(move |page, _, _, cx| page.enter(&id, cx)));
        let button = self.frame(button, part, hand, heat, lit, pointed, cx);
        let is_heat = heat.is_some();
        button
            .hover(|style| style.border_color(of.ink))
            .focus_visible(|style| {
                style.shadow(vec![
                    gpui::BoxShadow {
                        color: of.green_deep,
                        offset: point(px(0.0), px(0.0)),
                        blur_radius: px(0.0),
                        spread_radius: px(4.5),
                        inset: false,
                    },
                    gpui::BoxShadow {
                        color: of.paper,
                        offset: point(px(0.0), px(0.0)),
                        blur_radius: px(0.0),
                        spread_radius: px(2.0),
                        inset: false,
                    },
                ])
            })
            .when(has_words, |this| this.child(words.when(is_heat && !is_there, |this| this.opacity(0.45))))
            .child(drawn)
            .into_any_element()
    }

    #[expect(clippy::too_many_arguments)]
    fn blank_box(
        &self,
        shown: &Shown,
        index: usize,
        part: &Part,
        hand: &Hand,
        lit: Option<&Lit>,
        pointed: Option<&Pointed>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let Some((blank, attempt)) = shown.level.blank.as_ref().zip(self.blank.as_ref()) else {
            return div().into_any_element();
        };
        let chosen = attempt.chosen.get(&part.id);
        let is_right = chosen == Some(&part.name);
        let name = if attempt.is_graded {
            let (glyph, says, colour) =
                if is_right { (Glyph::Check, "Right", of.green_deep) } else { (Glyph::X, "Wrong", of.red) };
            let mark = named(SharedString::from(format!("mark {}", part.id)), Role::Image, says)
                .flex_none()
                .text_color(colour)
                .child(icon(glyph).size(13.0));
            div()
                .flex()
                .items_center()
                .gap(hand.rem(0.24))
                .min_h(hand.rem(1.0577))
                .child(mark)
                .child(name_of(&part.name, false, hand, false, cx))
                .into_any_element()
        } else {
            let placed = |name: &String| attempt.chosen.values().any(|one| one == name) && chosen != Some(name);
            let names = blank.names.iter().map(|name| {
                let label = if placed(name) { format!("{name} (placed)") } else { name.clone() };
                choice(Some(name.clone()), label)
            });
            let choices: Vec<_> = std::iter::once(choice(None, "Name this part")).chain(names).collect();
            let (page, id) = (cx.weak_entity(), part.id.clone());
            let label = format!("Name of part {}", index + 1);
            select(format!("name {}", part.id), label, choices, chosen.cloned(), move |name, _, cx| {
                page.update(cx, |page, cx| page.choose_name(&id, name, cx)).ok();
            })
            .into_any_element()
        };
        let clue = blank.clues.get(&part.id);
        let ties = lit.and_then(|lit| lit.ties.get(&part.id));
        let says = match (ties, attempt.is_graded) {
            (Some(ties), _) => ties.join("\n"),
            (None, true) if !is_right => match chosen {
                Some(chosen) => format!("You said `{chosen}`"),
                None => "You said nothing".to_owned(),
            },
            (None, true) => part.purpose.clone(),
            (None, false) => {
                clue.filter(|clue| !clue.is_empty()).cloned().unwrap_or_else(|| format!("Holds {}", part.size))
            }
        };
        let words = div()
            .absolute()
            .left(px(7.5))
            .top(px(6.5))
            .bottom(px(6.5))
            .w(hand.long(part.room))
            .flex()
            .flex_col()
            .gap(hand.rem(0.19))
            .child(div().flex_none().max_w_full().child(name))
            .child(saying(says, part.blank_lines, hand.long(part.room), hand, ties.is_some(), cx));
        let label = format!("Part {}. {}", index + 1, part.blank_label);
        let frame = named(SharedString::from(format!("blank {}", part.id)), Role::Group, label);
        let frame = self.frame(frame, part, hand, &None, lit, pointed, cx);
        let drawn = drawn_inside(part, hand, &None, attempt.is_graded, cx);
        match (attempt.is_graded, is_right) {
            (true, true) => solid(frame).border_color(of.green_deep).bg(of.wash),
            (true, false) => frame.border_color(of.red),
            _ => frame,
        }
        .child(words)
        .child(drawn)
        .into_any_element()
    }

    /// The course as a line on a transport map, with its stops.
    fn route(&self, shown: &Rc<Shown>, hand: &Hand, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let drawn = self.route_drawn(window, cx);
        let lines = {
            let shown = shown.clone();
            picture(hand.pose.scale, move |pen| {
                for (index, trace) in shown.tracks.iter().enumerate() {
                    let share = drawn.map_or(1.0, |time| ((time - index as f32 * 0.11) / 0.42).clamp(0.0, 1.0));
                    if share <= 0.0 {
                        break;
                    }
                    let points = trace.until(1.0 - (1.0 - share).powi(2));
                    pen.line(&points, stroke(of.paper, 8.0));
                    let track = stroke(of.green_deep, 3.5);
                    let is_away = shown.level.tracks[index].away;
                    pen.line(&points, if is_away { Stroke { width: 3.0, ..track }.dashed(0.1, 7.0) } else { track });
                }
            })
        };
        let stations: Vec<_> = shown
            .level
            .stations
            .iter()
            .map(|station| {
                let says = format!(
                    "Stop {}: {}{}",
                    station.number,
                    station.title,
                    if station.is_read { ". Read" } else { "" }
                );
                let wide = hand.rem(1.0096);
                let id = station.id.clone();
                base::Button::new(SharedString::from(format!("station {}", station.number)))
                    .accessibility_label(says)
                    .absolute()
                    .left(hand.long(station.x) - wide / 2.0)
                    .top(hand.long(station.y) - wide / 2.0)
                    .size(wide)
                    .flex()
                    .items_center()
                    .justify_center()
                    .border_2()
                    .border_color(of.green_deep)
                    .rounded_full()
                    .bg(if station.is_read { of.green_deep } else { of.paper })
                    .text_color(if station.is_read { of.card } else { of.green_deep })
                    .font_family(cx.look().fonts.mono.clone())
                    .text_size(hand.letters(0.5048))
                    .line_height(relative(1.0))
                    .font_weight(FontWeight::BOLD)
                    .cursor_pointer()
                    .hover(|style| style.bg(of.ink).border_color(of.ink).text_color(of.paper))
                    .focus_visible(|style| style.bg(of.ink).border_color(of.ink).text_color(of.paper))
                    .tip(station.title.clone())
                    .on_click(cx.listener(move |page, _, _, cx| page.open_stop(&id, cx)))
                    .child(station.number.to_string())
            })
            .collect();
        div().absolute().inset_0().size_full().child(lines).children(stations).into_any_element()
    }
}

fn solid<T: Styled>(mut one: T) -> T {
    one.style().border_style = Some(gpui::BorderStyle::Solid);
    one
}

/// A name with the folders before it held back, so that the part that tells boxes apart is never the one cut off.
fn name_of(name: &str, wraps: bool, hand: &Hand, is_heat: bool, cx: &App) -> AnyElement {
    let of = cx.colours();
    let line = div()
        .flex_1()
        .min_w_0()
        .font_family(cx.look().fonts.mono.clone())
        .text_size(hand.letters(0.625))
        .line_height(relative(1.4))
        .font_weight(dress::SEMIBOLD);
    if wraps {
        return line.child(SharedString::from(name.to_owned())).into_any_element();
    }
    let (within, own) = name.split_at(name.rfind('/').map_or(0, |slash| slash + 1));
    let within = (!within.is_empty()).then(|| {
        div()
            .min_w_0()
            .overflow_hidden()
            .text_ellipsis_start()
            .font_weight(FontWeight::NORMAL)
            .text_color(if is_heat { of.ink_soft } else { of.ink_faint })
            .child(SharedString::from(within.to_owned()))
    });
    line.flex()
        .whitespace_nowrap()
        .children(within)
        .child(div().flex_shrink_0().max_w_full().truncate().child(SharedString::from(own.to_owned())))
        .into_any_element()
}

/// What a box is for, in so many lines.
fn saying(markdown: String, rows: usize, width: Pixels, hand: &Hand, is_dark: bool, cx: &App) -> gpui::Div {
    let of = cx.colours();
    let size = hand.letters(0.5288);
    div()
        .flex_none()
        .overflow_hidden()
        .max_h(size * 1.4 * rows as f32)
        .font_family(cx.look().fonts.ui.clone())
        .text_size(size)
        .line_height(size * 1.4)
        .text_color(if is_dark { of.ink } else { of.ink_soft })
        .child(RowsOf { markdown, rows, width })
}

/// The picture of what a box holds: the level it opens, or the outline of a file.
fn drawn_inside(part: &Part, hand: &Hand, heat: &Now, has_names: bool, cx: &App) -> gpui::Div {
    let of = cx.colours();
    let place = Rect { x: part.inner.x, y: part.inner.y, ..part.inner };
    let (unit, scale) = (hand.unit, hand.pose.scale);
    let held = part.picture.clone();
    let heat = heat.clone();
    let offered = mix(of.series[0], 0.15, of.series[0].opacity(0.0));
    let is_there = heat.as_ref().is_none_or(|(heat, step)| heat.is_there(&part.id, *step));
    // The border of the box lies inside it here, and counts for the web app's measures.
    let place = Rect { x: place.x - 1.5 / scale, y: place.y - 1.5 / scale, ..place };
    hand.stand(div(), &place).when(!is_there, |this| this.opacity(0.45)).child(picture(scale, move |pen| {
        let colour = of.ink_soft;
        let letters = face(LETTERS.0 * unit).of(Family::Code);
        if !held.outline.is_empty() {
            for one in &held.outline {
                let quiet = ink(if heat.is_some() { 0.09 } else { 0.07 }, pen.cx);
                let ground = if one.is_offered && heat.is_none() { offered } else { quiet };
                pen.block(area(&one.place), 0.0, Some(ground), None);
                if has_names && !one.name.is_empty() {
                    let spot = at(one.place.x + LETTERS.1 * unit, one.place.y + LETTERS.0 * unit);
                    pen.words(&one.name.clone().into(), spot, From::Left, letters, colour);
                }
            }
            return;
        }
        if held.scale > 0.0 {
            pen.inside(at(held.x, held.y), held.scale, |pen| small(pen, &held, scale, unit, has_names, &heat));
        }
    }))
}

fn area(place: &Rect) -> Area {
    Area { x: place.x, y: place.y, width: place.width, height: place.height }
}

/// A whole level, drawn small. Its lines stay as thin as they are, however small it is.
fn small(pen: &mut Pen, held: &Picture, zoom: f32, unit: f32, has_names: bool, heat: &Now) {
    let of = pen.cx.colours();
    let thin = 1.0 / (held.scale * zoom);
    let edge = if heat.is_some() { ink(0.34, pen.cx) } else { of.ink_faint.opacity(0.6) };
    for line in &held.lines {
        pen.outline(&keating_activities::drawing::outline(line), None, Some(stroke(edge, thin)));
    }
    let letters = face(LETTERS.0 * unit / held.scale).of(Family::Code);
    for one in &held.boxes {
        let dashed = |colour| stroke(colour, thin).dashed(3.0 * thin, 2.0 * thin);
        let (ground, edge) = match heat {
            Some((heat, step)) if !heat.is_there(&one.id, *step) => (None, dashed(edge)),
            Some((heat, step)) => (Some(warmth(heat.shade(&one.id, *step), pen.cx)), stroke(edge, thin)),
            None => match one.state {
                State::Untouched => (Some(of.paper), dashed(of.ink_faint)),
                State::Started => (Some(of.paper), stroke(of.ink, thin)),
                State::Checked => (Some(mix(of.green, 0.3, of.card)), stroke(of.green_deep, thin)),
            },
        };
        let place = area(&one.place);
        if edge.dashes.is_some() {
            pen.block(place, 3.0 * thin, ground, None);
        }
        pen.block(place, 3.0 * thin, ground.filter(|_| edge.dashes.is_none()), Some(edge));
        if has_names && !one.name.is_empty() {
            let spot =
                at(one.place.x + LETTERS.1 * unit / held.scale, one.place.y + LETTERS.0 * 1.15 * unit / held.scale);
            pen.words(&one.name.clone().into(), spot, From::Left, letters, of.ink_soft);
        }
    }
}

/// The paper of the map: a dot every twenty pixels.
fn dots(scale: f32) -> impl IntoElement {
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, cx: &mut App| {
        let colour = ink(0.15, cx);
        let (step, wide) = (px(20.0 * scale), px(1.3));
        // Too close together they would only be a grey.
        if step < px(6.0) {
            return;
        }
        let seen = window.content_mask().bounds.intersect(&bounds);
        let first = |from: Pixels, corner: Pixels| ((from - corner) / step - 0.5).ceil().max(0.0);
        let mut y = bounds.top() + step * (first(seen.top(), bounds.top()) + 0.5);
        while y < seen.bottom() {
            let mut x = bounds.left() + step * (first(seen.left(), bounds.left()) + 0.5);
            while x < seen.right() {
                let dot = Bounds::new(point(x - wide / 2.0, y - wide / 2.0), size(wide, wide));
                window.paint_quad(fill(dot, colour).corner_radii(wide / 2.0));
                x += step;
            }
            y += step;
        }
    };
    canvas(|_, _, _| (), paint).absolute().inset_0().size_full()
}

/// How an arrow is drawn while something is pointed at, or nothing is.
#[derive(Clone, Copy, PartialEq)]
enum Look {
    Rest,
    Circle,
    Uses,
    UsedBy,
}

fn look_of(index: usize, line: &Arrow, lit: Option<&Lit>) -> Look {
    match lit {
        Some(lit) if lit.uses.contains(&index) => Look::Uses,
        Some(lit) if lit.used_by.contains(&index) => Look::UsedBy,
        _ if line.is_circle => Look::Circle,
        _ => Look::Rest,
    }
}

/// Whether an arrow is on the map now. The implied ones only come when somebody points at one of their ends.
pub fn is_drawn(index: usize, line: &Arrow, lit: Option<&Lit>) -> bool {
    !line.implied || matches!(look_of(index, line, lit), Look::Uses | Look::UsedBy)
}

fn arrows(shown: Rc<Shown>, scale: f32, lit: Option<Rc<Lit>>, mode: Mode, heat: Now) -> impl IntoElement {
    picture(scale, move |pen| {
        let of = pen.cx.colours();
        let whole = match mode {
            Mode::Route => 0.3,
            Mode::Heat => 0.55,
            _ => 1.0,
        };
        for (index, (line, trace)) in shown.level.lines.iter().zip(&shown.traces).enumerate() {
            if !is_drawn(index, line, lit.as_deref()) {
                continue;
            }
            let look = look_of(index, line, lit.as_deref());
            let is_there = |id: &str| heat.as_ref().is_none_or(|(heat, step)| heat.is_there(id, *step));
            let mut opacity = whole;
            if lit.is_some() && matches!(look, Look::Rest | Look::Circle) {
                opacity *= 0.14;
            }
            if !(is_there(&line.above) && is_there(&line.below)) {
                opacity *= 0.3;
            }
            let (colour, width) = match look {
                Look::Circle if mode != Mode::Heat => (of.amber, 1.25),
                Look::Rest | Look::Circle => (of.ink_faint, 1.25),
                Look::Uses => (of.ink, 2.0),
                Look::UsedBy => (of.ink, 1.6),
            };
            let colour = colour.opacity(opacity);
            let edge = stroke(colour, width);
            let edge = if look == Look::UsedBy { edge.dashed(5.0, 4.0) } else { edge };
            // Its line ends inside the head, or a see-through one would show both.
            let points = shortened(&trace.0, line.up, line.down);
            pen.line(&points, edge);
            if line.down
                && let [.., before, end] = trace.0[..]
            {
                tip(pen, before, end, colour);
            }
            if line.up
                && let [end, before, ..] = trace.0[..]
            {
                tip(pen, before, end, colour);
            }
        }
    })
}

/// The points of a line without the ends that its heads cover.
fn shortened(points: &[Point], at_start: bool, at_end: bool) -> Vec<Point> {
    let mut points = points.to_vec();
    let cut = |points: &mut Vec<Point>| {
        let mut left = TIP.0 - 2.0 * TIP.1;
        while let [.., before, end] = points[..] {
            let length = keating_activities::drawing::distance(before, end);
            if length > left {
                let share = left / length;
                let place = points.len() - 1;
                points[place] = at(end.x + (before.x - end.x) * share, end.y + (before.y - end.y) * share);
                return;
            }
            if points.len() == 2 {
                return;
            }
            left -= length;
            points.pop();
        }
    };
    if at_end {
        cut(&mut points);
    }
    if at_start {
        points.reverse();
        cut(&mut points);
    }
    points
}

fn tip(pen: &mut Pen, before: Point, end: Point, colour: gpui::Hsla) {
    let (sine, cosine) = (end.y - before.y).atan2(end.x - before.x).sin_cos();
    let spot = |along: f32, aside: f32| {
        let (along, aside) = (along * TIP.1, aside * TIP.1);
        at(end.x + cosine * along - sine * aside, end.y + sine * along + cosine * aside)
    };
    use keating_activities::drawing::Step;
    let steps = [Step::Move(spot(-7.0, -3.2)), Step::Line(spot(1.0, 0.0)), Step::Line(spot(-7.0, 3.2)), Step::Close];
    pen.outline(&steps, Some(colour), None);
}

/// Where to begin, in the tutor's hand.
fn start_here(part: &Part, unit: f32) -> impl IntoElement {
    let place = part.place;
    picture(1.0, move |pen| {
        let of = pen.cx.colours();
        let strength = if pen.cx.look().choices.dyslexia_font { FontWeight::BOLD } else { FontWeight::NORMAL };
        let letters =
            keating_activities::drawing::Face { weight: strength, ..face(0.8654 * REM * unit) }.of(Family::Margin);
        let words: SharedString = "Start here".into();
        let wide = letters.width(&words, pen.window, pen.cx);
        let left = place.x + (place.width * 0.55).min(place.width - 60.0) - (wide + 32.0) * 0.3;
        let base = place.y - 0.3 * REM * unit;
        pen.words(&words, at(left, base), From::Left, letters, of.green_deep);
        let corner = at(left + wide + 2.0, base - 12.0);
        let edge = stroke(of.green_deep, 2.0);
        for path in ["M3 4C14 3 22 8 21 21", "M21 21L15 15M21 21L26 14"] {
            pen.inside(corner, 1.0, |pen| {
                pen.outline(&keating_activities::drawing::outline(path), None, Some(edge));
            });
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_ends_inside_its_head() {
        let line = [at(0.0, 0.0), at(0.0, 40.0), at(0.0, 42.0)];
        let shorter = shortened(&line, true, true);
        assert!((shorter.first().unwrap().y - shorter.last().unwrap().y).abs() > 27.0);
        assert!(shorter.iter().all(|point| (6.7..35.3).contains(&point.y)), "{shorter:?}");
    }
}
