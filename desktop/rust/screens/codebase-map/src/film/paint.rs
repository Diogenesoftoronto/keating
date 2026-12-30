//! One moment of a film.

use std::sync::Arc;

use gpui::{
    App, Bounds, ContentMask, Font, FontFeatures, FontWeight, Hsla, LineCap, LineJoin, PathBuilder, PathStyle, Pixels,
    ShapedLine, SharedString, StrikethroughStyle, StrokeOptions, TextAlign, TextRun, Window, fill, linear_color_stop,
    linear_gradient, outline, point, px, size,
};
use keating_activities::drawing::{Step, at, mix};
use keating_contracts::document::chart::Point;
use keating_kit::fonts;

use super::{
    clock::value,
    data::{Colour, Drawn, Face, Move, Picture, Run, Shape, What},
};
use crate::map::Trace;

/// Whoever knows less than this of a thing does not see it.
const NOTHING: f32 = 0.004;
/// Between two lines of the paper, and where the first ones are.
const SQUARE: f32 = 48.0;
const FIRST: Point = Point { x: 23.0, y: 11.0 };
/// The caption: the size of its letters, its lines, and how far it stands from the edges around it.
const CAPTION: (f32, f32) = (38.0, 50.0);

/// What lies between a thing and the stage. A half-gone part of the picture is mixed with what is behind it, so that
/// what it covers does not show through.
type Veils = Vec<(Option<Hsla>, f32)>;

fn veiled(colour: Hsla, veils: &Veils) -> Hsla {
    veils.iter().rev().fold(colour, |colour, (behind, share)| match behind {
        Some(behind) => Hsla { a: colour.a, ..mix(Hsla { a: 1.0, ..colour }, *share, *behind) },
        None => colour.opacity(*share),
    })
}

/// Letters whose place is known, with the way they are written.
fn font(face: Face, weight: f32) -> Font {
    // Every line was broken for these faces, so they stay when the learner reads in another one.
    let family = match face {
        Face::Code => "JetBrains Mono",
        Face::Label => "Space Mono",
        Face::Display => "Keating Broadside",
        Face::Margin => "Keating Margin",
    };
    // A film is laid out letter by letter, and two that run into one would move what comes after them.
    Font {
        fallbacks: fonts::fallbacks(),
        features: FontFeatures(Arc::new(vec![("calt".into(), 0), ("liga".into(), 0)])),
        weight: FontWeight(weight),
        ..gpui::font(family)
    }
}

pub(crate) struct Brush<'a> {
    pub window: &'a mut Window,
    pub cx: &'a mut App,
    pub time: f32,
    pub is_calm: bool,
    corner: gpui::Point<Pixels>,
    scale: f32,
    veils: Veils,
}

impl<'a> Brush<'a> {
    pub fn new(corner: gpui::Point<Pixels>, scale: f32, window: &'a mut Window, cx: &'a mut App) -> Self {
        Self { window, cx, time: 0.0, is_calm: true, corner, scale, veils: Vec::new() }
    }

    fn place(&self, spot: Point) -> gpui::Point<Pixels> {
        self.corner + point(self.length(spot.x), self.length(spot.y))
    }

    fn length(&self, length: f32) -> Pixels {
        px(length * self.scale)
    }

    fn area(&self, x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds::new(self.place(at(x, y)), size(self.length(w), self.length(h)))
    }

    fn tint(&self, colour: Colour) -> Hsla {
        veiled(colour.0, &self.veils)
    }

    fn now(&self, moves: &[Move], rest: f32) -> f32 {
        value(moves, rest, self.time, false, self.is_calm)
    }

    /// The height that a part takes up now.
    fn height(&self, one: &Drawn) -> f32 {
        self.now(&one.moves.h, one.h)
    }

    pub fn block(&mut self, [x, y, w, h]: [f32; 4], colour: Hsla) {
        let area = self.area(x, y, w, h);
        self.window.paint_quad(fill(area, colour));
    }

    fn stroke(&mut self, steps: &[Step], width: f32, colour: Hsla) {
        let options = StrokeOptions {
            line_width: width * self.scale,
            line_cap: LineCap::Butt,
            line_join: LineJoin::Miter,
            ..StrokeOptions::default()
        };
        self.path(PathBuilder::default().with_style(PathStyle::Stroke(options)), steps, colour);
    }

    fn path(&mut self, mut path: PathBuilder, steps: &[Step], colour: Hsla) {
        for step in steps {
            match *step {
                Step::Move(to) => path.move_to(self.place(to)),
                Step::Line(to) => path.line_to(self.place(to)),
                Step::Curve(first, second, to) => {
                    path.cubic_bezier_to(self.place(to), self.place(first), self.place(second));
                }
                Step::Arc { radii: [across, down], turn, is_large, is_clockwise, to } => {
                    let radii = point(self.length(across), self.length(down));
                    path.arc_to(radii, px(turn), is_large, is_clockwise, self.place(to));
                }
                Step::Close => path.close(),
            }
        }
        // A line of a single point has no outline, and nothing to see of it.
        if let Ok(path) = path.build() {
            self.window.paint_path(path, colour);
        }
    }

