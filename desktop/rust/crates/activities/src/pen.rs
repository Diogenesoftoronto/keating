//! A pen that draws in the pixels of the web app's pictures, wherever the picture stands and however large it is.

use std::{cell::Cell, rc::Rc};

use gpui::{
    App, BorderStyle, Bounds, Font, FontWeight, Hsla, IndentAdjustment, IntoElement, LineFragment, PathBuilder,
    PathStyle, Pixels, Rgba, ShapedLine, SharedString, StrokeOptions, TextAlign, TextRun, Window, canvas, point,
    prelude::*, px, quad, size,
};
use keating_contracts::document::chart::{Area, Point, Size};
use keating_kit::{ActiveLook as _, dress, fonts};

use crate::outline::Step;

/// How large one pixel of the web app is here. It grows with the size that the learner chose for texts.
pub fn zoom(window: &Window) -> f32 {
    window.rem_size() / px(16.0)
}

pub fn at(x: f32, y: f32) -> Point {
    Point { x, y }
}

pub fn distance(from: Point, to: Point) -> f32 {
    (from.x - to.x).hypot(from.y - to.y)
}

/// Where a drawing stands in the window, and how large a pixel of the web app is there.
#[derive(Clone, Default)]
pub(crate) struct Ground(Rc<Cell<(Bounds<Pixels>, f32)>>);

impl Ground {
    pub fn set(&self, bounds: Bounds<Pixels>, window: &Window) {
        self.0.set((bounds, zoom(window)));
    }

    /// An empty sheet that fills its parent, and keeps in mind where that is.
    pub fn sheet(&self) -> impl IntoElement + use<> {
        let ground = self.clone();
        let place = move |bounds, window: &mut Window, _: &mut App| ground.set(bounds, window);
        canvas(place, |_, (), _, _| {}).absolute().inset_0().size_full()
    }

    pub fn spot(&self, position: gpui::Point<Pixels>) -> Point {
        let (bounds, zoom) = self.0.get();
        let from_corner = position - bounds.origin;
        at(f32::from(from_corner.x) / zoom, f32::from(from_corner.y) / zoom)
    }

    pub fn size(&self) -> Size {
        let (bounds, zoom) = self.0.get();
        Size { width: f32::from(bounds.size.width) / zoom, height: f32::from(bounds.size.height) / zoom }
    }
}

/// A colour with a part of another one in it. As with `color-mix` on the web, it is as clear as both of them together.
pub fn mix(one: Hsla, share: f32, other: Hsla) -> Hsla {
    let (one, other) = (Rgba::from(one), Rgba::from(other));
    let [much, rest] = [one.a * share, other.a * (1.0 - share)];
    let a = much + rest;
    let part = |one: f32, other: f32| if a > 0.0 { (one * much + other * rest) / a } else { 0.0 };
    Rgba { r: part(one.r, other.r), g: part(one.g, other.g), b: part(one.b, other.b), a }.into()
}

/// The colours that only pictures have.
#[derive(Clone, Copy)]
pub struct Tints {
    pub accent: Hsla,
    /// Something to look at again.
    pub warn: Hsla,
    /// The same two for words, which need more contrast than lines.
    pub accent_words: Hsla,
    pub warn_words: Hsla,
    /// Six colours that can be told apart.
    pub series: [Hsla; 6],
}

impl Tints {
    pub fn new(cx: &App) -> Self {
        let (of, is_dark) = (cx.colours(), cx.look().is_dark());
        let accent = if is_dark { of.green_deep } else { of.green };
        let [violet, rose, teal] =
            if is_dark { [0xb498fa, 0xe27a8e, 0x3fb5a8] } else { [0x7a4bbd, 0xb8435e, 0x1f8a7a] }
                .map(|colour| gpui::rgb(colour).into());
        let warn = |share: f32| if is_dark { of.amber } else { mix(of.amber, share, of.ink) };
        Self {
            accent,
            warn: warn(0.74),
            accent_words: of.green_deep,
            warn_words: warn(0.5),
            series: [of.series[1], accent, of.series[2], violet, rose, teal],
        }
    }
}

/// The typeface, size and weight of words in a picture.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Face {
    pub size: f32,
    pub weight: FontWeight,
    pub family: Family,
}

/// The typefaces of the app, by their use.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Family {
    #[default]
    Ui,
    Mono,
    Code,
    Reading,
    Margin,
}

pub const fn face(size: f32) -> Face {
    Face { size, weight: FontWeight::NORMAL, family: Family::Ui }
}

impl Face {
    pub const fn of(self, family: Family) -> Self {
        Self { family, ..self }
    }

    pub const fn mono(self) -> Self {
        self.of(Family::Mono)
    }

