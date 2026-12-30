//! How a board looks: what lies under the items, and the items.

use gpui::{Hsla, SharedString};
use keating_contracts::{
    document::chart::{Area, Point, Size},
    interactive::sort_board::{End, Layout, Place, SortRun, Verdict},
};
use keating_kit::{ActiveLook as _, Colours};

use super::plan::{END, Field, Groups, LEADING, Laid, NAME, Picture, SMALL, Sheet, Track};
use crate::{
    interactive::art,
    pen::{From, Pen, Stroke, Tints, at, distance, face, stroke},
};

/// The colours of a board.
pub(super) struct Paint {
    of: Colours,
    tints: Tints,
    /// Whether something is held, so that every place for it calls.
    is_held: bool,
}

impl Paint {
    pub fn new(pen: &Pen, is_held: bool) -> Self {
        Self { of: pen.cx.colours(), tints: Tints::new(pen.cx), is_held }
    }

    /// The line where something is missing.
    fn missing(&self) -> Stroke {
        let colour = if self.is_held { self.tints.accent.opacity(0.75) } else { self.of.ink_soft.opacity(0.5) };
        stroke(colour, 1.2).dashed(4.0, 4.0)
    }

    fn number(&self) -> Hsla {
        self.of.ink_soft.opacity(0.75)
    }
}

/// Everything under the items. `aim` is where the thing in the hand would go.
pub(super) fn field(pen: &mut Pen, sheet: &Sheet, laid: &Laid, run: &SortRun, aim: Option<Place>, paint: &Paint) {
    if let Some(tray) = &sheet.tray {
        if aim == Some(Place::Tray) {
            pen.block(tray.ground, 10.0, Some(paint.tints.accent.opacity(0.08)), None);
        }
        if run.waiting().is_empty() {
            let words = "All placed. Tap ? on any you’re unsure of, then check.".into();
            let y = tray.title().y + 11.0 + (tray.ground.height - 32.0).min(40.0) / 2.0;
            pen.words(&words, at(sheet.width / 2.0, y), From::Middle, face(12.0), paint.of.ink_soft);
        } else {
            let title = run.tray_title().to_uppercase().into();
            pen.words(&title, tray.title(), From::Left, face(10.0).strong(), paint.of.ink_soft);
        }
    }
    match &sheet.field {
        Field::Track(track) => track.paint(pen, run, paint),
        Field::Groups(groups) => groups.paint(pen, laid, run, aim, paint),
        Field::Picture(picture) => picture.paint(pen, run, paint),
    }
}

impl Track {
    fn paint(&self, pen: &mut Pen, run: &SortRun, paint: &Paint) {
        let (board, steps) = (run.board(), run.zone(0).len());
        for link in &self.links {
            let is_lit = link.ends.iter().all(|stop| self.is_filled(*stop, steps));
            let (line, tip) = if is_lit {
                (stroke(paint.tints.accent, 2.0), stroke(paint.tints.accent, 2.0))
            } else {
                let line = stroke(paint.of.ink_soft.opacity(0.4), 1.4).dashed(2.0, 4.0);
                (line, stroke(paint.tints.accent.opacity(0.5), 2.0))
            };
            pen.line(&link.line, line);
            if let [.., from, to] = link.line[..] {
                pen.tip(to, from, 6.0, tip);
            }
        }
        if let Layout::Line { start, end } = &board.layout {
            let ends = [(start, &self.start, self.first(), "BEFORE"), (end, &self.end, self.last(), "AFTER")];
            for (end, lines, stop, tag) in ends {
                if let (Some(end), Some(lines)) = (end, lines) {
                    self.paint_end(pen, end, lines, stop, tag, paint);
                }
            }
        }
        if let (Some(middle), Layout::Loop { center: Some(center) }) = (&self.middle, &board.layout) {
            if let Some(drawing) = &center.art {
                art::draw(pen, drawing, at(middle.art.x, middle.art.y), middle.art.width / 100.0);
            }
            pen.lines(&middle.lines, middle.words, From::Middle, END, LEADING, paint.of.ink);
        }
        for step in steps..board.items.len() {
            let Area { x, y, width, .. } = self.step(step);
            let number: SharedString =
                if matches!(board.layout, Layout::Loop { .. }) { "".into() } else { (step + 1).to_string().into() };
            let (from, spot) = if self.art > 0.0 {
                let height = self.art * 0.8;
                let place = Area { x: x + (width - self.art) / 2.0, y, width: self.art, height };
                pen.block(place, 12.0, None, Some(paint.missing()));
                (From::Middle, at(x + width / 2.0, y + height / 2.0 + 5.0))
            } else {
                let y = y + self.name_height;
                pen.line(&[at(x, y - 1.0), at(x + width, y - 1.0)], paint.missing());
                (From::Left, at(x + 6.0, y - 7.0))
            };
            pen.words(&number, spot, from, face(13.0).strong(), paint.number());
        }
    }

