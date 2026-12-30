//! A paper as the reader hands it out: `desktop/contract/reader/paper.ts`.

use gpui::SharedString;
use keating_contracts::paper::Summary;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Licence {
    pub name: SharedString,
    pub url: SharedString,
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
    pub after: Vec<SharedString>,
    pub questions: usize,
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
