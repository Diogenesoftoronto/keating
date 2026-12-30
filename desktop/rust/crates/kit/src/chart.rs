//! Maps: things, the arrows between them, and frames around some of them. `Chart::layout` finds a place for
//! everything; this measures the words, draws the map, and lets the learner move and enlarge it.
//!
//! A [`ChartView`] draws itself in a frame. A view with a frame of its own takes [`ChartView::stage`] and
//! [`ChartView::tools`], and observes the map.

use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash as _, Hasher as _},
    sync::Arc,
    time::Duration,
};

use gpui::{
    AnyElement, App, AppContext as _, BorderStyle, Bounds, Context, Div, Entity, Font, Global, Hsla, IntoElement,
    LineFragment, PathBuilder, Pixels, Point, Render, ShapedLine, SharedString, Task, TextAlign, TextRun, Window,
    base::{MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast::Node},
    canvas, div, point,
    prelude::*,
    px, quad, size,
};
use keating_contracts::document::chart::{self, Area, Arrow, Chart, Layout, Line, Route, Shape, Tip, Words};

use crate::{
    ActiveLook as _,
    button::icon_button,
    dress::Dress as _,
    fonts,
    glyph::{self, Glyph, icon},
    look::{Colours, rem},
    sheet::sheet,
    viewport::{Viewport, stage_height},
    waiting::loading_block,
};

/// The size of the words in things, and of those on arrows and frames, in the web app's rem.
const WORDS: f32 = 0.58;
const REMARKS: f32 = 0.5;
/// A line of words ends after this many times their size.
const WIDEST: f32 = 12.5;
/// The height of a line, in the size of its words.
const LINE: f32 = 1.4;
/// So long the page waits for a map before it says that one is coming.
const PATIENCE: Duration = Duration::from_millis(12);

pub struct ChartView {
    name: SharedString,
    /// What a screen reader says of the map.
    words: SharedString,
    chart: Arc<Chart>,
    drawing: Option<Arc<Drawing>>,
    /// The typefaces for which `drawing` is made, or is being made.
    faces: Option<Faces>,
    _laying: Option<Task<()>>,
    stage: Entity<Viewport>,
    /// The stage of the sheet that is as large as the window.
    large: Entity<Viewport>,
    is_expanded: bool,
}

impl ChartView {
    /// The name tells this map from others on the same page.
    pub fn new(name: impl Into<SharedString>, chart: impl Into<Arc<Chart>>, cx: &mut Context<Self>) -> Self {
        let (stage, large) = (cx.new(Viewport::new), cx.new(Viewport::filled));
        for viewport in [&stage, &large] {
            cx.observe(viewport, |_, _, cx| cx.notify()).detach();
        }
        let chart = chart.into();
        Self {
            name: name.into(),
            words: words(&chart),
            chart,
            drawing: None,
            faces: None,
            _laying: None,
            stage,
            large,
            is_expanded: false,
        }
    }

    /// The map on its grid, no higher than this. Ask for it before the [`tools`](Self::tools), which say how large
    /// it is drawn.
    pub fn stage(&mut self, most: Pixels, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        self.lay_out(window, cx);
        let Some(drawing) = self.drawing.clone() else {
            return loading_block("Drawing the map", cx).into_any_element();
        };
        let expanded = self.is_expanded.then(|| self.expanded(&drawing, window, cx).into_any_element());
        let height = stage_height(drawing.size, self.stage.read(cx).zoom(drawing.size), most);
        let stage = self.stage.update(cx, |stage, cx| {
            stage.stage(&self.name, self.words.clone(), drawing.size, |zoom| drawing.clone().draw(zoom), cx)
        });
        div().child(stage.h(height)).children(expanded).into_any_element()
    }

