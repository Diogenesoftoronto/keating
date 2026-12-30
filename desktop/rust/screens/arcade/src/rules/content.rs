//! What every game is fed, and nothing else. A lesson, a deck, a repository and a paper are all described in these five
//! kinds of item, so whatever can be described in them can be played.

use std::rc::Rc;

use keating_contracts::text;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What playing an item exercises.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Skill {
    Recall,
    Ordering,
    Discrimination,
    Transfer,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    /// With `$maths$` in it.
    #[default]
    Markdown,
    Code,
}

/// Where an item was taught, so that a result can point back at it: the tutor's turn and its words, the lines of a file,
/// or a page.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Source {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Counted from 1, the last one included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<[u32; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
}

impl Source {
    /// "src/login.ts:12–18", "p. 4", or the quoted words.
    pub fn label(&self) -> Option<String> {
        if let Some(path) = &self.path {
            return Some(match self.lines {
                Some([from, to]) if to > from => format!("{path}:{from}–{to}"),
                Some([from, _]) => format!("{path}:{from}"),
                None => path.clone(),
            });
        }
        let quote = || self.quote.as_deref().map(text::trim).filter(|quote| !quote.is_empty()).map(str::to_owned);
        self.page.map(|page| format!("p. {page}")).or_else(quote)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Item {
    /// The same for the same lesson, so that a result can name the item it came from.
    pub id: String,
    pub skill: Skill,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    /// Why the right answer is right, where the question came with a reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<Format>,
    #[serde(flatten)]
    pub what: What,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum What {
    Choice(Choice),
    Pair(Pair),
    Sequence(Sequence),
    Claim(Claim),
    Fault(Fault),
}

/// A question with one right answer and plausible wrong ones.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    pub prompt: String,
    pub answer: String,
    pub distractors: Vec<String>,
    /// The kind of question it came from, when it came from one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// A cue and what it should bring to mind: a term and its meaning, the two sides of a card.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pair {
    pub cue: String,
    pub answer: String,
}

/// Steps in their one right order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sequence {
    /// What the steps are the order of.
    pub prompt: String,
    pub steps: Vec<String>,
    /// One for each step, when each has a place of its own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub step_sources: Vec<Option<Source>>,
    /// Plausible steps that do not belong.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub decoys: Vec<String>,
}

/// A true statement, and wrong versions of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Claim {
    pub truth: String,
    pub falsehoods: Vec<String>,
}

/// Lines of which exactly one is wrong, and what that line should say.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fault {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    pub lines: Vec<String>,
    pub wrong: usize,
    pub fix: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub decoys: Vec<String>,
    /// The number of the first line in its file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_line: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Chat,
    Deck,
    Repository,
    Paper,
    Demo,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Content {
    /// The same for the same lesson.
    pub id: String,
    /// The lesson's name, in Markdown.
    pub title: String,
    /// What results are recorded under in the learner's record.
    pub topic: String,
    pub origin: Origin,
    pub items: Vec<Rc<Item>>,
}

macro_rules! items {
    ($name:ident, $kind:ident) => {
        pub fn $name(&self) -> impl Iterator<Item = (&Rc<Item>, &$kind)> {
            self.items
                .iter()
                .filter_map(|item| if let What::$kind(what) = &item.what { Some((item, what)) } else { None })
        }
    };
}

impl Content {
    /// Reads what the reader made of a lesson. An item that no game could use is left out, and there is nothing
    /// without any.
    pub fn read(value: &Value) -> Option<Self> {
        let text = |name: &str| value[name].as_str().map(str::to_owned);
        let mut items: Vec<Rc<Item>> = Vec::new();
        for item in value["items"].as_array()? {
            if let Ok(item) = Item::deserialize(item)
                && item.can_be_played()
                && items.iter().all(|other| other.id != item.id)
            {
                items.push(Rc::new(item));
            }
        }
        let origin = Origin::deserialize(&value["origin"]).ok()?;
        (!items.is_empty()).then_some(Self {
            id: text("id")?,
            title: text("title")?,
            topic: text("topic")?,
            origin,
            items,
        })
    }

    /// Adds what else can be played to a lesson, which keeps its name and origin.
    pub fn merge(&mut self, more: Self) {
        for item in more.items {
            if self.item(&item.id).is_none() {
                self.items.push(item);
            }
        }
    }

    pub fn item(&self, id: &str) -> Option<&Rc<Item>> {
        self.items.iter().find(|item| item.id == id)
    }

    items!(choices, Choice);
    items!(pairs, Pair);
    items!(sequences, Sequence);
    items!(claims, Claim);
    items!(faults, Fault);
}

impl Item {
    fn can_be_played(&self) -> bool {
        match &self.what {
            What::Choice(choice) => !choice.distractors.is_empty(),
            What::Pair(pair) => !text::is_blank(&pair.cue) && !text::is_blank(&pair.answer),
            What::Sequence(sequence) => sequence.steps.len() >= 3,
            What::Claim(claim) => !claim.falsehoods.is_empty(),
            What::Fault(fault) => fault.lines.len() >= 2 && fault.wrong < fault.lines.len(),
        }
    }

    pub fn is_code(&self) -> bool {
        self.format == Some(Format::Code)
    }
}

/// The name of an item: short, the same every time, and free of the text itself.
pub fn item_id(prefix: &str, parts: &[&str]) -> String {
    let mut hash = 0x811c_9dc5_u32;
    for letter in parts.join("\u{1}").chars() {
        hash = (hash ^ letter as u32).wrapping_mul(0x0100_0193);
    }
    format!("{prefix}_{hash:08x}")
}

/// Two texts that say the same, apart from emphasis, case and a closing stop, share a key. Signs in a formula count.
pub fn text_key(words: &str) -> String {
    let plain: String = words.chars().filter(|letter| !matches!(letter, '*' | '`' | '“' | '”' | '"')).collect();
    text::collapse(&plain).trim_end_matches(['.', ',', ';', ':']).to_lowercase()
}

/// The key of a statement, to tell whether two say the same: one that is cut short with an ellipsis is still the one it
/// was cut from.
pub fn statement_key(words: &str) -> String {
    let start = words.trim_start_matches(text::is_space);
    let words = start.strip_prefix('…').unwrap_or(words);
    let end = words.trim_end_matches(|letter| matches!(letter, '"' | '”' | '’' | ')') || text::is_space(letter));
    match end.strip_suffix('…') {
        Some(before) => text_key(&format!("{before}{}", &words[end.len()..])),
        None => text_key(words),
    }
}

/// In quotation marks. Any that the words hold already become single ones.
pub fn quoted(words: &str) -> String {
    format!("“{}”", words.replace('“', "‘").replace('”', "’"))
}
