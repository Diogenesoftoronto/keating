//! Rows of things with arrows from each row to later ones. Everything in here points down; `layout` turns the
//! result for a map that points elsewhere. The steps are the usual ones for such drawings: turn the arrows that
//! close a circle, give every thing a row, let long arrows bend in the rows that they pass, find an order for
//! each row in which few arrows cross, and move everything until the arrows are as straight as they can be.

use std::{collections::BTreeMap, ops::Range};

use super::{
    Shape,
    layout::{Point, Size},
};

/// An edge of the frame around all this.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// An item, or a group with everything in it.
    Thing,
    /// Where an arrow crosses the frame.
    Gate(Edge),
    /// The title of the frame, on this edge.
    Title(Edge),
    /// Where a long arrow passes a row.
    Bend,
    /// The words of this arrow.
    Label(usize),
}

pub struct Node {
    pub kind: Kind,
    pub shape: Shape,
    pub size: Size,
    pub middle: Point,
    /// The room on its right side for arrows from it to itself, and how high its row has to be for them.
    room: Size,
    row: usize,
    /// Which one it is in its row, from the left.
    place: usize,
    /// The connected part of the map that it belongs to.
    part: usize,
}

/// An arrow from a row to a later one. Pairs have the upper end first.
pub struct Strand {
    pub arrow: usize,
    pub ends: [usize; 2],
    /// Whether the arrow itself points up.
    pub is_up: bool,
    /// Where it has to touch its ends, counted from their middle to the right, if that is not free.
    pub gates: [Option<f32>; 2],
    /// How many rows it goes down at least.
    length: usize,
    /// Whether it passes other rows with things in them.
    is_long: bool,
    links: Range<usize>,
}

/// The part of a strand from one row to the next.
struct Link {
    strand: usize,
    ends: [usize; 2],
    /// Where it touches its ends, counted from their middle to the right.
    asides: [f32; 2],
    /// How much it matters that it is straight.
    weight: f32,
}

/// An arrow from a thing to itself, on its right side.
pub struct Loop {
    pub arrow: usize,
    node: usize,
    label: Option<Size>,
    /// How far below the middle of the thing its label is, and the places where it leaves and comes back.
    asides: [f32; 3],
}

/// Steps smaller than this cannot be seen.
const STILL: f32 = 0.01;

pub struct Level {
    /// The height of a line of text. All distances follow from it.
    line: f32,
    /// Whether the map points to the right or the left in the end.
    is_flat: bool,
    pub nodes: Vec<Node>,
    pub strands: Vec<Strand>,
    pub loops: Vec<Loop>,
    links: Vec<Link>,
    /// For the upper and the lower end of links: which links have this end at a node.
    links_at: [Vec<Vec<usize>>; 2],
    rows: Vec<Vec<usize>>,
    /// Where each row begins and ends.
    bands: Vec<(f32, f32)>,
}

impl Kind {
    fn edge(self) -> Option<Edge> {
        match self {
            Self::Gate(edge) | Self::Title(edge) => Some(edge),
            _ => None,
        }
    }
}

impl Level {
    pub fn new(line: f32, is_flat: bool, things: usize) -> Self {
        let mut level = Self {
            line,
            is_flat,
            nodes: vec![],
            strands: vec![],
            loops: vec![],
            links: vec![],
            links_at: Default::default(),
            rows: vec![],
            bands: vec![],
        };
        for _ in 0..things {
            level.add(Kind::Thing, Size::default(), 0);
        }
        level
    }

    fn add(&mut self, kind: Kind, size: Size, row: usize) -> usize {
        let (shape, middle, room) = (Shape::Box, Point::default(), Size::default());
        self.nodes.push(Node { kind, shape, size, middle, room, row, place: 0, part: usize::MAX });
        self.nodes.len() - 1
    }

    pub fn connect(&mut self, arrow: usize, from: usize, to: usize, length: usize) {
        self.strands.push(Strand {
            arrow,
            ends: [from, to],
            is_up: false,
            gates: [None; 2],
            length,
            is_long: false,
            links: 0..0,
        });
    }

    /// An arrow that crosses the frame on this edge, or ends at it.
    pub fn open(&mut self, arrow: usize, thing: usize, edge: Edge, is_leaving: bool) {
        let gate = self.add(Kind::Gate(edge), Size::default(), 0);
        let is_top = edge == Edge::Top;
        let (upper, lower) = if is_top { (gate, thing) } else { (thing, gate) };
        self.connect(arrow, upper, lower, 1);
        if let Some(strand) = self.strands.last_mut() {
            strand.is_up = is_top == is_leaving;
        }
    }

