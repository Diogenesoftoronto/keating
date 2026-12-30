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
    pub records: Vec<Record>,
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

/// What the learner did with a repository whose code is not here.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Record {
    pub key: String,
    pub name: String,
    /// Empty when nothing is certain to open it.
    pub link: String,
    pub says: String,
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
    /// A sentence below it.
    pub says: Option<String>,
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
    /// How much of something is done.
    Meter {
        label: String,
        value: f32,
        max: f32,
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

/* The files. */

/// The folders and files that show in the tree.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Tree {
    pub open: Vec<String>,
    pub rows: Vec<TreeRow>,
    pub left: Left,
    /// With a filter these files have it in their names, and there are no rows.
    pub matches: Option<Vec<Match>>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeRow {
    pub kind: RowKind,
    pub path: String,
    pub name: String,
    pub depth: usize,
    #[serde(default)]
    pub open: Option<bool>,
    pub position: usize,
    pub siblings: usize,
    /// A step of the course is in it.
    #[serde(default)]
    pub is_taught: bool,
    pub tip: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RowKind {
    Folder,
    File,
}

/// What was not read, and why.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Left {
    pub count: u64,
    pub rows: Vec<LeftOut>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LeftOut {
    pub name: String,
    pub count: u64,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Match {
    pub name: String,
    pub path: String,
    pub within: String,
}

/// The text of a file with what is known about it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FileText {
    pub path: String,
    pub name: String,
    pub within: String,
    /// There is no such file at this commit, or none that is read.
    pub is_missing: bool,
    pub commit: String,
    /// So many lines it has, also when they could not be read.
    pub count: usize,
    /// Why the text is not here.
    pub problem: Option<String>,
    pub lines: Vec<String>,
    /// For each line the kinds of its words: `keyword`, `string`. Nothing for a line without any.
    pub colours: Vec<Option<Vec<(String, String)>>>,
    /// The names that lead somewhere.
    pub names: std::collections::HashSet<String>,
    pub forge: Option<Forge>,
    pub stops: Vec<StopAt>,
}

/// A step of the course that begins on a line.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct StopAt {
    pub id: String,
    pub title: String,
    pub line: u32,
}

/// What a name in the code refers to.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct NameInfo {
    pub name: String,
    pub kind: String,
    pub signature: String,
    pub doc: String,
    pub note: String,
    pub go: Option<Way>,
    pub uses: Uses,
    /// The address that takes its lines into a question.
    pub ask: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Way {
    pub label: String,
    pub address: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Uses {
    pub count: usize,
    pub rows: Vec<Use>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Use {
    pub path: String,
    pub line: u32,
    pub go: String,
}

/// What stands beside a file.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Note {
    pub eyebrow: String,
    pub title: String,
    pub blocks: Vec<Block>,
    pub failure: Option<Trouble>,
}

/// What a few words lead to.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Found {
    /// So many files there are, and so many of them can be searched.
    pub files: u32,
    pub held: u32,
    pub groups: Vec<Group>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Group {
    pub title: String,
    pub rows: Vec<Place>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub glyph: String,
    pub name: String,
    pub detail: String,
    pub go: String,
    #[serde(default)]
    pub is_code: bool,
}