    /// The buttons that move and enlarge the map.
    pub fn tools(&mut self, cx: &mut Context<Self>) -> Div {
        let drawing = self.drawing.as_ref().map(|drawing| drawing.size).unwrap_or_default();
        let expand = icon_button(SharedString::from(format!("{} expand", self.name)), Glyph::Expand, "Expand diagram")
            .small()
            .on_click(cx.listener(|map, _, _, cx| map.expand(true, cx)));
        self.stage.update(cx, |stage, cx| stage.tools(&self.name, drawing, cx)).child(expand)
    }

    fn expand(&mut self, is_expanded: bool, cx: &mut Context<Self>) {
        self.is_expanded = is_expanded;
        cx.notify();
    }

    fn expanded(&self, drawing: &Arc<Drawing>, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let name = SharedString::from(format!("{} large", self.name));
        let height = window.viewport_size().height * 0.7;
        let (tools, stage) = self.large.update(cx, |large, cx| {
            let draw = |zoom| drawing.clone().draw(zoom);
            let stage = large.stage(&name, self.words.clone(), drawing.size, draw, cx).h(height);
            (large.tools(&name, drawing.size, cx), stage)
        });
        let map = cx.weak_entity();
        let close = move |_: &mut Window, cx: &mut App| {
            map.update(cx, |map, cx| map.expand(false, cx)).ok();
        };
        let ground = div().framed(cx.colours().line).overflow_hidden().child(stage);
        sheet(name, "Expanded diagram", close)
            .width(200.0)
            .child(div().flex().flex_col().gap(rem(0.34)).child(tools.justify_end()).child(ground))
    }

    /// Finds the places, unless that is done for these typefaces already. A large map takes a while: it is laid out
    /// beside the page, which shows the map before it until then.
    fn lay_out(&mut self, window: &Window, cx: &mut Context<Self>) {
        let faces = Faces::new(window, cx);
        if self.faces.as_ref() == Some(&faces) {
            return;
        }
        let key = key(&self.chart, &faces);
        self.faces = Some(faces.clone());
        if let Some(drawing) = cx.default_global::<Drawings>().0.get(&key) {
            self.drawing = Some(drawing.clone());
            return;
        }
        let drawing = Drawing::prepare(self.chart.clone(), faces, window, cx);
        let laying = cx.background_spawn(async move { Arc::new(drawing.lay_out()) });
        match cx.foreground_executor().block_with_timeout(PATIENCE, laying) {
            Ok(drawing) => self.keep(key, drawing, cx),
            Err(laying) => {
                self._laying = Some(cx.spawn(async move |map, cx| {
                    let drawing = laying.await;
                    map.update(cx, |map, cx| {
                        map.keep(key, drawing, cx);
                        cx.notify();
                    })
                    .ok();
                }));
            }
        }
    }

    fn keep(&mut self, key: u64, drawing: Arc<Drawing>, cx: &mut Context<Self>) {
        let drawings = &mut cx.default_global::<Drawings>().0;
        if drawings.len() >= MOST_DRAWINGS {
            drawings.clear();
        }
        drawings.insert(key, drawing.clone());
        self.drawing = Some(drawing);
    }
}

/// The map in a frame of its own, as in an answer.
impl Render for ChartView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let stage = self.stage(rem(28.0).to_pixels(window.rem_size()), window, cx);
        let (tools, of) = (self.tools(cx), cx.colours());
        let head = div()
            .group(glyph::HOST)
            .flex()
            .items_center()
            .gap(rem(0.34))
            .py(rem(0.2))
            .px(rem(0.48))
            .border_b_1()
            .border_color(of.line_soft)
            .child(icon(Glyph::Route).size(16.0))
            .child(div().flex_1().mono(0.5, cx).text_color(of.ink_soft).child("Diagram"))
            .child(tools);
        div().framed(of.line).bg(of.paper).overflow_hidden().child(head).child(stage)
    }
}

fn words(chart: &Chart) -> SharedString {
    format!("Diagram: {}.", chart.sentences().join(". ")).into()
}

