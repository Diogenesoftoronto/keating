//! One level of the map, as the reader draws it. The numbers are pixels of the window, already for the learner's text
//! size.

use std::collections::HashMap;

use serde::Deserialize;

/// A place in the repository: what it is called and how one gets there.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Step {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Level {
    pub id: String,
    /// `repository`, `folder`, `group` or `file`.
    pub kind: String,
    pub name: String,
    pub path: String,
    pub purpose: String,
    pub parent: Option<String>,
    pub trail: Vec<Step>,
    /// The course was not made yet, so it lacks the way through it.
    pub is_partial: bool,
    pub width: f32,
    pub height: f32,
    pub caption: String,
    pub captions: Captions,
    pub modes: Vec<Mode>,
    pub boxes: Vec<Part>,
    pub lines: Vec<Arrow>,
    /// What lights up with what, by `box:<id>` and the like.
    pub lit: HashMap<String, Lit>,
    pub doors_say: String,
    pub doors: Vec<Door>,
    pub used_by: Vec<Neighbour>,
    pub uses: Vec<Neighbour>,
    pub libraries: Vec<Library>,
    pub beside: Vec<Beside>,
    pub stations: Vec<Station>,
    pub tracks: Vec<Track>,
    /// The box to begin with, for somebody who has read nothing yet.
    pub start: Option<String>,
    pub blank: Option<Blank>,
    pub meanings: Vec<Meaning>,
    pub has_circles: bool,
    /// The camera move from the level before.
    pub way: Option<Way>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Captions {
    pub route: String,
    pub blank: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Links,
    Heat,
    Route,
    Blank,
}

/// What the learner has shown about a part.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Untouched,
    Started,
    Checked,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub path: String,
    pub purpose: String,
    pub size: String,
    pub state: State,
    pub due: u32,
    /// Why somebody can enter the program here. Empty where nobody does.
    pub ways: String,
    #[serde(flatten)]
    pub place: Rect,
    /// How wide its words are.
    pub room: f32,
    /// Where its picture stands, from its corner.
    pub inner: Rect,
    pub words: Shape,
    pub blank_lines: usize,
    /// Its name for a screen reader, before and behind what stands for its state.
    pub label: [String; 2],
    pub blank_label: String,
    pub picture: Picture,
}

/// How the words of a box are set.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Shape {
    pub wraps: bool,
    pub size: SizeStands,
    /// So many lines of what it is for.
    pub lines: usize,
}

/// Where in a box its size stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SizeStands {
    Name,
    Bottom,
    Text,
}

/// What a box holds, drawn small.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Picture {
    /// What a file defines.
    pub outline: Vec<Symbol>,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub lines: Vec<String>,
    pub boxes: Vec<Small>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbol {
    #[serde(flatten)]
    pub place: Rect,
    pub name: String,
    pub is_offered: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Small {
    pub id: String,
    #[serde(flatten)]
    pub place: Rect,
    pub state: State,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrow {
    pub d: String,
    /// The one above uses the one below.
    pub down: bool,
    pub up: bool,
    pub above: String,
    pub below: String,
    /// The way over other boxes says it already, so it is only drawn when somebody points at one of the two.
    pub implied: bool,
    pub is_circle: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Lit {
    pub boxes: Vec<String>,
    pub uses: Vec<usize>,
    pub used_by: Vec<usize>,
    pub elsewhere: Vec<String>,
    pub libraries: Vec<String>,
    /// What each box gives or takes, in place of what it is for.
    pub ties: HashMap<String, Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Door {
    #[serde(rename = "box")]
    pub part: String,
    pub name: String,
    pub file: String,
    pub tip: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Neighbour {
    pub id: String,
    pub name: String,
    pub count: u32,
    pub tip: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Library {
    pub name: String,
    pub tip: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Beside {
    pub id: String,
    pub name: String,
    pub tip: String,
    pub size: String,
    /// How many files it holds. Nothing to say about a single one.
    pub count: u32,
    pub state: State,
    pub stops: Vec<StopHere>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct StopHere {
    pub number: u32,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    pub number: u32,
    pub x: f32,
    pub y: f32,
    pub id: String,
    pub title: String,
    pub is_read: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Track {
    pub d: String,
    /// It goes over a place that is not on this level.
    pub away: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Blank {
    pub names: Vec<String>,
    pub clues: HashMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Meaning {
    pub state: State,
    pub name: String,
    pub means: String,
}

/// Where one level is drawn in the other.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Way {
    pub is_inward: bool,
    pub picture: Option<Spot>,
    /// The picture is not the inner level drawn small, as for a file: the outer one moves by itself.
    pub is_alone: bool,
    /// The box of the outer level that holds the inner one.
    pub through: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Spot {
    pub x: f32,
    pub y: f32,
    pub scale: f32,
}

/// The same level through time. Every list has one entry for each step.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Heat {
    pub steps: usize,
    /// So many steps one look goes over.
    pub span: usize,
    pub most_says: String,
    pub playing: String,
    pub knows_beginnings: bool,
    pub when: Vec<String>,
    pub captions: Vec<String>,
    pub chapters: Vec<String>,
    pub edits: HashMap<String, Vec<u32>>,
    /// How dark a part is, in hundredths.
    pub shades: HashMap<String, Vec<u8>>,
    /// The first step at which a part was there.
    pub since: HashMap<String, usize>,
    pub words: HashMap<String, Shape>,
    pub record: Record,
    pub ticks: Vec<Tick>,
}

impl Heat {
    pub fn is_there(&self, part: &str, step: usize) -> bool {
        self.since.get(part).is_none_or(|since| *since <= step)
    }

    pub fn edits(&self, part: &str, step: usize) -> u32 {
        self.edits.get(part).and_then(|edits| edits.get(step)).copied().unwrap_or(0)
    }

    /// How dark a part is, from 0 to 1.
    pub fn shade(&self, part: &str, step: usize) -> f32 {
        f32::from(self.shades.get(part).and_then(|shades| shades.get(step)).copied().unwrap_or(0)) / 100.0
    }

    /// How much it was changed, in words.
    pub fn says(&self, part: &str, step: usize) -> String {
        match self.edits(part, step) {
            _ if !self.is_there(part, step) => "not there yet".to_owned(),
            1 => "1 edit".to_owned(),
            edits => format!("{} edits", keating_screen_codebases::number(edits as f32)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Record {
    pub counts: Vec<f32>,
    pub most: f32,
    pub from: usize,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Tick {
    pub place: f32,
    pub label: String,
    #[serde(default)]
    pub year: bool,
}

/// What stands beside the map.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Note {
    pub eyebrow: String,
    pub title: String,
    /// The same as a sentence for the tutor.
    pub says: String,
    pub blocks: Vec<keating_screen_codebases::data::Block>,
}