    pub fn turn_around(&mut self, arrow: usize, node: usize) {
        self.loops.push(Loop { arrow, node, label: None, asides: [0.0; 3] });
    }

    /// The arrows at a thing: each with whether it comes in, and the edge of the thing that it touches.
    pub fn arrows_at(&self, node: usize) -> impl Iterator<Item = (usize, bool, Edge)> {
        self.strands.iter().flat_map(move |strand| {
            let ends = [(strand.ends[0], strand.is_up, Edge::Bottom), (strand.ends[1], !strand.is_up, Edge::Top)];
            ends.into_iter().filter(move |end| end.0 == node).map(|(_, comes_in, edge)| (strand.arrow, comes_in, edge))
        })
    }

    /// For every node the strands that go down from it.
    fn strands_below(&self) -> Vec<Vec<usize>> {
        let mut below = vec![vec![]; self.nodes.len()];
        for (place, strand) in self.strands.iter().enumerate() {
            below[strand.ends[0]].push(place);
        }
        below
    }

    /// Turns the arrows that would close a circle, so that all can point down. Returns the nodes in an order in
    /// which every strand leads to a later one.
    fn turn_back(&mut self) -> Vec<usize> {
        let below = self.strands_below();
        let is_target = |node: &usize| self.strands.iter().any(|strand| strand.ends[1] == *node);
        let (targets, mut starts): (Vec<_>, Vec<_>) = (0..self.nodes.len()).partition(is_target);
        starts.extend(targets);
        let mut is_seen = vec![false; self.nodes.len()];
        let mut is_open = vec![false; self.nodes.len()];
        let (mut order, mut closing) = (vec![], vec![]);
        for start in starts {
            let mut way = vec![(start, 0)];
            while let Some((node, next)) = way.last_mut() {
                let node = *node;
                if *next == 0 {
                    if is_seen[node] {
                        way.pop();
                        continue;
                    }
                    (is_seen[node], is_open[node]) = (true, true);
                }
                *next += 1;
                if let Some(&strand) = below[node].get(*next - 1) {
                    let to = self.strands[strand].ends[1];
                    if is_open[to] {
                        closing.push(strand);
                    } else {
                        way.push((to, 0));
                    }
                } else {
                    is_open[node] = false;
                    order.push(node);
                    way.pop();
                }
            }
        }
        for strand in closing {
            let strand = &mut self.strands[strand];
            strand.ends.reverse();
            strand.is_up = !strand.is_up;
        }
        order.reverse();
        order
    }

    /// Gives everything a row. What stands on an edge of the frame gets a row of its own there.
    pub fn set_rows(&mut self, title: Option<(Size, Edge)>) {
        if let Some((size, edge)) = title {
            self.add(Kind::Title(edge), size, 0);
        }
        let order = self.turn_back();
        let below = self.strands_below();
        let first = usize::from(self.nodes.iter().any(|node| node.kind.edge() == Some(Edge::Top)));
        for node in self.nodes.iter_mut().filter(|node| node.kind.edge() != Some(Edge::Top)) {
            node.row = first;
        }
        for &node in &order {
            for strand in below[node].iter().map(|strand| &self.strands[*strand]) {
                self.nodes[strand.ends[1]].row =
                    self.nodes[strand.ends[1]].row.max(self.nodes[node].row + strand.length);
            }
        }
        let things = self.nodes.iter().filter(|node| node.kind == Kind::Thing);
        let last = things.map(|node| node.row + 1).max().unwrap_or(first);
        for node in self.nodes.iter_mut().filter(|node| node.kind.edge() == Some(Edge::Bottom)) {
            node.row = last;
        }
        // A thing with more arrows below than above comes nearer to those below, so that they get shorter.
        for &node in order.iter().rev() {
            let above = self.strands.iter().filter(|strand| strand.ends[1] == node).count();
            if self.nodes[node].kind == Kind::Thing && below[node].len() > above {
                let rows = below[node].iter().map(|strand| &self.strands[*strand]);
                let nearest = rows.map(|strand| self.nodes[strand.ends[1]].row - strand.length).min();
                self.nodes[node].row = nearest.unwrap_or_default();
            }
        }
    }

    /// Finds the order in the rows and the places from left to right.
    pub fn arrange(&mut self, label: impl Fn(usize) -> Option<Size>) {
        self.make_room(&label);
        self.link(label);
        self.order();
        self.spread();
        self.place();
        self.align();
        self.straighten();
        self.trim();
    }

