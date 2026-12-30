//! Finds a place for everything in a chart. `level` puts things in rows, so that most arrows point the same way.
//! A group is laid out on its own first and stands in its row as one thing. An arrow into a group is made of one
//! piece up to the frame and another one from there.

use std::collections::HashMap;

use super::{
    Arrow, Chart, Direction, End, Line, Shape,
    level::{Edge, Kind, Level},
};

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Size {
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Area {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// What a text belongs to, for whoever measures and wraps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Words {
    Item(Shape),
    Arrow,
    Group,
}

/// Where everything stands, in the unit in which the texts were measured.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Layout {
    pub size: Size,
    /// For each item the area of its shape. Its words go in the middle.
    pub items: Vec<Area>,
    /// For each group its frame and the area of its title.
    pub groups: Vec<(Area, Area)>,
    pub arrows: Vec<Route>,
}

/// The way of an arrow, from its tail to its head.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Route {
    pub start: Point,
    /// One after the other: the two points that pull at the curve, then its end.
    pub curves: Vec<[Point; 3]>,
    /// The line goes through its label, so the label needs a ground of its own.
    pub label: Option<Area>,
}

impl Area {
    fn moved(self, by: Point) -> Self {
        Self { x: self.x + by.x, y: self.y + by.y, ..self }
    }
}

impl Route {
    /// The direction in which the head points, with length one.
    pub fn heading(&self) -> Point {
        self.curves.last().map_or(Point::default(), |[_, pull, end]| direction(*pull, *end))
    }

    /// The direction in which the tail points.
    pub fn tail_heading(&self) -> Point {
        self.curves.first().map_or(Point::default(), |[pull, _, _]| direction(*pull, self.start))
    }
}

fn direction(from: Point, to: Point) -> Point {
    let (x, y) = (to.x - from.x, to.y - from.y);
    let length = x.hypot(y).max(f32::EPSILON);
    Point { x: x / length, y: y / length }
}

/// How far the slanted sides of a shape lean, as a part of its height.
const SLANT: f32 = 0.25;

impl Shape {
    /// How large the shape has to be around words of this size.
    fn around(self, words: Size, line: f32) -> Size {
        let (width, height) = (words.width + 1.4 * line, words.height + 0.9 * line);
        // A shape with corners in the middle of its sides needs as much more in both directions.
        let more = (words.width * words.height).sqrt();
        let (width, height) = match self {
            Self::Box | Self::Round | Self::Note => (width.max(2.8 * line), height),
            Self::Pill => (width.max(height) + 0.4 * line, height),
            Self::Plain => (words.width + 0.6 * line, words.height + 0.3 * line),
            Self::Slanted | Self::Hexagon => (width + 2.0 * SLANT * height, height),
            Self::Cylinder => (width, height + 0.7 * line),
            Self::Diamond => (words.width + more + 0.8 * line, words.height + more + 0.6 * line),
            Self::Circle => {
                let across = words.width.hypot(words.height) + 0.8 * line;
                (across, across)
            }
            Self::Start | Self::End => (0.8 * line, 0.8 * line),
            Self::Bar => (4.0 * line, 0.35 * line),
        };
        Size { width, height }
    }

    /// The corners of a shape that has straight sides but is no box.
    pub fn corners(self, area: Area) -> Option<Vec<Point>> {
        let Area { x, y, width, height } = area;
        let cut = SLANT * height / width;
        let corners: &[(f32, f32)] = match self {
            Self::Diamond => &[(0.5, 0.0), (1.0, 0.5), (0.5, 1.0), (0.0, 0.5)],
            Self::Hexagon => &[(cut, 0.0), (1.0 - cut, 0.0), (1.0, 0.5), (1.0 - cut, 1.0), (cut, 1.0), (0.0, 0.5)],
            Self::Slanted => &[(cut, 0.0), (1.0, 0.0), (1.0 - cut, 1.0), (0.0, 1.0)],
            _ => return None,
        };
        Some(corners.iter().map(|(across, down)| Point { x: x + across * width, y: y + down * height }).collect())
    }

    /// How far below the middle the border is, or above it, this far to the right of the middle. The size is that
    /// of the shape in a map that points down. In a map that points to the side the shape lies on its side there.
    pub(super) fn reach(self, size: Size, is_on_side: bool, aside: f32, is_below: bool) -> f32 {
        let half = size.height / 2.0;
        let part = (aside / (size.width / 2.0).max(f32::EPSILON)).clamp(-1.0, 1.0);
        let round = (1.0 - part * part).sqrt();
        match self {
            Self::Diamond => half * (1.0 - part.abs()),
            Self::Circle | Self::Start | Self::End => half * round,
            Self::Pill if is_on_side => half - size.width / 2.0 * (1.0 - round),
            Self::Hexagon if is_on_side => half - SLANT * size.width * part.abs(),
            Self::Slanted if is_on_side => {
                half - SLANT * size.width * (1.0 + if is_below { part } else { -part }) / 2.0
            }
            _ => half,
        }
    }
}

