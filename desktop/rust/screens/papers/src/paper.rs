//! A paper as the reader hands it out: `desktop/contract/reader/paper.ts`.

use std::{ops::Range, path::PathBuf};

use gpui::SharedString;
use keating_contracts::paper::{Card, PaperQuestion, Place, Summary};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Licence {
    pub name: SharedString,
    pub url: SharedString,
    /// What the learner may do with it, in a sentence.
    #[serde(default)]
    pub means: SharedString,
    /// The day on which somebody read it at the source.
    #[serde(default)]
    pub checked: Option<SharedString>,
}

/// One paper of the open index.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub slug: SharedString,
    pub key: String,
    pub also: Vec<String>,
    pub title: SharedString,
    #[serde(default)]
    pub byline: SharedString,
    pub year: i32,
    pub venue: SharedString,
    pub field: SharedString,
    pub summary: SharedString,
    pub licence: Licence,
    pub pages: usize,
    #[serde(default)]
    pub minutes: usize,
    pub level: u8,
    /// What helps to know first.
    pub before: Vec<SharedString>,
    pub after: Vec<SharedString>,
    pub questions: usize,
    /// Who wrote all this, and who compared it with the paper.
    #[serde(flatten)]
    pub card: Card,
    /// The address under which it opens here.
    #[serde(default)]
    pub path: SharedString,
    #[serde(default)]
    pub code_at: Option<Code>,
}

impl Entry {
    /// Who it is for.
    pub fn level(&self) -> &'static str {
        match self.level {
            1 => "A good first paper",
            2 => "Some background helps",
            _ => "Written for people of the field",
        }
    }

    pub fn keys(&self) -> Vec<String> {
        [&self.key].into_iter().chain(&self.also).cloned().collect()
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Code {
    pub url: SharedString,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Group {
    pub question: SharedString,
    pub about: SharedString,
    /// The names of its papers, the best one to begin with first.
    pub papers: Vec<SharedString>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Index {
    pub about: SharedString,
    pub licence: Licence,
    pub groups: Vec<Group>,
    pub papers: Vec<Entry>,
}

/// A paper that the learner opened before.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shelved {
    pub key: String,
    /// All names under which it was opened.
    pub keys: Vec<String>,
    pub paper: SharedString,
    pub title: SharedString,
    #[serde(default)]
    pub authors: SharedString,
    /// Its file is on this computer.
    pub kept: bool,
    pub summary: Summary,
}

/// What a link or a number is.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Recognised {
    pub ok: bool,
    pub paper: String,
    pub source: String,
    /// What opening it will do.
    pub plan: SharedString,
    /// Why it is not a paper.
    pub message: SharedString,
}

// ── One paper ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paper {
    pub key: String,
    /// All names under which it can have been opened before.
    pub keys: Vec<String>,
    /// The address under which it opens here.
    pub path: SharedString,
    /// The PDF on this computer.
    pub file: PathBuf,
    pub title: SharedString,
    #[serde(default)]
    pub byline: SharedString,
    #[serde(default)]
    pub short_byline: SharedString,
    pub year: Option<i32>,
    pub venue: Option<SharedString>,
    pub licence: Option<Licence>,
    /// Its page at the source.
    pub page: Option<SharedString>,
    pub entry: Option<Entry>,
    pub outline: Option<Outline>,
    #[serde(default)]
    pub code: Vec<NamedCode>,
    /// The abstract until it says what was found, and the rest.
    pub opening: SharedString,
    pub rest: SharedString,
    pub minutes: usize,
    pub sections: Vec<Section>,
    #[serde(default)]
    pub figures: Vec<Figure>,
    #[serde(default)]
    pub questions: Vec<PaperQuestion>,
    /// The index has an outline of it, and questions about it.
    #[serde(default)]
    pub prepared: bool,
    /// Its pages are pictures without text.
    #[serde(default)]
    pub scanned: bool,
    /// The title is not on the first pages of the file.
    #[serde(default)]
    pub doubtful: bool,
    /// The section that answers the guess.
    pub guess_section: Option<usize>,
    pub pages: Vec<Page>,
}

impl Paper {
    /// The section in which a block stands.
    pub fn section_at(&self, page: usize, block: usize) -> usize {
        let is_before = |section: &Section| (section.page, section.block) <= (page, block);
        self.sections.iter().rposition(is_before).unwrap_or(0)
    }

