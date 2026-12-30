//! What the reader says, as far as the screens draw it. `desktop/contract/README.md` describes the rest.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

/// Something that may not work out. The reader has the words for the learner.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome<T> {
    Done(T),
    Failed(Trouble),
    /// The learner did not want to wait any longer.
    Stopped,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Trouble {
    pub title: String,
    pub message: String,
    /// Whether it could go better the next time.
    pub retry: bool,
    /// Parts of a repository that is too large as a whole.
    pub folders: Vec<Destination>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Destination {
    pub name: String,
    pub link: String,
}

/// How far something is that takes a while.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Stage {
    pub name: Option<String>,
    pub steps: Vec<Step>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Step {
    pub doing: String,
    pub state: StepState,
    pub note: Option<String>,
    pub done: Option<f32>,
    pub total: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Done,
    Now,
    Later,
}

/// Where the code lies: a forge, or this computer.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Forge {
    pub name: String,
    pub glyph: String,
    pub url: Option<String>,
}

/// The first page.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Shelf {
    pub begun: Vec<Begun>,
    /// Nothing when the list cannot be read.
    pub ready: Option<Vec<Ready>>,
}

/// A codebase that the learner has opened before.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Begun {
    pub key: String,
    pub link: String,
    pub name: String,
    pub short: String,
    pub within: String,
    pub forge: Forge,
    pub read: f32,
    pub stops: f32,
    pub says: String,
    pub opened: String,
}

/// A repository that comes with the app.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Ready {
    pub link: String,
    pub owner: String,
    pub name: String,
    pub forge: Forge,
    pub licence: String,
    pub reason: String,
    pub teaches: Vec<String>,
    pub language: String,
    pub shares: Vec<Share>,
    pub size: String,
    pub says: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Share {
    pub name: String,
    pub share: f32,
}

/// What every view shows about the codebase it is in.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct About {
    pub key: String,
    /// Opens it again.
    pub link: String,
    pub name: String,
    pub title: String,
    pub commit: String,
    pub sha: String,
    /// A folder with changes that no commit has.
    pub is_changed: bool,
    pub place: String,
    pub folder: Option<String>,
    pub branch: Option<String>,
    pub forge: Forge,
    pub description: String,
    pub languages: Vec<String>,
    pub files: u64,
    pub lines: u64,
    pub stops: u64,
    pub questions: u64,
    pub updates: u64,
    /// The name of the learner's record, and one with nothing in it.
    pub progress_key: String,
    pub empty_progress: Value,
    /// Where the link led to.
    pub at: Option<Spot>,
    /// The file to begin with.
    pub first: Option<String>,
    pub has_story: bool,
    pub can_update: bool,
    /// The name of its conversations.
    pub chat: String,
}

/// A file, or some lines of it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Spot {
    pub path: String,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub is_missing: bool,
}

/// What came of asking whether a codebase has moved on.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Updated {
    pub about: About,
    pub has_moved: bool,
    /// The learner's record, carried over.
    pub progress: Option<Value>,
}

/* What a page holds. `desktop/contract/reader/blocks.ts` has the words for it. */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Lede,
    Soft,
    Faint,
    When,
    Alert,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Action {
    pub label: String,
    pub go: String,
    pub glyph: Option<String>,
    pub kind: Option<ActionKind>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActionKind {
    Primary,
    Ghost,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Line {
    pub md: String,
    pub note: Option<String>,
    pub go: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Fact {
    pub name: String,
    pub md: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Declared {
    pub mark: String,
    pub kind: String,
    pub name: String,
    pub line: u32,
    pub depth: f32,
    pub go: String,
    pub tip: Option<String>,
    #[serde(default)]
    pub here: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Block {
    Text {
        md: String,
        tone: Option<Tone>,
        glyph: Option<String>,
    },
    Title {
        md: String,
        count: Option<String>,
        level: Option<u8>,
    },
    Quote {
        md: String,
        by: Option<String>,
        title: Option<String>,
        go: Option<String>,
        date: Option<String>,
    },
    Links {
        rows: Vec<Line>,
    },
    Fold {
        title: String,
        blocks: Vec<Block>,
        #[serde(default)]
        open: bool,
    },
    Actions {
        actions: Vec<Action>,
    },
    Facts {
        rows: Vec<Fact>,
    },
    List {
        items: Vec<Vec<Block>>,
    },
    Outline {
        rows: Vec<Declared>,
    },
    Spark {
        name: String,
        go: String,
        counts: Vec<f32>,
        md: String,
    },
    Table {
        head: Vec<String>,
        rows: Vec<Vec<String>>,
    },
}

/* The overview, with its story. */

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Overview {
    pub eyebrow: String,
    pub title: String,
    pub says: String,
    pub actions: Vec<Action>,
    pub status: String,
    pub purpose: Vec<Block>,
    pub unread: Vec<Block>,
    pub sections: Vec<Section>,
    pub time: Option<Time>,
    pub eras: Vec<Era>,
    pub moments: Vec<Moment>,
    pub coverage: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Section {
    pub id: String,
    pub name: String,
    pub glyph: String,
    pub note: Option<String>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Era {
    pub id: String,
    pub title: String,
    pub when: String,
    pub says: String,
    /// The turning points in it, by their ids.
    pub moments: Vec<String>,
    pub beside: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub glyph: String,
    pub day: String,
    pub is_wrong: bool,
    /// Why, in a line.
    pub short: String,
    pub body: Vec<Block>,
}

/// How much was changed when, for a drawing over time. Places are counted in steps from the left.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Time {
    pub steps: f32,
    pub step: String,
    /// Before this step nobody read which files changed.
    pub known: f32,
    pub is_brief: bool,
    pub most: f32,
    pub streams: Vec<Stream>,
    pub lately: Option<Lately>,
    pub eras: Vec<Stretch>,
    pub pins: Vec<Pin>,
    pub ticks: Vec<Ticks>,
    pub names: Vec<Named>,
    pub followed: HashMap<String, Vec<Block>>,
    pub numbers: Block,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Stream {
    /// The part of the code. Nothing for all of it.
    #[serde(rename = "box")]
    pub part: Option<String>,
    pub name: String,
    pub counts: Vec<f32>,
    pub from: f32,
    pub total: f32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Lately {
    pub title: String,
    pub streams: Vec<Stream>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Stretch {
    pub id: String,
    pub title: String,
    pub when: String,
    pub from: f32,
    pub to: f32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub id: String,
    pub place: f32,
    pub is_wrong: bool,
    pub boxes: Vec<String>,
}

/// The labels under the drawing when so many of them fit.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Ticks {
    pub room: usize,
    pub marks: Vec<Tick>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Tick {
    pub place: f32,
    pub label: String,
    #[serde(default)]
    pub year: bool,
}

/// One step, in words.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Named {
    pub name: String,
    pub commits: String,
    pub era: i32,
}
