//! Concept maps: things and the arrows between them, as the tutor writes them in
//! the language of Mermaid. The web app leaves them to the Mermaid library, which
//! needs a web page. Here `read` takes the three kinds that consist of things and
//! arrows (flowcharts, state charts and mind maps), and `layout` finds a place
//! for everything, so that a screen only has to draw.

mod layout;
mod level;
mod read;

use std::fmt;

use serde::Serialize;

pub use self::layout::{Area, Layout, Point, Route, Size, Words};
use super::{diagram::Graph, plan::StudyPlan};
use crate::text;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Chart {
    pub direction: Direction,
    pub items: Vec<Item>,
    pub arrows: Vec<Arrow>,
    pub groups: Vec<Group>,
}

/// Where most arrows point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub enum Direction {
    #[default]
    Down,
    Up,
    Right,
    Left,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// Its name, with line breaks where the tutor wants them. Dots and bars have none.
    pub label: String,
    pub shape: Shape,
    /// The group that it stands in: a place in `groups`.
    pub group: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub enum Shape {
    #[default]
    Box,
    /// A box with round corners.
    Round,
    /// A box whose short sides are half circles.
    Pill,
    Circle,
    Diamond,
    Hexagon,
    /// A drum, the usual sign for stored data.
    Cylinder,
    Slanted,
    /// A remark beside a state.
    Note,
    /// Words without a border.
    Plain,
    /// The filled dot where a state chart begins.
    Start,
    /// The dot in a ring where a state chart ends.
    End,
    /// The bar where ways part or meet.
    Bar,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arrow {
    pub from: End,
    pub to: End,
    pub label: Option<String>,
    pub line: Line,
    /// What is drawn where it begins.
    pub tail: Tip,
    /// What is drawn where it ends.
    pub head: Tip,
    /// How many rows it goes down at least.
    pub length: usize,
}

/// What an arrow begins or ends at: a place in `items` or in `groups`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum End {
    Item(usize),
    Group(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub enum Line {
    #[default]
    Plain,
    Dotted,
    Thick,
    /// Not drawn. It only keeps two things beside each other.
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
pub enum Tip {
    #[default]
    None,
    Arrow,
    Circle,
    Cross,
}

/// A frame around some of the items.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Group {
    pub title: String,
    /// The group that it stands in.
    pub parent: Option<usize>,
    /// A direction of its own. It counts while no arrow crosses the frame.
    pub direction: Option<Direction>,
}

/// Why a map cannot be drawn. Each reads as a sentence for the learner; the screen shows the source below it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotDrawn {
    /// A pie chart, a timeline and everything else that is not things and arrows.
    Kind,
    /// This line of the source is broken.
    Line(usize),
    Empty,
    TooLarge,
}

impl fmt::Display for NotDrawn {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Kind => write!(to, "Keating cannot draw this kind of diagram here yet. This is its source."),
            Self::Line(line) => write!(
                to,
                "Keating cannot read line {line} of this map. This is its source. Ask for the map again to get a new one."
            ),
            Self::Empty => write!(to, "This map has nothing in it. Ask for it again to get a new one."),
            Self::TooLarge => {
                write!(to, "This map is too large to draw. This is its source. Ask for a smaller part of it.")
            }
        }
    }
}

impl std::error::Error for NotDrawn {}

impl Item {
    pub fn new(label: impl Into<String>, shape: Shape) -> Self {
        Self { label: label.into(), shape, group: None }
    }
}

impl Arrow {
    /// The usual arrow.
    pub fn new(from: End, to: End, label: Option<String>) -> Self {
        Self { from, to, label, line: Line::Plain, tail: Tip::None, head: Tip::Arrow, length: 1 }
    }
}

impl Chart {
    /// What an end of an arrow is called, on one line.
    pub fn name(&self, end: End) -> String {
        match end {
            End::Item(place) => match self.items[place].shape {
                Shape::Start => "Start".into(),
                Shape::End => "End".into(),
                _ => text::collapse(&self.items[place].label),
            },
            End::Group(place) => text::collapse(&self.groups[place].title),
        }
    }

    /// The groups from the outside to the inside: the order in which their frames have to be drawn.
    pub fn frames(&self) -> Vec<usize> {
        let depth = |place: &usize| std::iter::successors(Some(*place), |place| self.groups[*place].parent).count();
        let mut places: Vec<_> = (0..self.groups.len()).collect();
        places.sort_by_key(depth);
        places
    }

    /// The map as sentences, for a learner who does not see it: one for each
    /// arrow, and the names that no arrow touches.
    pub fn sentences(&self) -> Vec<String> {
        let drawn = self.arrows.iter().filter(|arrow| arrow.line != Line::Hidden);
        let arrows = drawn.clone().map(|arrow| {
            let (from, to) = (self.name(arrow.from), self.name(arrow.to));
            let ends = match (arrow.tail, arrow.head) {
                (Tip::None, Tip::None) => format!("{from} and {to}"),
                (Tip::None, _) => format!("{from} to {to}"),
                _ => format!("{from} to {to} and back"),
            };
            arrow.label.as_ref().map_or_else(|| ends.clone(), |label| format!("{ends}: {}", text::collapse(label)))
        });
        let touched: Vec<_> = drawn.flat_map(|arrow| [arrow.from, arrow.to]).collect();
        let ends = (0..self.items.len()).map(End::Item).chain((0..self.groups.len()).map(End::Group));
        let alone = ends.filter(|end| !touched.contains(end)).map(|end| self.name(end));
        arrows.chain(alone).filter(|sentence| !sentence.is_empty()).collect()
    }
}

/// What a learner draws for a task. The web app draws it from `Graph::mermaid`.
impl From<&Graph> for Chart {
    fn from(graph: &Graph) -> Self {
        let place = |id: &str| graph.components.iter().position(|component| component.id == id).unwrap_or_default();
        let arrow = |link: &super::diagram::Connection| {
            let label = link.label.clone().filter(|label| !label.is_empty());
            Arrow::new(End::Item(place(&link.from)), End::Item(place(&link.to)), label)
        };
        Self {
            direction: Direction::Right,
            items: graph.components.iter().map(|component| Item::new(&component.label, Shape::Box)).collect(),
            arrows: graph.connections.iter().map(arrow).collect(),
            groups: vec![],
        }
    }
}

impl StudyPlan {
    /// What has to be done before what. Nothing for a plan in which nothing depends on anything.
    pub fn dependencies(&self) -> Option<Chart> {
        let items: Vec<_> = self.all_items().collect();
        let links: Vec<_> = items.iter().flat_map(|item| item.depends_on.iter().map(|need| (need, &item.id))).collect();
        let linked: Vec<_> =
            items.iter().filter(|item| links.iter().any(|(from, to)| **from == item.id || **to == item.id)).collect();
        let place = |id: &str| End::Item(linked.iter().position(|item| item.id == id).unwrap_or_default());
        (!links.is_empty()).then(|| Chart {
            direction: Direction::Right,
            items: linked.iter().map(|item| Item::new(&item.title, Shape::Box)).collect(),
            arrows: links.iter().map(|(from, to)| Arrow::new(place(from), place(to), None)).collect(),
            groups: vec![],
        })
    }
}