    /// Makes room for arrows from a thing to itself, one below the other.
    fn make_room(&mut self, label: impl Fn(usize) -> Option<Size>) {
        for (place, node) in self.nodes.iter_mut().enumerate() {
            let mut loops: Vec<_> = self.loops.iter_mut().filter(|item| item.node == place).collect();
            loops.iter_mut().for_each(|item| item.label = label(item.arrow));
            let size = |of: fn(Size) -> f32| loops.iter().filter_map(|item| item.label.map(of)).fold(0.0, f32::max);
            let (width, height) = (size(|label| label.width), size(|label| label.height));
            let count = loops.len() as f32;
            // Labels that are higher together than the thing stand beside more than the thing.
            let step = (height + 0.2 * self.line).max(self.line);
            let step_there = step.min(0.9 * node.size.height / count);
            for (place, item) in loops.into_iter().enumerate() {
                let steps = place as f32 - (count - 1.0) / 2.0;
                item.asides = [steps * step, (steps - 0.3) * step_there, (steps + 0.3) * step_there];
                node.room = Size { width: width + 1.4 * self.line, height: count * step };
            }
        }
    }

    /// Gives labels rows of their own, and every arrow a node in each row that it passes.
    fn link(&mut self, label: impl Fn(usize) -> Option<Size>) {
        let count = self.nodes.iter().map(|node| node.row + 1).max().unwrap_or_default();
        // A label stands beside the start of its arrow: below this row.
        let above_label = |level: &Self, strand: &Strand| {
            let [upper, lower] = strand.ends.map(|node| level.nodes[node].row);
            if strand.is_up { lower - 1 } else { upper }
        };
        let mut has_labels = vec![false; count];
        for strand in self.strands.iter().filter(|strand| label(strand.arrow).is_some()) {
            has_labels[above_label(self, strand)] = true;
        }
        let rows: Vec<usize> =
            (0..count).map(|row| row + has_labels[..row].iter().filter(|has_labels| **has_labels).count()).collect();
        for place in 0..self.strands.len() {
            let strand = &self.strands[place];
            let (ends, gates) = (strand.ends, strand.gates);
            let [upper, lower] = ends.map(|node| self.nodes[node].row);
            let label = label(strand.arrow).map(|size| (rows[above_label(self, strand)] + 1, size, strand.arrow));
            let start = self.links.len();
            let mut last = ends[0];
            for row in rows[upper] + 1..=rows[lower] {
                let next = match label {
                    _ if row == rows[lower] => ends[1],
                    Some((label_row, size, arrow)) if row == label_row => self.add(Kind::Label(arrow), size, row),
                    _ => self.add(Kind::Bend, Size::default(), row),
                };
                let passing = [last, next].iter().filter(|node| !ends.contains(node)).count();
                // The weights of Graphviz: what passes a row is kept straighter than what ends there.
                let weight = [1.0, 2.0, 8.0][passing];
                self.links.push(Link { strand: place, ends: [last, next], asides: [0.0; 2], weight });
                last = next;
            }
            self.links[start].asides[0] = gates[0].unwrap_or_default();
            if let Some(link) = self.links.last_mut() {
                link.asides[1] = gates[1].unwrap_or_default();
            }
            let links = start..self.links.len();
            let strand = &mut self.strands[place];
            (strand.links, strand.is_long) = (links, lower - upper > 1);
        }
        let is_original = |node: &&mut Node| !matches!(node.kind, Kind::Bend | Kind::Label(_));
        for node in self.nodes.iter_mut().filter(is_original) {
            node.row = rows[node.row];
        }
        for side in 0..2 {
            self.links_at[side] = vec![vec![]; self.nodes.len()];
            for (place, link) in self.links.iter().enumerate() {
                self.links_at[side][link.ends[side]].push(place);
            }
        }
        self.rows = vec![vec![]; self.nodes.iter().map(|node| node.row + 1).max().unwrap_or_default()];
    }