impl Chart {
    /// Lays the map out. `line` is the height of a line of text, and `measure` says how large words are.
    pub fn layout(&self, line: f32, measure: impl Fn(&str, Words) -> Size) -> Layout {
        let items = self.items.iter().map(|item| {
            let is_silent = item.label.is_empty();
            let words = if is_silent { Size::default() } else { measure(&item.label, Words::Item(item.shape)) };
            item.shape.around(words, line)
        });
        let title = |title: &str| if title.is_empty() { Size::default() } else { measure(title, Words::Group) };
        let label = |arrow: &Arrow| {
            let label = arrow.label.as_deref().filter(|_| arrow.line != Line::Hidden)?;
            let size = measure(label, Words::Arrow);
            Some(Size { width: size.width + 0.5 * line, height: size.height + 0.2 * line })
        };
        let plan = Plan {
            chart: self,
            line,
            items: items.collect(),
            titles: self.groups.iter().map(|group| title(&group.title)).collect(),
            labels: self.arrows.iter().map(label).collect(),
        };
        let block = plan.block(None, self.direction, &HashMap::new());
        let mut layout = Layout {
            size: block.size,
            items: vec![Area::default(); self.items.len()],
            groups: vec![Default::default(); self.groups.len()],
            arrows: vec![Route::default(); self.arrows.len()],
        };
        for (place, area) in block.items {
            layout.items[place] = area;
        }
        for (place, areas) in block.groups {
            layout.groups[place] = areas;
        }
        for (place, path) in block.paths {
            layout.arrows[place] = Route { start: path[0], curves: path[1..].as_chunks().0.to_vec(), label: None };
        }
        for (place, area) in block.labels {
            layout.arrows[place].label = Some(area);
        }
        layout
    }
}

/// A chart whose words have been measured.
struct Plan<'a> {
    chart: &'a Chart,
    line: f32,
    items: Vec<Size>,
    titles: Vec<Size>,
    labels: Vec<Option<Size>>,
}

/// The inside of a group, or the whole chart, measured from its own corner.
#[derive(Default)]
struct Block {
    size: Size,
    items: Vec<(usize, Area)>,
    groups: Vec<(usize, (Area, Area))>,
    /// The arrows, or the pieces of them that are in here: a point, then three for each curve.
    paths: HashMap<usize, Vec<Point>>,
    labels: Vec<(usize, Area)>,
    /// Where arrows cross the frame, counted along its edge.
    gates: HashMap<usize, f32>,
}

impl Block {
    fn shift(&mut self, by: Point) {
        self.items.iter_mut().chain(&mut self.labels).for_each(|(_, area)| *area = area.moved(by));
        self.groups.iter_mut().for_each(|(_, areas)| *areas = (areas.0.moved(by), areas.1.moved(by)));
        for point in self.paths.values_mut().flatten() {
            *point = Point { x: point.x + by.x, y: point.y + by.y };
        }
    }

    fn take(&mut self, other: Self) {
        self.items.extend(other.items);
        self.groups.extend(other.groups);
        self.paths.extend(other.paths);
        self.labels.extend(other.labels);
    }
}