    pub const fn medium(self) -> Self {
        Self { weight: dress::MEDIUM, ..self }
    }

    pub const fn strong(self) -> Self {
        Self { weight: dress::SEMIBOLD, ..self }
    }

    pub const fn bold(self) -> Self {
        Self { weight: dress::BOLD, ..self }
    }

    fn font(self, cx: &App) -> Font {
        let of = &cx.look().fonts;
        let family = match self.family {
            Family::Ui => &of.ui,
            Family::Mono => &of.mono,
            Family::Code => &of.code,
            Family::Reading => &of.reading,
            Family::Margin => &of.margin,
        };
        Font { fallbacks: fonts::fallbacks(), weight: self.weight, ..gpui::font(family.clone()) }
    }

    fn shape(self, words: &SharedString, zoom: f32, colour: Hsla, window: &Window, cx: &App) -> ShapedLine {
        let run = TextRun {
            len: words.len(),
            font: self.font(cx),
            color: colour,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        window.text_system().shape_line(words.clone(), px(self.size * zoom), &[run], None)
    }

    pub fn width(self, words: &str, window: &Window, cx: &App) -> f32 {
        f32::from(self.shape(&words.to_owned().into(), 1.0, gpui::black(), window, cx).width)
    }

    /// Breaks words into lines that are no wider than this.
    pub fn set(self, words: &str, width: f32, cx: &App) -> Vec<SharedString> {
        let mut wrapper = cx.text_system().line_wrapper(self.font(cx), px(self.size));
        let mut lines = Vec::new();
        for line in words.lines().map(str::trim).filter(|line| !line.is_empty()) {
            let fragments = [LineFragment::text(line)];
            let breaks = wrapper.wrap_line(&fragments, px(width.max(self.size)), IndentAdjustment::NoIndent);
            let mut start = 0;
            for end in breaks.map(|boundary| boundary.ix).chain([line.len()]) {
                lines.push(line[start..end].trim().to_owned().into());
                start = end;
            }
        }
        lines
    }
}

/// Where words begin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum From {
    Left,
    Middle,
    Right,
}

/// How a line is drawn. Its ends and corners are round.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stroke {
    pub colour: Hsla,
    pub width: f32,
    pub dashes: Option<[f32; 2]>,
}

pub fn stroke(colour: Hsla, width: f32) -> Stroke {
    Stroke { colour, width, dashes: None }
}

impl Stroke {
    pub fn dashed(self, length: f32, gap: f32) -> Self {
        Self { dashes: Some([length, gap]), ..self }
    }

    fn builder(self, zoom: f32) -> PathBuilder {
        let options = StrokeOptions {
            line_width: self.width * zoom,
            line_cap: gpui::LineCap::Round,
            line_join: gpui::LineJoin::Round,
            ..StrokeOptions::default()
        };
        let path = PathBuilder::default().with_style(PathStyle::Stroke(options));
        match self.dashes {
            Some(dashes) => path.dash_array(&dashes.map(|length| px(length * zoom))),
            None => path,
        }
    }
}

pub struct Pen<'a> {
    corner: gpui::Point<Pixels>,
    zoom: f32,
    /// How large the picture is.
    pub size: Size,
    pub window: &'a mut Window,
    pub cx: &'a mut App,
}

/// A picture that fills its parent.
pub fn picture(zoom: f32, draw: impl FnOnce(&mut Pen) + 'static) -> impl IntoElement {
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, cx: &mut App| {
        let size = Size { width: f32::from(bounds.size.width) / zoom, height: f32::from(bounds.size.height) / zoom };
        draw(&mut Pen { corner: bounds.origin, zoom, size, window, cx });
    };
    canvas(|_, _, _| (), paint).absolute().inset_0().size_full()
}