    /// Puts each row in an order in which few arrows cross. Parts that no arrow connects stay beside each other.
    fn order(&mut self) {
        let mut starts: Vec<usize> = (0..self.nodes.len()).collect();
        starts.sort_by_key(|node| (!matches!(self.nodes[*node].kind, Kind::Title(_)), self.nodes[*node].row));
        let mut parts = 0;
        for &start in &starts {
            let mut open = vec![start];
            let is_new = self.nodes[start].part == usize::MAX;
            while let Some(node) = open.pop() {
                if self.nodes[node].part == usize::MAX {
                    self.nodes[node].part = parts;
                    let links =
                        (0..2).flat_map(|side| self.links_at[side][node].iter().map(move |link| (link, 1 - side)));
                    open.extend(links.map(|(link, other)| self.links[*link].ends[other]));
                }
            }
            parts += usize::from(is_new);
        }
        // Walking down from the first thing keeps the order in which the tutor wrote the branches.
        starts.sort_by_key(|node| self.nodes[*node].part);
        let mut is_seen = vec![false; self.nodes.len()];
        for start in starts {
            let mut open = vec![start];
            while let Some(node) = open.pop() {
                if !std::mem::replace(&mut is_seen[node], true) {
                    self.rows[self.nodes[node].row].push(node);
                    open.extend(self.links_at[0][node].iter().rev().map(|link| self.links[*link].ends[1]));
                }
            }
        }
        (0..self.rows.len()).for_each(|row| self.count_places(row));
        self.swap(false);
        let mut best = (self.crossings(), self.rows.clone());
        let mut in_vain = 0;
        for sweep in 0..24 {
            if best.0 == 0 || in_vain == 6 {
                break;
            }
            // Every other time, nodes also change sides when that is no better. It gets out of dead ends.
            let is_turned = sweep % 4 > 1;
            if sweep % 2 == 0 {
                (1..self.rows.len()).for_each(|row| self.sort(row, 1, is_turned));
            } else {
                (1..self.rows.len()).rev().for_each(|row| self.sort(row - 1, 0, is_turned));
            }
            self.swap(is_turned);
            let crossings = self.crossings();
            in_vain += 1;
            if crossings < best.0 {
                best = (crossings, self.rows.clone());
                in_vain = 0;
            }
        }
        self.rows = best.1;
        (0..self.rows.len()).for_each(|row| self.count_places(row));
    }

    fn count_places(&mut self, row: usize) {
        for (place, node) in self.rows[row].iter().enumerate() {
            self.nodes[*node].place = place;
        }
    }

    /// Where a link touches a row, counted in places.
    fn spot(&self, link: usize, side: usize) -> f64 {
        let link = &self.links[link];
        let node = &self.nodes[link.ends[side]];
        node.place as f64 + f64::from(link.asides[side] / node.size.width.max(1.0))
    }

    /// Orders a row by what its nodes are linked to in the row above (`side` 1, their lower end) or below (0).
    fn sort(&mut self, row: usize, side: usize, is_turned: bool) {
        let mut sorted = Vec::with_capacity(self.rows[row].len());
        for part in self.rows[row].chunk_by(|one, two| self.nodes[*one].part == self.nodes[*two].part) {
            let mean = |node: &usize| {
                let links = &self.links_at[side][*node];
                let sum: f64 = links.iter().map(|link| self.spot(*link, 1 - side)).sum();
                (!links.is_empty()).then(|| (sum / links.len() as f64, *node))
            };
            let mut linked: Vec<_> = part.iter().filter_map(mean).collect();
            if is_turned {
                linked.reverse();
            }
            linked.sort_by(|one, two| one.0.total_cmp(&two.0));
            let mut linked = linked.into_iter();
            // What has no link there keeps its place.
            let is_free = |node: &usize| !self.links_at[side][*node].is_empty();
            sorted.extend(part.iter().map(|node| {
                let next = if is_free(node) { linked.next() } else { None };
                next.map_or(*node, |(_, node)| node)
            }));
        }
        self.rows[row] = sorted;
        self.count_places(row);
    }

    /// Swaps neighbours as long as fewer arrows cross afterwards, or at first also when as many do.
    fn swap(&mut self, takes_equal: bool) {
        for pass in 0..8 {
            let mut is_better = false;
            for row in 0..self.rows.len() {
                for place in 1..self.rows[row].len() {
                    let [left, right] = [self.rows[row][place - 1], self.rows[row][place]];
                    if self.nodes[left].part != self.nodes[right].part {
                        continue;
                    }
                    let (mut now, mut then) = (0, 0);
                    for side in 0..2 {
                        for one in &self.links_at[side][left] {
                            let one = self.spot(*one, 1 - side);
                            for two in &self.links_at[side][right] {
                                let two = self.spot(*two, 1 - side);
                                now += usize::from(one > two);
                                then += usize::from(one < two);
                            }
                        }
                    }
                    if then < now || (takes_equal && pass < 4 && now > 0 && then == now) {
                        self.rows[row].swap(place - 1, place);
                        (self.nodes[left].place, self.nodes[right].place) = (place, place - 1);
                        is_better = true;
                    }
                }
            }
            if !is_better {
                break;
            }
        }
    }

    fn crossings(&self) -> usize {
        let mut count = 0;
        for row in &self.rows {
            let links = row.iter().flat_map(|node| &self.links_at[0][*node]);
            let mut spots: Vec<_> = links.map(|link| (self.spot(*link, 0), self.spot(*link, 1))).collect();
            spots.sort_by(|one, two| one.0.total_cmp(&two.0).then(one.1.total_cmp(&two.1)));
            let mut seen: Vec<f64> = Vec::with_capacity(spots.len());
            for (_, spot) in spots {
                let place = seen.partition_point(|other| *other <= spot);
                count += seen.len() - place;
                seen.insert(place, spot);
            }
        }
        count
    }