impl Plan<'_> {
    /// What stands directly in this group and holds an end of an arrow, or is that end.
    fn holder(&self, mut end: End, group: Option<usize>) -> Option<End> {
        loop {
            let parent = match end {
                End::Item(place) => self.chart.items[place].group,
                End::Group(place) => self.chart.groups[place].parent,
            };
            if parent == group {
                return Some(end);
            }
            end = End::Group(parent?);
        }
    }

    /// The items and groups that stand directly in this group, in the order in which their first item comes.
    fn members(&self, group: Option<usize>) -> Vec<End> {
        let ends = (0..self.items.len()).map(End::Item).chain((0..self.titles.len()).map(End::Group));
        let mut members = vec![];
        for member in ends.filter_map(|end| self.holder(end, group)) {
            if !members.contains(&member) {
                members.push(member);
            }
        }
        members
    }

    /// Lays out what is in a group. `gates` has the arrows that cross its frame, and where.
    fn block(&self, group: Option<usize>, direction: Direction, gates: &HashMap<usize, Edge>) -> Block {
        let own = group.and_then(|group| self.chart.groups[group].direction).filter(|_| gates.is_empty());
        let direction = own.unwrap_or(direction);
        let is_flat = matches!(direction, Direction::Right | Direction::Left);
        let turned = |size: Size| if is_flat { Size { width: size.height, height: size.width } } else { size };
        let title = group.map_or(Size::default(), |group| self.titles[group]);
        let members = self.members(group);

        let mut level = Level::new(self.line, is_flat, members.len());
        for (place, arrow) in self.chart.arrows.iter().enumerate() {
            let find =
                |end| self.holder(end, group).and_then(|holder| members.iter().position(|member| *member == holder));
            // An arrow between a group and something in it has no other edge than the usual one.
            let edge = |usual| gates.get(&place).copied().unwrap_or(usual);
            match (find(arrow.from), find(arrow.to)) {
                (Some(from), Some(to)) if from != to => level.connect(place, from, to, arrow.length),
                (Some(thing), Some(_)) if arrow.from == arrow.to => level.turn_around(place, thing),
                (Some(thing), None) => level.open(place, thing, edge(Edge::Bottom), true),
                (None, Some(thing)) => level.open(place, thing, edge(Edge::Top), false),
                _ => {}
            }
        }
        let title_edge = if direction == Direction::Up { Edge::Bottom } else { Edge::Top };
        level.set_rows((!is_flat && title.width > 0.0).then_some((title, title_edge)));

        // Now it is known on which edges arrows cross the frames of the groups in here.
        let mut children: Vec<Option<Block>> = vec![];
        for (node, member) in members.iter().enumerate() {
            let (size, shape, child) = match *member {
                End::Item(item) => {
                    let shape = self.chart.items[item].shape;
                    let size = self.items[item];
                    (if shape == Shape::Bar { size } else { turned(size) }, shape, None)
                }
                End::Group(group) => {
                    let ends_inside = |(arrow, comes_in, _): &(usize, bool, Edge)| {
                        let arrow = &self.chart.arrows[*arrow];
                        (if *comes_in { arrow.to } else { arrow.from }) != End::Group(group)
                    };
                    let gates = level.arrows_at(node).filter(ends_inside).map(|(arrow, _, edge)| (arrow, edge));
                    let child = self.block(Some(group), direction, &gates.collect());
                    (turned(child.size), Shape::Box, Some(child))
                }
            };
            (level.nodes[node].size, level.nodes[node].shape) = (size, shape);
            children.push(child);
        }
        for strand in &mut level.strands {
            for (end, gate) in strand.ends.iter().zip(&mut strand.gates) {
                let child = children.get(*end).and_then(Option::as_ref);
                *gate = child
                    .and_then(|child| child.gates.get(&strand.arrow))
                    .map(|x| x - level.nodes[*end].size.width / 2.0);
            }
        }
        level.arrange(|arrow| self.labels[arrow].filter(|_| !gates.contains_key(&arrow)).map(turned));

        let padding = if group.is_some() { 0.8 * self.line } else { 0.0 };
        let band = if is_flat && title.width > 0.0 { title.height } else { 0.0 };
        let inner = level.stack(padding, if is_flat { title.width + 2.0 * padding } else { 0.0 });
        let left = padding + band;
        let size = turned(Size { width: left + inner.width + padding, height: inner.height });
        let turn = |point: Point| {
            let (across, along) = (left + point.x, point.y);
            match direction {
                Direction::Down => Point { x: across, y: along },
                Direction::Up => Point { x: across, y: size.height - along },
                Direction::Right => Point { x: along, y: across },
                Direction::Left => Point { x: size.width - along, y: across },
            }
        };
        let area = |middle: Point, size: Size| {
            let (Point { x, y }, Size { width, height }) = (turn(middle), turned(size));
            Area { x: x - width / 2.0, y: y - height / 2.0, width, height }
        };

        let mut block = Block { size, ..Block::default() };
        let mut title_area = Area { x: padding, y: 0.45 * self.line, width: title.width, height: title.height };
        for node in &level.nodes {
            match node.kind {
                Kind::Label(arrow) => block.labels.push((arrow, area(node.middle, node.size))),
                Kind::Title(_) => title_area = area(node.middle, node.size),
                _ => {}
            }
        }
        for (node, member) in members.iter().enumerate() {
            let area = area(level.nodes[node].middle, level.nodes[node].size);
            match (member, &mut children[node]) {
                (End::Item(item), _) => block.items.push((*item, area)),
                (End::Group(_), child) => {
                    child.iter_mut().for_each(|child| child.shift(Point { x: area.x, y: area.y }))
                }
            }
        }
        for strand in &level.strands {
            let mut path: Vec<Point> = level.path(strand).into_iter().map(turn).collect();
            let [mut first, mut last] = strand.ends;
            if strand.is_up {
                path.reverse();
                (first, last) = (last, first);
            }
            let mut piece_in = |node: usize| children.get_mut(node)?.as_mut()?.paths.remove(&strand.arrow);
            if let Some(piece) = piece_in(first) {
                path.splice(..1, piece);
            }
            if let Some(piece) = piece_in(last) {
                path.pop();
                path.extend(piece);
            }
            block.paths.insert(strand.arrow, path);
            for end in strand.ends.map(|end| &level.nodes[end]).iter().filter(|end| matches!(end.kind, Kind::Gate(_))) {
                block.gates.insert(strand.arrow, left + end.middle.x);
            }
        }
        for item in &level.loops {
            let (path, label) = level.round(item);
            block.paths.insert(item.arrow, path.into_iter().map(turn).collect());
            block.labels.extend(label.map(|(middle, size)| (item.arrow, area(middle, size))));
        }
        children.into_iter().flatten().for_each(|child| block.take(child));
        if let Some(group) = group {
            block.groups.push((group, (Area { x: 0.0, y: 0.0, width: size.width, height: size.height }, title_area)));
        }
        block
    }
}