/// The maps that were drawn last, so that one that comes back into view is there at once.
#[derive(Default)]
struct Drawings(HashMap<u64, Arc<Drawing>>);

impl Global for Drawings {}

const MOST_DRAWINGS: usize = 48;

fn key(chart: &Chart, faces: &Faces) -> u64 {
    let mut hasher = DefaultHasher::new();
    format!("{chart:?} {faces:?}").hash(&mut hasher);
    hasher.finish()
}

/// A typeface in the size that it has in a map at 100 %.
#[derive(Clone, Debug, PartialEq)]
struct Face {
    font: Font,
    size: Pixels,
}

impl Face {
    fn new(family: &SharedString, web: f32, window: &Window) -> Self {
        let font = Font { fallbacks: fonts::fallbacks(), ..gpui::font(family.clone()) };
        Self { font, size: rem(web).to_pixels(window.rem_size()) }
    }

    fn line(&self) -> f32 {
        f32::from(self.size) * LINE
    }

    fn shape(&self, text: &SharedString, zoom: f32, colour: Hsla, window: &Window) -> ShapedLine {
        let run = TextRun {
            len: text.len(),
            font: self.font.clone(),
            color: colour,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        window.text_system().shape_line(text.clone(), self.size * zoom, &[run], None)
    }

    /// Breaks a text into lines.
    fn set(&self, text: &str, window: &Window, cx: &App) -> Text {
        let mut wrapper = cx.text_system().line_wrapper(self.font.clone(), self.size);
        let mut lines: Vec<SharedString> = Vec::new();
        for line in text.lines().map(str::trim) {
            let fragments = [LineFragment::text(line)];
            let breaks = wrapper.wrap_line(&fragments, self.size * WIDEST, gpui::IndentAdjustment::NoIndent);
            let mut start = 0;
            for end in breaks.map(|boundary| boundary.ix).chain([line.len()]) {
                lines.push(line[start..end].trim().to_owned().into());
                start = end;
            }
        }
        let width = |line| f32::from(self.shape(line, 1.0, gpui::black(), window).width);
        let size = chart::Size {
            width: lines.iter().map(width).fold(0.0, f32::max).ceil(),
            height: lines.len() as f32 * self.line(),
        };
        Text { lines, size }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Faces {
    /// For the words in things.
    words: Face,
    /// For those on arrows and frames.
    remarks: Face,
}

impl Faces {
    fn new(window: &Window, cx: &App) -> Self {
        let fonts = &cx.look().fonts;
        Self { words: Face::new(&fonts.ui, WORDS, window), remarks: Face::new(&fonts.mono, REMARKS, window) }
    }
}

/// A text in lines, and the room that these take.
struct Text {
    lines: Vec<SharedString>,
    size: chart::Size,
}

/// A map with a place for everything, ready to be drawn in any size.
struct Drawing {
    chart: Arc<Chart>,
    layout: Layout,
    /// The size at 100 %, with some room around the map.
    size: gpui::Size<Pixels>,
    margin: f32,
    faces: Faces,
    /// The texts in things, and those on arrows and frames.
    words: HashMap<String, Text>,
    remarks: HashMap<String, Text>,
}

impl Drawing {
    /// Measures the texts. Only the page itself can do that.
    fn prepare(chart: Arc<Chart>, faces: Faces, window: &Window, cx: &App) -> Self {
        let set = |face: &Face, texts: &mut dyn Iterator<Item = &String>| {
            texts.map(|text| (text.clone(), face.set(text, window, cx))).collect()
        };
        let labels = chart.arrows.iter().filter_map(|arrow| arrow.label.as_ref());
        Self {
            words: set(&faces.words, &mut chart.items.iter().map(|item| &item.label)),
            remarks: set(&faces.remarks, &mut labels.chain(chart.groups.iter().map(|group| &group.title))),
            margin: faces.words.line() * 0.8,
            layout: Layout::default(),
            size: gpui::Size::default(),
            faces,
            chart,
        }
    }

    /// Finds the places.
    fn lay_out(mut self) -> Self {
        let measure = |text: &str, belongs: Words| match belongs {
            Words::Item(_) => self.words[text].size,
            Words::Arrow | Words::Group => self.remarks[text].size,
        };
        self.layout = self.chart.layout(self.faces.words.line(), measure);
        let with_margin = |length: f32| px((length + self.margin * 2.0).ceil());
        self.size = size(with_margin(self.layout.size.width), with_margin(self.layout.size.height));
        self
    }

    fn draw(self: Arc<Self>, zoom: f32) -> AnyElement {
        let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, cx: &mut App| {
            let margin = px(self.margin * zoom);
            let corner = bounds.origin + point(margin, margin);
            let line = self.faces.words.line();
            self.paint(&mut Pen { corner, zoom, line, of: cx.colours(), window, cx });
        };
        canvas(|_, _, _| (), paint).size_full().into_any_element()
    }

    fn paint(&self, pen: &mut Pen) {
        let (chart, layout, of) = (&self.chart, &self.layout, pen.of);
        for place in chart.frames() {
            let (frame, title) = layout.groups[place];
            pen.quad(frame, 0.18 * pen.line, of.paper_deep.opacity(0.72), of.ink_faint.opacity(0.6));
            pen.text(&self.remarks[&chart.groups[place].title], &self.faces.remarks, title, of.ink_soft);
        }
        let drawn = || layout.arrows.iter().zip(&chart.arrows).filter(|(_, arrow)| arrow.line != Line::Hidden);
        for (route, arrow) in drawn() {
            pen.arrow(route, arrow);
        }
        for (route, arrow) in drawn() {
            if let (Some(area), Some(label)) = (route.label, &arrow.label) {
                pen.quad(area, 0.12 * pen.line, of.paper, gpui::transparent_black());
                pen.text(&self.remarks[label], &self.faces.remarks, area, of.ink_soft);
            }
        }
        for (area, item) in layout.items.iter().zip(&chart.items) {
            pen.shape(item.shape, *area);
            pen.text(&self.words[&item.label], &self.faces.words, *area, of.ink);
        }
    }
}

/// Draws in the units of the layout, wherever the map stands and however large it is.
struct Pen<'a> {
    corner: Point<Pixels>,
    zoom: f32,
    /// The height of a line of words. Everything else is measured by it.
    line: f32,
    of: Colours,
    window: &'a mut Window,
    cx: &'a mut App,
}

impl Pen<'_> {
    fn length(&self, length: f32) -> Pixels {
        px(length * self.zoom)
    }

    fn at(&self, place: chart::Point) -> Point<Pixels> {
        self.corner + point(self.length(place.x), self.length(place.y))
    }

    /// The width of a thin line. It never gets thinner than a pixel.
    fn hair(&self) -> Pixels {
        self.length(1.1).max(px(1.0))
    }

    fn quad(&mut self, area: Area, radius: f32, ground: Hsla, border: Hsla) {
        let corner = self.at(chart::Point { x: area.x, y: area.y });
        let bounds = Bounds::new(corner, size(self.length(area.width), self.length(area.height)));
        let width = if border.a > 0.0 { self.hair() } else { px(0.0) };
        self.window.paint_quad(quad(bounds, self.length(radius), ground, width, border, BorderStyle::Solid));
    }

    fn path(&mut self, path: PathBuilder, colour: Hsla) {
        if let Ok(path) = path.build() {
            self.window.paint_path(path, colour);
        }
    }

    fn text(&mut self, text: &Text, face: &Face, area: Area, colour: Hsla) {
        let (line, width) = (self.length(face.line()), self.length(area.width));
        let mut y = area.y + (area.height - text.size.height) / 2.0;
        for words in &text.lines {
            let corner = self.at(chart::Point { x: area.x, y });
            let shaped = face.shape(words, self.zoom, colour, self.window);
            // A letter that no typeface has is left out. The rest of the map is still there.
            let _ = shaped.paint(corner, line, TextAlign::Center, Some(width), self.window, self.cx);
            y += face.line();
        }
    }

    fn shape(&mut self, shape: Shape, area: Area) {
        let (line, of) = (self.line, self.of);
        let half = area.width.min(area.height) / 2.0;
        match shape {
            Shape::Box => self.quad(area, 0.18 * line, of.card, of.ink),
            Shape::Round => self.quad(area, 0.55 * line, of.card, of.ink),
            Shape::Pill | Shape::Circle => self.quad(area, half, of.card, of.ink),
            Shape::Note => self.quad(area, 0.0, of.wash, of.green),
            Shape::Start | Shape::Bar => self.quad(area, half, of.ink, of.ink),
            Shape::End => {
                let edge = 0.2 * line;
                self.quad(area, half, of.card, of.ink);
                let dot = Area {
                    x: area.x + edge,
                    y: area.y + edge,
                    width: area.width - 2.0 * edge,
                    height: area.height - 2.0 * edge,
                };
                self.quad(dot, half - edge, of.ink, of.ink);
            }
            Shape::Plain => {}
            Shape::Cylinder => self.drum(area),
            Shape::Diamond | Shape::Hexagon | Shape::Slanted => {
                let corners = shape.corners(area).unwrap_or_default();
                let corners: Vec<_> = corners.into_iter().map(|corner| self.at(corner)).collect();
                for (mut path, colour) in [(PathBuilder::fill(), of.card), (PathBuilder::stroke(self.hair()), of.ink)] {
                    path.add_polygon(&corners, true);
                    self.path(path, colour);
                }
            }
        }
    }

    fn drum(&mut self, area: Area) {
        let Area { x, y, width, height } = area;
        // The upper and the lower edge are ellipses, half as high as the room that the layout left for them.
        let depth = 0.175 * self.line;
        let (left, right, middle) = (x, x + width, x + width / 2.0);
        let at = |x: f32, y: f32| self.at(chart::Point { x, y });
        // From one side to the other through a point above the sides or below them.
        let bow = |path: &mut PathBuilder, from: f32, to: f32, side: f32, top: f32| {
            let pull = 0.5523;
            let (flat, steep) = ((middle - from) * (1.0 - pull), (top - side) * pull);
            path.cubic_bezier_to(at(middle, top), at(from, side + steep), at(from + flat, top));
            path.cubic_bezier_to(at(to, side), at(to - flat, top), at(to, side + steep));
        };
        let outline = |mut path: PathBuilder| {
            path.move_to(at(left, y + depth));
            bow(&mut path, left, right, y + depth, y);
            path.line_to(at(right, y + height - depth));
            bow(&mut path, right, left, y + height - depth, y + height);
            path.close();
            path
        };
        let mut rim = PathBuilder::stroke(self.hair());
        rim.move_to(at(left, y + depth));
        bow(&mut rim, left, right, y + depth, y + 2.0 * depth);
        let (ground, border) = (outline(PathBuilder::fill()), outline(PathBuilder::stroke(self.hair())));
        self.path(ground, self.of.card);
        self.path(border, self.of.ink);
        self.path(rim, self.of.ink);
    }

    fn arrow(&mut self, route: &Route, arrow: &Arrow) {
        let Some([_, _, end]) = route.curves.last().copied() else { return };
        let (head, tail) = (route.heading(), route.tail_heading());
        // The line ends inside its tip. A thick one would stick out of the point.
        let inside = |tip: Tip, at: chart::Point, heading: chart::Point| {
            let back = if tip == Tip::None { 0.0 } else { TIP * self.line * 0.7 };
            self.at(chart::Point { x: at.x - heading.x * back, y: at.y - heading.y * back })
        };
        let width = if arrow.line == Line::Thick { self.length(2.6) } else { self.hair() };
        let mut path = PathBuilder::stroke(width);
        if arrow.line == Line::Dotted {
            path = path.dash_array(&[self.length(3.0), self.length(3.0)]);
        }
        path.move_to(inside(arrow.tail, route.start, tail));
        let last = route.curves.len() - 1;
        for (place, [first, second, to]) in route.curves.iter().enumerate() {
            let to = if place == last { inside(arrow.head, end, head) } else { self.at(*to) };
            path.cubic_bezier_to(to, self.at(*first), self.at(*second));
        }
        self.path(path, self.of.ink);
        self.tip(arrow.head, end, head);
        self.tip(arrow.tail, route.start, tail);
    }

    fn tip(&mut self, tip: Tip, at: chart::Point, heading: chart::Point) {
        let (size, of) = (TIP * self.line, self.of);
        // So far back along the arrow, and so far beside it.
        let spot = |back: f32, beside: f32| chart::Point {
            x: at.x - heading.x * back - heading.y * beside,
            y: at.y - heading.y * back + heading.x * beside,
        };
        match tip {
            Tip::None => {}
            Tip::Arrow => {
                let mut path = PathBuilder::fill();
                path.add_polygon(
                    &[(0.0, 0.0), (size, 0.42 * size), (size, -0.42 * size)]
                        .map(|(back, beside)| self.at(spot(back, beside))),
                    true,
                );
                self.path(path, of.ink);
            }
            Tip::Circle => {
                let (half, middle) = (0.4 * size, spot(0.4 * size, 0.0));
                let ring = Area { x: middle.x - half, y: middle.y - half, width: 2.0 * half, height: 2.0 * half };
                self.quad(ring, half, of.paper, of.ink);
            }
            Tip::Cross => {
                for side in [0.4 * size, -0.4 * size] {
                    let mut path = PathBuilder::stroke(self.length(1.6));
                    path.move_to(self.at(spot(0.1 * size, side)));
                    path.line_to(self.at(spot(0.9 * size, -side)));
                    self.path(path, of.ink);
                }
            }
        }
    }
}

/// The length of an arrow's tip, in lines.
const TIP: f32 = 0.5;

/// A fence of Mermaid in a text. It is drawn when it is complete and holds a map; every other one stays the code
/// that it is.
pub(crate) struct Fence;

impl MarkdownPlugin for Fence {
    fn is_block(&self) -> bool {
        true
    }