    pub fn shape(&mut self, shape: &Shape, colour: Hsla) {
        match shape {
            Shape::Blocks(blocks) => blocks.iter().for_each(|block| self.block(*block, colour)),
            Shape::Lines(steps) => self.path(PathBuilder::fill(), steps, colour),
        }
    }

    fn head(&mut self, tip: Point, from: Point, colour: Hsla) {
        let (sine, cosine) = (tip.y - from.y).atan2(tip.x - from.x).sin_cos();
        let turned = |x: f32, y: f32| at(tip.x + x * cosine - y * sine, tip.y + x * sine + y * cosine);
        let steps = [
            Step::Move(turned(-13.1, -6.0)),
            Step::Line(turned(1.9, 0.0)),
            Step::Line(turned(-13.1, 6.0)),
            Step::Close,
        ];
        self.path(PathBuilder::fill(), &steps, colour);
    }

    fn letters(&self, runs: &[Run], points: f32, face: Face, is_struck: bool) -> ShapedLine {
        let mut words = String::new();
        let runs: Vec<_> = runs
            .iter()
            .map(|run| {
                words.push_str(&run.words);
                let colour = self.tint(run.colour);
                TextRun {
                    len: run.words.len(),
                    font: font(face, run.weight),
                    color: colour,
                    background_color: None,
                    underline: None,
                    strikethrough: is_struck
                        .then(|| StrikethroughStyle { thickness: self.length(2.0), color: Some(colour) }),
                }
            })
            .collect();
        self.window.text_system().shape_line(words.into(), self.length(points), &runs, None)
    }

    fn write(&mut self, line: &ShapedLine, corner: gpui::Point<Pixels>, height: f32) {
        let height = self.length(height);
        // A letter that no typeface has is left out. The rest is still there.
        let _ = line.paint(corner, height, TextAlign::Left, None, self.window, self.cx);
    }

    pub fn draw(&mut self, one: &Drawn) {
        let Drawn { opacity, moves, what, .. } = one;
        let share = value(&moves.opacity, *opacity, self.time, true, self.is_calm);
        if share < NOTHING {
            return;
        }
        let behind = if let What::Group { on, .. } = what { on.map(|on| on.0) } else { None };
        let is_veiled = share < 1.0;
        if is_veiled {
            self.veils.push((behind, share));
        }
        // What moves is moved from where it stands; how high it is and how large are said outright.
        let spot = at(one.x + self.now(&moves.x, 0.0), one.y + self.now(&moves.y, 0.0));
        let height = self.height(one);
        self.piece(one, spot, height);
        if is_veiled {
            self.veils.pop();
        }
    }

    fn piece(&mut self, one: &Drawn, Point { x, y }: Point, height: f32) {
        let Drawn { w, h, moves, what, .. } = one;
        match what {
            What::Group { scale, clip, stack, kids, .. } => {
                let (corner, outer) = (self.corner, self.scale);
                let mask = clip.then(|| ContentMask { bounds: self.area(x, y, *w, height) });
                let scale = self.now(&moves.scale, *scale);
                if mask.as_ref().is_some_and(|mask| mask.bounds.size.height <= px(0.0)) {
                    return;
                }
                self.corner = self.place(at(x, y));
                self.scale *= scale;
                match mask {
                    None => self.kids(kids, *stack),
                    Some(mask) => {
                        // Only what is inside is drawn, so that a long file costs no more than a short one.
                        let whole = self.window.content_mask().bounds;
                        if whole.intersects(&mask.bounds) {
                            let (veils, time, is_calm) = (std::mem::take(&mut self.veils), self.time, self.is_calm);
                            let (corner, scale) = (self.corner, self.scale);
                            let cx = &mut *self.cx;
                            let veils = self.window.with_content_mask(Some(mask), |window| {
                                let mut brush = Brush { window, cx, time, is_calm, corner, scale, veils };
                                brush.kids(kids, *stack);
                                brush.veils
                            });
                            self.veils = veils;
                        }
                    }
                }
                (self.corner, self.scale) = (corner, outer);
            }
            What::Box { fill, edge } => {
                let wide = w * self.now(&moves.wide, 1.0);
                if let Some(colour) = fill {
                    self.block([x, y, wide, height], self.tint(*colour));
                }
                if let Some((colour, width)) = edge {
                    let area = self.area(x, y, wide, height);
                    let edge = outline(area, self.tint(*colour), gpui::BorderStyle::Solid);
                    let width = self.length(*width).max(px(1.0));
                    self.window.paint_quad(edge.border_widths(width));
                }
            }
            What::Words { size, face, runs, align, spacing, struck } => {
                if *spacing > 0.0 {
                    return self.spaced(runs, *size, *face, *spacing, at(x, y), *h);
                }
                let line = self.letters(runs, *size, *face, *struck);
                let corner = self.place(at(x, y)) - point(line.width * *align, px(0.0));
                self.write(&line, corner, *h);
            }
            What::Path { shape, fill, line, heads } => {
                if let Some(colour) = fill {
                    self.shape(shape, self.tint(*colour));
                }
                let (Some((colour, width)), Shape::Lines(steps)) = (line, shape) else { return };
                let colour = self.tint(*colour);
                let left = self.now(&moves.undrawn, 0.0);
                if left > 0.0 {
                    let spots = Trace::of(steps).until(1.0 - left);
                    let steps: Vec<_> = spots
                        .iter()
                        .enumerate()
                        .map(|(place, spot)| if place == 0 { Step::Move(*spot) } else { Step::Line(*spot) })
                        .collect();
                    return self.stroke(&steps, *width, colour);
                }
                self.stroke(steps, *width, colour);
                if heads.0 || heads.1 {
                    let Trace(spots) = Trace::of(steps);
                    if let ([first, second, ..], [.., last_but_one, last]) = (&spots[..], &spots[..]) {
                        if heads.0 {
                            self.head(*first, *second, colour);
                        }
                        if heads.1 {
                            self.head(*last, *last_but_one, colour);
                        }
                    }
                }
            }
            What::Fade { from, to } => {
                let area = self.area(x, y, *w, *h);
                let (from, to) = (self.tint(*from), self.tint(*to));
                let ramp = linear_gradient(180.0, linear_color_stop(from, 0.0), linear_color_stop(to, 1.0));
                self.window.paint_quad(fill(area, ramp));
            }
        }
    }