    /// Gives the arrows on one side of a thing places of their own, in the order in which they go on. Those that
    /// only go to the next row stand around the middle. Where there is no room for all, they meet in the middle.
    fn spread(&mut self) {
        for node in 0..self.nodes.len() {
            for side in 0..2 {
                let strand = |link: &usize| &self.strands[self.links[*link].strand];
                let free = self.links_at[side][node].iter().filter(|link| strand(link).gates[side].is_none());
                let mut links: Vec<usize> = free.copied().collect();
                if self.nodes[node].kind != Kind::Thing || links.len() < 2 {
                    continue;
                }
                links.sort_by(|one, two| self.spot(*one, 1 - side).total_cmp(&self.spot(*two, 1 - side)));
                let last = links.len() - 1;
                let near = |link: &usize| !strand(link).is_long;
                let ends = (links.iter().position(near), links.iter().rposition(near));
                let mut middle = (ends.0.unwrap_or(0) + ends.1.unwrap_or(last)) as f32 / 2.0;
                let Node { size, shape, .. } = &self.nodes[node];
                let room = match shape {
                    Shape::Diamond | Shape::Circle => size.width * 0.25,
                    _ => size.width / 2.0 - 0.4 * self.line,
                };
                let step_from = |middle: f32| (room / middle.max(last as f32 - middle)).min(0.9 * self.line);
                let least = 0.35 * self.line;
                if step_from(middle) < least {
                    middle = last as f32 / 2.0;
                }
                let step = Some(step_from(middle)).filter(|step| *step >= least).unwrap_or_default();
                for (place, link) in links.into_iter().enumerate() {
                    self.links[link].asides[side] = (place as f32 - middle) * step;
                }
            }
        }
    }

    /// How far apart the middles of two neighbours have to be.
    fn apart(&self, left: usize, right: usize) -> f32 {
        let [left, right] = [left, right].map(|node| &self.nodes[node]);
        let space = match (left.kind, right.kind) {
            (Kind::Thing, Kind::Thing) if self.is_flat => 0.9,
            (Kind::Thing, Kind::Thing) => 1.6,
            _ => 0.7,
        };
        left.size.width / 2.0 + left.room.width + space * self.line + right.size.width / 2.0
    }

    fn x(&self, link: &Link, side: usize) -> f32 {
        self.nodes[link.ends[side]].middle.x + link.asides[side]
    }

    /// Where a node wants to be for the links that have one of these ends at it, and how much.
    fn wish(&self, node: usize, sides: &[usize]) -> (f32, f32) {
        let (mut sum, mut weight) = (0.0, 0.0);
        for &side in sides {
            for link in self.links_at[side][node].iter().map(|link| &self.links[*link]) {
                sum += link.weight * (self.x(link, 1 - side) - link.asides[side]);
                weight += link.weight;
            }
        }
        if weight == 0.0 { (self.nodes[node].middle.x, 0.01) } else { (sum / weight, weight) }
    }

    /// Moves neighbours as near to where they want to be as their order and their sizes allow: those that would
    /// overlap stand side by side around the mean of their wishes.
    fn settle(&mut self, nodes: &[usize], wishes: &[(f32, f32)]) {
        let mut offsets: Vec<f32> = vec![];
        let mut pools: Vec<(f32, f32, usize)> = vec![];
        for (place, (x, weight)) in wishes.iter().enumerate() {
            let offset = if place == 0 { 0.0 } else { offsets[place - 1] + self.apart(nodes[place - 1], nodes[place]) };
            offsets.push(offset);
            let mut pool = ((x - offset) * weight, *weight, 1);
            while let Some(last) = pools.pop_if(|last| last.0 / last.1 >= pool.0 / pool.1) {
                pool = (pool.0 + last.0, pool.1 + last.1, pool.2 + last.2);
            }
            pools.push(pool);
        }
        let places = pools.iter().flat_map(|(sum, weight, count)| std::iter::repeat_n(sum / weight, *count));
        for ((node, offset), x) in nodes.iter().zip(offsets).zip(places) {
            self.nodes[*node].middle.x = x + offset;
        }
    }