    fn name(&self) -> &str {
        "map"
    }

    fn parse(&self, node: &Node, context: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::Code(code) = node else { return None };
        code.lang.as_deref().filter(|language| language.eq_ignore_ascii_case("mermaid"))?;
        // Without its end it may still be arriving.
        let lines: Vec<_> = context.node_source(node)?.trim_end().lines().collect();
        let (_, [.., last]) = lines.split_first()? else { return None };
        if !["```", "~~~"].iter().any(|fence| last.trim_start().starts_with(fence)) {
            return None;
        }
        let chart = Arc::new(Chart::read(&code.value).ok()?);
        let words = words(&chart);
        Some(MarkdownNode::new("map", chart).accessibility_label(words))
    }

    fn render(&self, node: &MarkdownNode, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let map = node.data::<Arc<Chart>>().map(|chart| {
            // A text can be exchanged for another one with a map in the same place.
            let mut hasher = DefaultHasher::new();
            format!("{chart:?}").hash(&mut hasher);
            let start = node.source_range().map_or(0, |range| range.start);
            let name = SharedString::from(format!("map {start} {:x}", hasher.finish()));
            window.use_keyed_state(name.clone(), cx, |_, cx| ChartView::new(name, chart.clone(), cx))
        });
        div().py(rem(0.2)).children(map)
    }
}