    /// What stands before the first step, or after the last.
    fn paint_end(&self, pen: &mut Pen, end: &End, lines: &[SharedString], stop: Area, tag: &str, paint: &Paint) {
        let (middle, has_art) = (stop.x + stop.width / 2.0, self.art > 0.0);
        if let Some(drawing) = &end.art {
            art::draw(pen, drawing, at(middle - self.art / 2.0, stop.y), self.art / 100.0);
        }
        let below = stop.y + self.art * 0.8 + if has_art { 16.0 } else { 10.0 };
        let tag = tag.to_owned().into();
        pen.words(&tag, at(middle, below), From::Middle, face(10.0).strong(), paint.of.ink_soft);
        pen.lines(lines, at(middle, below + 15.0), From::Middle, END, LEADING, paint.of.ink);
    }
}

impl Groups {
    fn paint(&self, pen: &mut Pen, laid: &Laid, run: &SortRun, aim: Option<Place>, paint: &Paint) {
        let groups = run.board().zones.iter().zip(&laid.groups).zip(&self.hints);
        for (place, ((zone, area), hint)) in groups.enumerate() {
            let Area { x, y, width, height } = *area;
            if matches!(aim, Some(Place::Zone { zone, .. }) if zone == place) {
                let ground = Area { x: x - 6.0, y: y - 6.0, width: width + 12.0, height: height + 6.0 };
                pen.block(ground, 10.0, Some(paint.tints.accent.opacity(0.1)), None);
            }
            if place > 0 {
                let rule = if self.is_wide {
                    [at(x - 6.0, y), at(x - 6.0, y + height - 6.0)]
                } else {
                    [at(x, y - 6.0), at(x + width, y - 6.0)]
                };
                pen.line(&rule, stroke(paint.of.line, 1.0));
            }
            pen.words(&zone.label.clone().into(), at(x, y + 14.0), From::Left, face(13.0).bold(), paint.of.ink);
            pen.lines(hint, at(x, y + 31.0), From::Left, SMALL, LEADING, paint.of.ink_soft);
            if run.zone(place).is_empty() && !run.is_checked() {
                let colour = if paint.is_held { paint.tints.accent_words } else { paint.of.ink_soft };
                let spot = at(x + width / 2.0, y + self.head + 22.0);
                pen.words(&"Drop here".into(), spot, From::Middle, face(11.5), colour);
            }
        }
    }
}

impl Picture {
    fn paint(&self, pen: &mut Pen, run: &SortRun, paint: &Paint) {
        let Layout::Picture { drawing, .. } = &run.board().layout else { return };
        art::draw(pen, drawing, self.corner, self.scale);
        let ink = paint.of.ink;
        for (spot, (&middle, &slot)) in self.markers.iter().zip(&self.slots).enumerate() {
            let is_filled = !run.zone(spot).is_empty();
            if let Some(leader) = self.leaders.get(spot) {
                let empty = stroke(paint.of.ink_soft.opacity(0.45), 1.0).dashed(3.0, 3.0);
                pen.line(leader, if is_filled { stroke(ink, 1.3) } else { empty });
            }
            if distance(middle, self.spots[spot]) > 3.0 {
                pen.line(&[self.spots[spot], middle], stroke(ink, 1.0));
                pen.disc(self.spots[spot], 2.2, Some(ink), None);
            }
            let number = SharedString::from((spot + 1).to_string());
            let Area { x, y, width, height } = slot;
            if !is_filled {
                pen.line(&[at(x, y + height - 1.0), at(x + width, y + height - 1.0)], paint.missing());
            }
            let beside = at(x, y + height / 2.0 + 4.0);
            pen.words(&number, beside, From::Left, face(13.0).strong(), paint.number());
            let (ground, words) = if is_filled { (ink, paint.of.paper) } else { (paint.of.paper, ink) };
            let edge = if paint.is_held { stroke(paint.tints.accent, 2.0) } else { stroke(ink, 1.4) };
            pen.disc(middle, self.radius, Some(ground), Some(edge));
            pen.words(&number, at(middle.x, middle.y + 3.6), From::Middle, face(10.5).bold(), words);
        }
    }
}