impl Pen<'_> {
    /// Where a spot of the picture lies in the window.
    pub fn place(&self, spot: Point) -> gpui::Point<Pixels> {
        self.corner + point(self.length(spot.x), self.length(spot.y))
    }

    /// How long something in the picture is in the window.
    pub fn length(&self, length: f32) -> Pixels {
        px(length * self.zoom)
    }

    /// Draws a picture inside this one, with its corner at a spot and some times as large.
    pub fn inside(&mut self, corner: Point, zoom: f32, draw: impl FnOnce(&mut Pen)) {
        let corner = self.place(corner);
        let size = Size { width: self.size.width / zoom, height: self.size.height / zoom };
        draw(&mut Pen { corner, zoom: self.zoom * zoom, size, window: self.window, cx: self.cx });
    }

    /// A line through all of these.
    pub fn line(&mut self, spots: &[Point], stroke: Stroke) {
        let Some((first, others)) = spots.split_first() else { return };
        let steps: Vec<_> = [Step::Move(*first)].into_iter().chain(others.iter().copied().map(Step::Line)).collect();
        self.outline(&steps, None, Some(stroke));
    }

    /// The open tip of an arrow that comes from a spot.
    pub fn tip(&mut self, tip: Point, from: Point, length: f32, stroke: Stroke) {
        let heading = (tip.y - from.y).atan2(tip.x - from.x);
        let side = |turn: f32| {
            let (sine, cosine) = (heading + turn).sin_cos();
            at(tip.x - length * cosine, tip.y - length * sine)
        };
        self.line(&[side(0.5), tip, side(-0.5)], stroke);
    }

    pub fn disc(&mut self, middle: Point, radius: f32, fill: Option<Hsla>, edge: Option<Stroke>) {
        let area = Area { x: middle.x - radius, y: middle.y - radius, width: 2.0 * radius, height: 2.0 * radius };
        self.oval(area, fill, edge);
    }

    /// The largest ellipse in an area.
    pub fn oval(&mut self, area: Area, fill: Option<Hsla>, edge: Option<Stroke>) {
        let radii = [area.width / 2.0, area.height / 2.0];
        let middle = area.y + radii[1];
        let half = |x: f32| Step::Arc { radii, turn: 0.0, is_large: false, is_clockwise: true, to: at(x, middle) };
        let steps = [Step::Move(at(area.x, middle)), half(area.x + area.width), half(area.x), Step::Close];
        self.outline(&steps, fill, edge);
    }

    /// A rectangle with round corners.
    pub fn block(&mut self, area: Area, corner: f32, fill: Option<Hsla>, edge: Option<Stroke>) {
        if edge.is_some_and(|edge| edge.dashes.is_some()) {
            let corner = corner.min(area.width / 2.0).min(area.height / 2.0);
            let (right, bottom) = (area.x + area.width, area.y + area.height);
            let turn = |x: f32, y: f32| Step::Arc {
                radii: [corner; 2],
                turn: 0.0,
                is_large: false,
                is_clockwise: true,
                to: at(x, y),
            };
            let steps = [
                Step::Move(at(area.x + corner, area.y)),
                Step::Line(at(right - corner, area.y)),
                turn(right, area.y + corner),
                Step::Line(at(right, bottom - corner)),
                turn(right - corner, bottom),
                Step::Line(at(area.x + corner, bottom)),
                turn(area.x, bottom - corner),
                Step::Line(at(area.x, area.y + corner)),
                turn(area.x + corner, area.y),
                Step::Close,
            ];
            return self.outline(&steps, fill, edge);
        }
        // The edge of a quad lies inside it, and that of a picture on its line.
        let width = edge.map_or(0.0, |edge| edge.width);
        let bounds = Bounds::new(
            self.place(at(area.x - width / 2.0, area.y - width / 2.0)),
            size(self.length(area.width + width), self.length(area.height + width)),
        );
        let none = gpui::transparent_black();
        self.window.paint_quad(quad(
            bounds,
            self.length(corner + width / 2.0),
            fill.unwrap_or(none),
            self.length(width),
            edge.map_or(none, |edge| edge.colour),
            BorderStyle::Solid,
        ));
    }

    pub fn outline(&mut self, steps: &[Step], fill: Option<Hsla>, edge: Option<Stroke>) {
        let builders =
            [fill.map(|colour| (PathBuilder::fill(), colour)), edge.map(|edge| (edge.builder(self.zoom), edge.colour))];
        for (mut path, colour) in builders.into_iter().flatten() {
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
            // A line of a single point has no outline. There is nothing to see of it.
            if let Ok(path) = path.build() {
                self.window.paint_path(path, colour);
            }
        }
    }

    /// Words on a line. The spot is where their letters stand.
    pub fn words(&mut self, words: &SharedString, spot: Point, from: From, face: Face, colour: Hsla) {
        let shaped = face.shape(words, self.zoom, colour, self.window, self.cx);
        let share = match from {
            From::Left => 0.0,
            From::Middle => 0.5,
            From::Right => 1.0,
        };
        let corner = self.place(spot) - point(shaped.width * share, shaped.ascent);
        let height = shaped.ascent + shaped.descent;
        // A letter that no typeface has is left out. The rest is still there.
        let _ = shaped.paint(corner, height, TextAlign::Left, None, self.window, self.cx);
    }

    /// The same for several lines, one below the other.
    pub fn lines(&mut self, lines: &[SharedString], spot: Point, from: From, face: Face, leading: f32, colour: Hsla) {
        for (place, line) in lines.iter().enumerate() {
            self.words(line, at(spot.x, spot.y + place as f32 * leading), from, face, colour);
        }
    }
}