    /// Moves everything to where its arrows are nearly straight, each connected part on its own, and then the
    /// parts as near to each other as they can be.
    fn place(&mut self) {
        let count = self.nodes.iter().map(|node| node.part + 1).max().unwrap_or_default();
        let mut parts: Vec<Vec<Vec<usize>>> = vec![vec![]; count];
        for row in &self.rows {
            for nodes in row.chunk_by(|one, two| self.nodes[*one].part == self.nodes[*two].part) {
                parts[self.nodes[nodes[0]].part].push(nodes.to_vec());
            }
        }
        let mut last_in: Vec<Option<usize>> = vec![None; self.rows.len()];
        for rows in &parts {
            for nodes in rows {
                self.settle(nodes, &vec![(0.0, 1.0); nodes.len()]);
            }
            for round in 0..32 {
                let is_down = round % 2 == 0;
                let sides: &[usize] = if round >= 8 {
                    &[0, 1]
                } else if is_down {
                    &[1]
                } else {
                    &[0]
                };
                for step in 0..rows.len() {
                    let nodes = &rows[if is_down { step } else { rows.len() - 1 - step }];
                    let wishes: Vec<_> = nodes.iter().map(|node| self.wish(*node, sides)).collect();
                    self.settle(nodes, &wishes);
                }
            }
            let mut by = f32::MIN;
            for nodes in rows {
                let first = &self.nodes[nodes[0]];
                let last = &mut last_in[first.row];
                let least =
                    last.map_or(first.size.width / 2.0, |last| self.nodes[last].middle.x + self.apart(last, nodes[0]));
                by = by.max(least - first.middle.x);
                *last = nodes.last().copied();
            }
            rows.iter().flatten().for_each(|node| self.nodes[*node].middle.x += by);
        }
        // Little below a long title stands in its middle.
        let right = |node: &Node| node.middle.x + node.size.width / 2.0 + node.room.width;
        let (titles, others): (Vec<_>, Vec<_>) =
            self.nodes.iter().partition(|node| matches!(node.kind, Kind::Title(_)));
        let [title, rest] = [titles, others].map(|nodes| nodes.into_iter().map(right).fold(0.0, f32::max));
        if title > rest {
            for node in self.nodes.iter_mut().filter(|node| !matches!(node.kind, Kind::Title(_))) {
                node.middle.x += (title - rest) / 2.0;
            }
        }
    }

    /// Takes small steps out of the arrows: things with arrows between them come into one line, together with what
    /// is in one line with them already. What is alone before or after the other comes first.
    fn align(&mut self) {
        // For each pair of things from one row to the next: how far the lower one would be from the upper one.
        let mut pairs: BTreeMap<[usize; 2], Vec<f32>> = BTreeMap::new();
        for strand in self.strands.iter().filter(|strand| !strand.is_long) {
            let asides = self.links[strand.links.start].asides[0] - self.links[strand.links.end - 1].asides[1];
            if strand.ends.iter().all(|node| self.nodes[*node].kind == Kind::Thing) {
                pairs.entry(strand.ends).or_default().push(asides);
            }
        }
        let step = |level: &Self, [upper, lower]: [usize; 2]| {
            let asides = &pairs[&[upper, lower]];
            let mean = asides.iter().sum::<f32>() / asides.len() as f32;
            level.nodes[upper].middle.x + mean - level.nodes[lower].middle.x
        };
        let mut steps = vec![];
        for pair in pairs.keys() {
            let is_shared = (0..2).any(|side| pairs.keys().filter(|other| other[side] == pair[side]).count() > 1);
            let step = step(self, *pair).abs();
            if step < if is_shared { 0.6 } else { 1.5 } * self.line {
                steps.push((step >= STILL, is_shared, step, *pair));
            }
        }
        steps.sort_by(|one, two| (one.0, one.1).cmp(&(two.0, two.1)).then(one.2.total_cmp(&two.2)));
        let mut line_of: Vec<usize> = (0..self.nodes.len()).collect();
        let mut lines: Vec<Vec<usize>> = (0..self.nodes.len()).map(|node| vec![node]).collect();
        for (.., pair) in steps {
            let by = step(self, pair);
            let [upper, lower] = pair.map(|node| line_of[node]);
            let mut moves = [(lower, by), (upper, -by)];
            moves.sort_by_key(|(line, _)| lines[*line].len());
            if upper != lower && moves.iter().any(|(line, by)| self.shift(&lines[*line], *by)) {
                let moved = std::mem::take(&mut lines[moves[0].0]);
                moved.iter().for_each(|node| line_of[*node] = moves[1].0);
                lines[moves[1].0].extend(moved);
            }
        }
    }