/// An item, with its corner in the corner of the picture.
pub(super) fn item(pen: &mut Pen, sheet: &Sheet, run: &SortRun, item: usize, size: Size, paint: &Paint) {
    let (of, tints) = (&paint.of, &paint.tints);
    let (thing, verdict, parts) = (&run.board().items[item], run.verdict(item), sheet.parts(item, size));
    let is_wrong = verdict.is_some_and(|verdict| !verdict.is_right());
    let is_unsure = run.is_unsure(item) && verdict.is_none();
    let is_right = run.is_locked(item) || verdict.is_some_and(Verdict::is_right);
    let is_placed = run.place(item) != Place::Tray;

    if parts.art.width > 0.0 {
        let Area { x, y, width, height } = parts.art;
        if let Some(drawing) = &thing.art {
            art::draw(pen, drawing, at(x, y), width / 100.0);
        }
        let ring = match (is_wrong, is_unsure) {
            (true, _) => Some(stroke(tints.warn, 1.8)),
            (_, true) => Some(stroke(tints.warn, 1.4).dashed(4.0, 3.0)),
            _ => None,
        };
        let around = Area { x: x - 3.0, y: y - 3.0, width: width + 6.0, height: height + 6.0 };
        pen.block(around, 10.0, None, ring);
    } else {
        let rule = match (is_wrong, is_unsure, is_right) {
            (true, ..) => stroke(tints.warn, 2.0),
            (_, true, _) => stroke(tints.warn, 2.0).dashed(3.0, 3.0),
            (_, _, true) => stroke(tints.accent, 2.0),
            _ => stroke(if paint.is_held { tints.accent } else { of.ink_soft.opacity(0.7) }, 2.0),
        };
        pen.line(&[at(0.0, 3.0), at(0.0, size.height - 3.0)], rule);
    }
    if run.shows_name(item) {
        let colour = if is_wrong || is_unsure { tints.warn_words } else { of.ink };
        pen.lines(&sheet.names[item], parts.name, parts.from, NAME, 14.0, colour);
        if let (Field::Track(track), true) = (&sheet.field, is_placed) {
            pen.lines(&track.effects[item], parts.effect, parts.from, SMALL, LEADING, of.ink_soft);
        }
    }
    if let Some(verdict) = verdict {
        mark(pen, parts.mark, verdict, paint);
    }
}

/// What the check says, for those as well who cannot tell the colours apart.
fn mark(pen: &mut Pen, middle: Point, verdict: Verdict, paint: &Paint) {
    let (paper, good, warn) = (paint.of.paper, paint.tints.accent, paint.tints.warn);
    let (ground, edge, sign) = match verdict {
        Verdict::Right => (good, good, paper),
        Verdict::Lucky => (paper, good, good),
        Verdict::Wrong | Verdict::Doubted => (warn, warn, paper),
    };
    pen.disc(middle, 8.0, Some(ground), Some(stroke(edge, 1.5)));
    let spot = |x: f32, y: f32| at(middle.x + x, middle.y + y);
    if verdict.is_right() {
        pen.line(&[spot(-3.2, 0.2), spot(-1.0, 2.6), spot(3.4, -2.6)], stroke(sign, 1.7));
    } else {
        pen.line(&[spot(0.0, -3.8), spot(0.0, 0.8)], stroke(sign, 1.9));
        pen.disc(spot(0.0, 3.8), 1.1, Some(sign), None);
    }
}

/// The `?` beside an item, with its middle at a spot.
pub(super) fn doubt(pen: &mut Pen, middle: Point, is_unsure: bool, paint: &Paint) {
    let (ground, edge, sign) = if is_unsure {
        (paint.tints.warn, paint.tints.warn, paint.of.paper)
    } else {
        (paint.of.paper, paint.of.ink_soft.opacity(0.7), paint.of.ink_soft)
    };
    pen.disc(middle, 8.5, Some(ground), Some(stroke(edge, 1.1)));
    pen.words(&"?".into(), at(middle.x, middle.y + 4.0), From::Middle, face(11.0).bold(), sign);
}
