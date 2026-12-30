//! What the reader says of a film (`desktop/contract/reader/film.ts` and `picture.ts`).

use std::sync::Arc;

use gpui::{Hsla, SharedString};
use keating_activities::drawing::Step;
use keating_screen_codebases::data::Spot;
use serde::{Deserialize, Deserializer};

use super::path;

/// Every film there is about a codebase.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shelf {
    pub whole: Option<Arc<Card>>,
    pub rows: Vec<Row>,
    pub ideas: Vec<Idea>,
    pub is_partial: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Row {
    pub title: SharedString,
    pub note: SharedString,
    pub films: Vec<Arc<Card>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Card {
    pub id: String,
    pub title: String,
    pub about: String,
    pub through: Vec<String>,
    pub seconds: Option<f32>,
    pub watched: bool,
    pub sheets: Vec<Sheet>,
}

/// A page of code, too small to read.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Sheet {
    pub name: SharedString,
    pub marks: Vec<Mark>,
}

#[derive(Debug, Deserialize)]
pub struct Mark {
    pub colour: Colour,
    #[serde(rename = "d", deserialize_with = "path::read")]
    pub shape: Shape,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Idea {
    pub md: String,
    pub text: SharedString,
}

/// One film, and what can be done after it.
#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Film {
    pub id: String,
    pub title: String,
    /// The same without marks.
    pub name: SharedString,
    /// It could not be kept.
    pub is_loose: bool,
    pub can_delete: bool,
    pub older: String,
    pub check: Option<Check>,
    /// The questions that its code settles.
    pub about: Vec<String>,
    /// Where the lines of each chapter are now.
    pub beside: Vec<Option<String>>,
    pub talk: String,
    pub says: String,
    pub film: Option<Reel>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Check {
    pub question: String,
    pub answer: String,
}

/// What a player plays.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Reel {
    pub title: SharedString,
    pub chapters: Vec<Chapter>,
    pub picture: Picture,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Chapter {
    pub id: String,
    pub title: String,
    pub says: String,
    /// In seconds.
    pub start: f32,
    /// When it has faded in, and its first word is about to be said.
    pub settled: f32,
    pub r#where: SharedString,
    pub place: Option<Spot>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Picture {
    pub width: f32,
    pub height: f32,
    pub seconds: f32,
    pub paper: Colour,
    pub grid: Colour,
    pub scenes: Vec<Drawn>,
    pub captions: Vec<Caption>,
    pub caption: CaptionLook,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Caption {
    pub start: f32,
    pub end: f32,
    pub lines: Vec<SharedString>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct CaptionLook {
    pub back: Colour,
    pub ink: Colour,
    pub shade: Colour,
}

/// Something that is drawn, with its place and how it moves.
#[derive(Debug, Deserialize)]
pub struct Drawn {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub w: f32,
    #[serde(default)]
    pub h: f32,
    #[serde(default = "one")]
    pub opacity: f32,
    #[serde(default)]
    pub moves: Moves,
    #[serde(flatten)]
    pub what: What,
}

const fn one() -> f32 {
    1.0
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum What {
    Group {
        #[serde(default = "one")]
        scale: f32,
        #[serde(default)]
        clip: bool,
        /// Its parts lie below each other.
        #[serde(default)]
        stack: bool,
        /// The colour behind it.
        #[serde(default)]
        on: Option<Colour>,
        kids: Vec<Drawn>,
    },
    Box {
        #[serde(default)]
        fill: Option<Colour>,
        #[serde(default)]
        edge: Option<(Colour, f32)>,
    },
    Words {
        size: f32,
        face: Face,
        runs: Vec<Run>,
        #[serde(default)]
        align: f32,
        #[serde(default)]
        spacing: f32,
        #[serde(default)]
        struck: bool,
    },
    Path {
        #[serde(rename = "d", deserialize_with = "path::read")]
        shape: Shape,
        #[serde(default)]
        fill: Option<Colour>,
        #[serde(default)]
        line: Option<(Colour, f32)>,
        #[serde(default)]
        heads: (bool, bool),
    },
    Fade {
        from: Colour,
        to: Colour,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Face {
    Code,
    Label,
    Display,
    Margin,
}

#[derive(Debug, Deserialize)]
#[serde(from = "Written")]
pub struct Run {
    pub words: String,
    pub colour: Colour,
    pub weight: f32,
}

/// The weight is left out for ordinary letters.
#[derive(Deserialize)]
#[serde(untagged)]
enum Written {
    Heavy(String, Colour, f32),
    Plain(String, Colour),
}

impl From<Written> for Run {
    fn from(written: Written) -> Self {
        match written {
            Written::Heavy(words, colour, weight) => Self { words, colour, weight },
            Written::Plain(words, colour) => Self { words, colour, weight: 400.0 },
        }
    }
}

/// Lines and curves, or only blocks, which are quicker to draw.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    /// The corner, the width and the height of each.
    Blocks(Vec<[f32; 4]>),
    Lines(Vec<Step>),
}

/// What changes about a thing, in the order in which it happens.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Moves {
    pub opacity: Vec<Move>,
    pub x: Vec<Move>,
    pub y: Vec<Move>,
    pub scale: Vec<Move>,
    pub h: Vec<Move>,
    /// The share of its width that is there.
    pub wide: Vec<Move>,
    /// The share of a line that is not drawn yet.
    pub undrawn: Vec<Move>,
}

/// When it begins, how long it takes, both ends, and how its speed goes.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Move(pub f32, pub f32, pub f32, pub f32, pub Ease);

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Ease {
    Named(Pace),
    /// A camera, which makes things so many times larger.
    Zoom(f32, Pace),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Pace {
    #[serde(rename = "none")]
    Steady,
    #[serde(rename = "power1.in")]
    Begins,
    #[serde(rename = "power1.out")]
    Fades,
    #[serde(rename = "power1.inOut")]
    Flies,
    #[serde(rename = "power3.out")]
    Enters,
    #[serde(rename = "power3.inOut")]
    Glides,
    #[serde(rename = "sine.inOut")]
    Floats,
}

/// `#rrggbb`, or `#rrggbbaa`.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Colour(pub Hsla);

impl<'de> Deserialize<'de> for Colour {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let written = String::deserialize(from)?;
        gpui::Rgba::try_from(written.as_str()).map(|colour| Self(colour.into())).map_err(serde::de::Error::custom)
    }
}