    fn kids(&mut self, kids: &[Drawn], is_stack: bool) {
        let corner = self.corner;
        let mut below = 0.0;
        for kid in kids {
            self.corner.y = corner.y + self.length(below);
            if is_stack {
                below += self.height(kid);
            }
            self.draw(kid);
        }
        self.corner = corner;
    }

    /// Capitals that stand apart from each other.
    fn spaced(&mut self, runs: &[Run], points: f32, face: Face, spacing: f32, spot: Point, height: f32) {
        let mut corner = self.place(spot);
        for run in runs {
            let mut letter = [0; 4];
            for one in run.words.chars() {
                let one =
                    Run { words: one.encode_utf8(&mut letter).to_owned(), colour: run.colour, weight: run.weight };
                let line = self.letters(&[one], points, face, false);
                self.write(&line, corner, height);
                corner.x += line.width + self.length(spacing);
            }
        }
    }
}

/// Squared paper.
pub(crate) fn paper(area: Bounds<Pixels>, scale: f32, paper: Hsla, grid: Hsla, window: &mut Window) {
    window.paint_quad(fill(area, paper));
    let thin = px(scale.max(1.0));
    let step = px(SQUARE * scale);
    let mut along = px(FIRST.x * scale);
    while along < area.size.width {
        window.paint_quad(fill(Bounds::new(area.origin + point(along, px(0.0)), size(thin, area.size.height)), grid));
        along += step;
    }
    let mut down = px(FIRST.y * scale);
    while down < area.size.height {
        window.paint_quad(fill(Bounds::new(area.origin + point(px(0.0), down), size(area.size.width, thin)), grid));
        down += step;
    }
}

/// A moment of a film, as large as the place for it.
pub(crate) struct Moment {
    pub time: f32,
    /// The learner asked for less motion.
    pub is_calm: bool,
    /// The caption stands in the picture.
    pub has_caption: bool,
}

pub(crate) fn film(picture: &Picture, moment: &Moment, area: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
    let scale = area.size.width / px(picture.width.max(1.0));
    window.with_content_mask(Some(ContentMask { bounds: area }), |window| {
        paper(area, scale, picture.paper.0, picture.grid.0, window);
        let mut brush = Brush::new(area.origin, scale, window, cx);
        (brush.time, brush.is_calm) = (moment.time, moment.is_calm);
        picture.scenes.iter().for_each(|scene| brush.draw(scene));
        let said = picture.captions.iter().find(|one| (one.start..one.end).contains(&moment.time));
        if let Some(caption) = said.filter(|_| moment.has_caption) {
            brush.caption(picture, &caption.lines);
        }
    });
}

impl Brush<'_> {
    fn caption(&mut self, picture: &Picture, lines: &[SharedString]) {
        let (points, line) = CAPTION;
        let look = &picture.caption;
        let run = |words: &SharedString| [Run { words: words.to_string(), colour: look.ink, weight: 500.0 }];
        let lines: Vec<_> = lines.iter().map(|words| self.letters(&run(words), points, Face::Code, false)).collect();
        let widest = lines.iter().map(|line| line.width).max().unwrap_or_default() / px(self.scale) + 56.0;
        let height = lines.len() as f32 * line + 27.0;
        let (left, top) = ((picture.width - widest) / 2.0, picture.height - 38.0 - height);
        self.block([left + 7.0, top + 7.0, widest, height], look.shade.0);
        self.block([left, top, widest, height], look.back.0);
        for (index, words) in lines.iter().enumerate() {
            let corner = self.place(at(picture.width / 2.0, top + 12.0 + index as f32 * line));
            self.write(words, corner - point(words.width / 2.0, px(0.0)), line);
        }
    }
}