    /// Moves these nodes to the side, and what only belongs to arrows out of their way. Does nothing when there is
    /// something else in the way.
    fn shift(&mut self, nodes: &[usize], by: f32) -> bool {
        let mut moves = vec![];
        for &node in nodes {
            let mut last = (node, self.nodes[node].middle.x + by);
            moves.push(last);
            loop {
                let Node { row, place, .. } = self.nodes[last.0];
                let next = if by < 0.0 { place.checked_sub(1) } else { Some(place + 1) };
                let Some(&next) = next.and_then(|next| self.rows[row].get(next)) else { break };
                if nodes.contains(&next) {
                    break;
                }
                let x = self.nodes[next].middle.x;
                let least =
                    if by < 0.0 { last.1 - self.apart(next, last.0) } else { last.1 + self.apart(last.0, next) };
                if (by < 0.0 && x <= least + STILL) || (by >= 0.0 && x >= least - STILL) {
                    break;
                }
                if matches!(self.nodes[next].kind, Kind::Thing | Kind::Title(_)) {
                    return false;
                }
                last = (next, least);
                moves.push(last);
            }
        }
        moves.into_iter().for_each(|(node, x)| self.nodes[node].middle.x = x);
        true
    }

    /// Puts what an arrow passes in one line with one of its ends, as far as there is room.
    fn straighten(&mut self) {
        for strand in &self.strands {
            let links = &self.links[strand.links.clone()];
            let is_gate = strand.ends.map(|node| matches!(self.nodes[node].kind, Kind::Gate(_)));
            let mut nodes: Vec<usize> = links.iter().map(|link| link.ends[0]).chain([strand.ends[1]]).collect();
            if !is_gate[1] {
                nodes.pop();
            }
            let mut nodes = &nodes[usize::from(!is_gate[0])..];
            // Where several arrows part or meet, each is easier to follow at its other end.
            let crowds = [0, 1].map(|side| self.links_at[side][strand.ends[side]].len());
            let is_lower_first = is_gate[0] || (!is_gate[1] && crowds[1] < crowds[0]);
            let ends = [self.x(&links[0], 0), self.x(&links[links.len() - 1], 1)];
            let [first, second] = if is_lower_first { [ends[1], ends[0]] } else { ends };
            while let Some(node) = nodes.first() {
                let mut room = self.room(*node);
                let mut count = 1;
                for node in &nodes[1..] {
                    let next = self.room(*node);
                    let next = (room.0.max(next.0), room.1.min(next.1));
                    if next.0 > next.1 {
                        break;
                    }
                    (room, count) = (next, count + 1);
                }
                let fits = |x: &&f32| room.0 <= **x && **x <= room.1;
                let x = [first, second].iter().find(fits).copied().unwrap_or(first.max(room.0).min(room.1));
                for node in &nodes[..count] {
                    self.nodes[*node].middle.x = x;
                }
                nodes = &nodes[count..];
            }
        }
    }

    /// Between which places a node can move without touching its neighbours.
    fn room(&self, node: usize) -> (f32, f32) {
        let Node { row, place, middle, .. } = self.nodes[node];
        let row = &self.rows[row];
        let left = place.checked_sub(1).map(|left| self.nodes[row[left]].middle.x + self.apart(row[left], node));
        let right = row.get(place + 1).map(|right| self.nodes[*right].middle.x - self.apart(node, *right));
        (left.map_or(f32::MIN, |left| left.min(middle.x)), right.map_or(f32::MAX, |right| right.max(middle.x)))
    }

    /// Lets everything begin at zero, and a title at the left.
    fn trim(&mut self) {
        let left = self.nodes.iter().map(|node| node.middle.x - node.size.width / 2.0).fold(f32::MAX, f32::min);
        for node in &mut self.nodes {
            let is_title = matches!(node.kind, Kind::Title(_));
            node.middle.x = if is_title { node.size.width / 2.0 } else { node.middle.x - left };
        }
    }