    /// The section of a place that was kept. The text may have been laid out anew since, and its sections named otherwise.
    pub fn section_of(&self, place: &Place) -> Option<usize> {
        let named = self.sections.iter().position(|section| section.id == place.section);
        named.or_else(|| (!self.sections.is_empty()).then(|| self.section_at(place.page, place.block)))
    }

    pub fn block(&self, page: usize, block: usize) -> Option<&Block> {
        self.pages.get(page.checked_sub(1)?)?.blocks.get(block)
    }

    /// So many sections there are to read. The sources at the end are not among them.
    pub fn to_read(&self) -> usize {
        self.sections.iter().filter(|section| !section.back).count()
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct NamedCode {
    pub url: SharedString,
    pub name: SharedString,
}

/// What the index says about a paper, section by section.
#[derive(Debug, Clone, Deserialize)]
pub struct Outline {
    pub about: Option<Makers>,
    #[serde(default)]
    pub terms: Vec<Term>,
    #[serde(default)]
    pub figures: Vec<Drawn>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Makers {
    pub who: SharedString,
    pub why: SharedString,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Term {
    pub term: SharedString,
    pub meaning: SharedString,
    pub page: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Drawn {
    pub label: SharedString,
    pub page: usize,
    pub says: Option<SharedString>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Section {
    pub id: String,
    /// Its number and its title.
    pub name: SharedString,
    pub title: SharedString,
    pub page: usize,
    pub block: usize,
    /// It belongs to the end of a paper: sources, thanks.
    #[serde(default)]
    pub back: bool,
    pub words: usize,
    /// What it says, in a sentence.
    pub says: Option<SharedString>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Figure {
    pub label: SharedString,
    pub page: usize,
    pub block: usize,
    pub caption: SharedString,
}

/// A printed page, measured in points.
#[derive(Debug, Clone, Deserialize)]
pub struct Page {
    pub number: usize,
    pub width: f32,
    pub height: f32,
    /// It is printed on its side: so many degrees clockwise it was turned to be read.
    pub turned: Option<u16>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    Title,
    Byline,
    Heading,
    Paragraph,
    Item,
    Caption,
    Reference,
    /// Lines of a program, each on a line of its own.
    Listing,
    Note,
    Figure,
    Table,
    Equation,
}

impl BlockKind {
    /// It stands on the page as a picture, whatever words were found in it.
    pub fn is_drawn(self) -> bool {
        matches!(self, Self::Figure | Self::Table | Self::Equation)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    #[serde(default)]
    pub text: SharedString,
    /// Left, top, width and height on the page.
    #[serde(rename = "box")]
    pub place: [f32; 4],
    pub level: Option<u8>,
    pub label: Option<SharedString>,
    /// It goes on with the paragraph before it.
    #[serde(default)]
    pub continues: bool,
    /// Bytes of the text that are set higher or lower.
    #[serde(default)]
    pub raised: Vec<[usize; 2]>,
    #[serde(default)]
    pub lowered: Vec<[usize; 2]>,
    #[serde(default)]
    pub mentions: Vec<Mention>,
    /// Lines with a formula that the text gets wrong, each as a place on the page. They are shown as they are printed.
    #[serde(default)]
    pub formulas: Vec<[f32; 4]>,
}

/// Words that point to a source or a figure, such as "[12]" or "Table 2".
#[derive(Debug, Clone, Deserialize)]
pub struct Mention {
    pub start: usize,
    pub end: usize,
    pub page: usize,
    pub block: usize,
}

impl Mention {
    pub fn range(&self) -> Range<usize> {
        self.start..self.end
    }
}

// ── Opening one ─────────────────────────────────────────────────────────────

/// What comes of opening a paper.
#[derive(Debug, Clone, Deserialize)]
pub struct Opened {
    pub paper: Option<Paper>,
    pub failure: Option<Failure>,
    #[serde(default)]
    pub name: SharedString,
}

/// Why it did not open, in the reader's words.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Failure {
    pub problem: SharedString,
    pub title: SharedString,
    pub message: SharedString,
    pub retry: bool,
    /// Its page at the source, or the file that may be fetched once the learner agrees.
    pub source: Option<SharedString>,
    pub host: Option<SharedString>,
}

/// How far opening it is.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Stage {
    #[default]
    Looking,
    Fetching {
        received: Option<Received>,
    },
    Reading {
        page: usize,
        pages: usize,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Received {
    pub bytes: f64,
    pub of: Option<f64>,
}