    /// Puts the rows below each other, with this padding where no arrow crosses the frame, and returns the size of
    /// it all.
    pub fn stack(&mut self, padding: f32, least_height: f32) -> Size {
        let has =
            |row: usize, test: &dyn Fn(Kind) -> bool| self.rows[row].iter().any(|node| test(self.nodes[*node].kind));
        let is_label = |kind: Kind| matches!(kind, Kind::Label(_));
        let is_edge = |kind: Kind| kind.edge().is_some();
        // An arrow begins at the frame itself. A title keeps some distance.
        let beside_edge = |row: Option<usize>| match row {
            Some(row) if has(row, &|kind| matches!(kind, Kind::Title(_))) => 0.45 * self.line,
            Some(row) if has(row, &is_edge) => 0.0,
            _ => padding,
        };
        let count = self.rows.len();
        let mut y = beside_edge((count > 0).then_some(0));
        let mut bands = vec![];
        for (row, nodes) in self.rows.iter().enumerate() {
            let height = nodes.iter().map(|node| self.nodes[*node].size.height.max(self.nodes[*node].room.height));
            let end = y + height.fold(0.0, f32::max);
            bands.push((y, end));
            y = end;
            if row + 1 < count {
                let links = nodes.iter().flat_map(|node| &self.links_at[0][*node]).map(|link| &self.links[*link]);
                let across = links.map(|link| (self.x(link, 0) - self.x(link, 1)).abs());
                let widest = across.fold(-1.0, f32::max);
                let space = match (row, row + 1) {
                    _ if widest < 0.0 && (has(row, &is_edge) || has(row + 1, &is_edge)) => 0.6,
                    _ if has(row, &is_edge) || has(row + 1, &is_edge) => 1.2,
                    _ if has(row, &is_label) || has(row + 1, &is_label) => 1.1,
                    _ => 2.2,
                };
                // Arrows that go far to the side need more height, or they would be nearly level.
                y += (space * self.line).max((0.14 * widest).min(4.0 * self.line));
            }
        }
        let height = y + beside_edge(count.checked_sub(1));
        let more = (least_height - height).max(0.0);
        self.bands = bands.into_iter().map(|(top, bottom)| (top + more / 2.0, bottom + more / 2.0)).collect();
        for node in &mut self.nodes {
            let (top, bottom) = self.bands[node.row];
            node.middle.y = match node.kind {
                Kind::Gate(Edge::Top) => 0.0,
                Kind::Gate(Edge::Bottom) => height + more,
                // Branches of words without a border all begin in one line.
                _ if self.is_flat && node.shape == Shape::Plain => top + node.size.height.max(node.room.height) / 2.0,
                _ => (top + bottom) / 2.0,
            };
        }
        let right = self.nodes.iter().map(|node| node.middle.x + node.size.width / 2.0 + node.room.width);
        Size { width: right.fold(0.0, f32::max), height: height + more }
    }

    /// The way of a strand from top to bottom: a point, then three for every curve. It moves to the side only
    /// between the rows, so it never touches what it passes.
    pub fn path(&self, strand: &Strand) -> Vec<Point> {
        let links = &self.links[strand.links.clone()];
        let end = |link: &Link, side: usize| {
            let node = &self.nodes[strand.ends[side]];
            let aside = link.asides[side];
            let is_thing = node.kind == Kind::Thing;
            let reach = if is_thing { node.shape.reach(node.size, self.is_flat, aside, side == 0) } else { 0.0 };
            Point { x: node.middle.x + aside, y: node.middle.y + if side == 0 { reach } else { -reach } }
        };
        let mut path = vec![end(&links[0], 0)];
        for link in links {
            let [upper, lower] = link.ends.map(|node| self.bands[self.nodes[node].row]);
            go(&mut path, Point { x: self.x(link, 0), y: upper.1 });
            go(&mut path, Point { x: self.x(link, 1), y: lower.0 });
        }
        go(&mut path, end(&links[links.len() - 1], 1));
        path
    }

    /// The way of an arrow from a thing to itself, and the middle and the size of its label.
    pub fn round(&self, item: &Loop) -> (Vec<Point>, Option<(Point, Size)>) {
        let node = &self.nodes[item.node];
        let turned = Size { width: node.size.height, height: node.size.width };
        let [at_label, start, end] = item.asides;
        let [start, end] = [start, end].map(|aside| {
            let reach = node.shape.reach(turned, !self.is_flat, aside, true);
            Point { x: node.middle.x + reach, y: node.middle.y + aside }
        });
        // The curve goes this far to the right. Its label stands there.
        let most = Point { x: node.middle.x + node.size.width / 2.0 + 1.1 * self.line, y: node.middle.y + at_label };
        let pull = |of: fn(Point) -> f32| (8.0 * of(most) - of(start) - of(end)) / 6.0;
        let (x, y) = (pull(|point| point.x), pull(|point| point.y));
        let half = end.y - start.y;
        let label = item.label.map(|size| (Point { x: most.x + 0.2 * self.line + size.width / 2.0, ..most }, size));
        (vec![start, Point { x, y: y - half }, Point { x, y: y + half }, end], label)
    }
}

/// Goes on to a point, straight down at both ends.
fn go(path: &mut Vec<Point>, to: Point) {
    let mut from = path[path.len() - 1];
    if to.y - from.y < STILL {
        return;
    }
    let is_straight = |one: Point, two: Point| (one.x - two.x).abs() < STILL;
    if path.len() > 3 && is_straight(path[path.len() - 4], from) && is_straight(from, to) {
        path.truncate(path.len() - 3);
        from = path[path.len() - 1];
    }
    let half = (from.y + to.y) / 2.0;
    path.extend([Point { y: half, ..from }, Point { y: half, ..to }, to]);
}
