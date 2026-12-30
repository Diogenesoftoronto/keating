//! What every game shares: how hard it is right now, what an answer is worth, and the record that a finished session
//! leaves.

use std::sync::LazyLock;

use keating_contracts::text;
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::content::{Format, Skill, Source};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GameId {
    Trace,
    Misprint,
    Bookmoth,
}

impl GameId {
    pub const ALL: [Self; 3] = [Self::Trace, Self::Misprint, Self::Bookmoth];

    pub fn key(self) -> &'static str {
        match self {
            Self::Trace => "trace",
            Self::Misprint => "misprint",
            Self::Bookmoth => "bookmoth",
        }
    }
}

pub const MIN_LEVEL: u8 = 1;
pub const MAX_LEVEL: u8 = 5;

/// The level in play, and the answers judged since it last changed.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Difficulty {
    pub level: u8,
    pub recent: Vec<bool>,
}

impl Difficulty {
    pub fn new(level: u8) -> Self {
        Self { level: level.clamp(MIN_LEVEL, MAX_LEVEL), recent: Vec::new() }
    }

    /// One judged answer. Three clean ones in a row step the level up, two misses in a row step it down. Either change
    /// clears the run, so a level holds for at least two answers.
    pub fn adapt(&self, is_right: bool) -> Self {
        let mut recent = self.recent.clone();
        recent.push(is_right);
        let recent = recent.split_off(recent.len().saturating_sub(3));
        if recent == [true; 3] && self.level < MAX_LEVEL {
            return Self::new(self.level + 1);
        }
        if recent.ends_with(&[false, false]) && self.level > MIN_LEVEL {
            return Self::new(self.level - 1);
        }
        Self { level: self.level, recent }
    }
}

/// Rounds a half up, as JavaScript does.
pub(crate) fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// ×1 for the first clean answer, a quarter more for each one after it, and never more than ×3.
pub fn combo_multiplier(combo: u32) -> f64 {
    1.0 + f64::from(combo.saturating_sub(1).min(8)) * 0.25
}

/// Points for one right answer. `combo` counts this one, and `quickness` is the share of the clock that was left. A
/// harder level pays more, so that stepping up never costs any.
pub fn answer_points(combo: u32, level: u8, quickness: f64) -> u32 {
    let level = 1.0 + f64::from(level - 1) * 0.15;
    round(100.0 * combo_multiplier(combo) * level + 50.0 * quickness.clamp(0.0, 1.0)) as u32
}

/// One judged item of a session, in the words that the learner saw.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub item_id: String,
    pub skill: Skill,
    /// What kind of question it was, where it had one: how a learner does is kept by kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Always Markdown.
    pub prompt: String,
    pub right: String,
    /// The first answer. Nothing when time ran out before one.
    pub picked: Option<String>,
    /// Right on the first try.
    pub ok: bool,
    /// The share of the item that was right the first time, from 0 to 1.
    pub credit: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    /// How `right` and `picked` are drawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<Format>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answers {
    pub right: u32,
    pub of: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub game: GameId,
    pub content_id: String,
    pub topic: String,
    pub seed: u32,
    pub won: bool,
    /// The learner left before the end.
    pub quit: bool,
    pub score: u32,
    pub best_combo: u32,
    /// The level on which the session ended.
    pub level: u8,
    pub duration_ms: f64,
    pub checks: Vec<Check>,
    /// Answers given and right the first time, for a game whose checks cover several each.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<Answers>,
    /// What happened, in the words of the game.
    pub notes: Vec<String>,
}

impl Summary {
    pub fn accuracy(&self) -> f64 {
        if self.checks.is_empty() {
            return 0.0;
        }
        self.checks.iter().fold(0.0, |sum, check| sum + check.credit.clamp(0.0, 1.0)) / self.checks.len() as f64
    }

    pub fn answers(&self) -> Answers {
        self.answers.unwrap_or_else(|| Answers {
            right: self.checks.iter().filter(|check| check.credit >= 1.0).count() as u32,
            of: self.checks.len() as u32,
        })
    }

    pub fn misses(&self) -> impl Iterator<Item = &Check> {
        self.checks.iter().filter(|check| check.credit < 1.0)
    }

    /// A plain reading of the run, for the results. It names what happened, and is never a grade.
    pub fn rank(&self) -> (&'static str, &'static str) {
        let accuracy = self.accuracy();
        match () {
            () if self.checks.is_empty() => {
                ("No reading yet", "Nothing was answered, so nothing was recorded.") //
            }
            () if self.quit => ("Left early", "What you answered before leaving still counts."),
            () if accuracy == 1.0 => ("Clean run", "Every answer was right the first time."),
            () if accuracy >= 0.75 => ("Strong run", "Most of it held. The misses are listed below."),
            () if accuracy >= 0.45 => ("Useful map", "The misses below point at what to look at next."),
            () if self.won => ("Rough pass", "This found what should come back first."),
            () => ("Calibration run", "This found what should come back first."),
        }
    }
}

/// What a game tells the stage to draw around its board.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hud {
    pub score: u32,
    pub combo: u32,
    pub lives: u32,
    pub max_lives: u32,
    /// The round in play, from 1, and how many the session has.
    pub round: usize,
    pub rounds: usize,
    pub pips: Vec<Pip>,
    /// The clock is in its last stretch. Shown by shape and words as well as by colour.
    pub urgent: bool,
    pub level: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pip {
    Won,
    Lost,
    Now,
    Next,
}

/// By level: what a game against the clock allows for reading, as a multiple of an easy pace.
pub(crate) const READING_PACE: [f64; 6] = [0.0, 1.6, 1.3, 1.05, 0.88, 0.72];

/// Time to read a text on a board, before any time to think: about 230 words a minute at a pace of 1.
pub(crate) fn reading_ms(words: &str, pace: f64) -> f64 {
    plain_length(words) as f64 * 43.0 * pace
}

/// The length as the eye meets it: Markdown marks and TeX commands take no reading time of their own.
pub fn plain_length(words: &str) -> usize {
    static COMMAND: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\[a-zA-Z]+").unwrap());
    let plain: String =
        COMMAND.replace_all(words, "x").chars().filter(|letter| !r"*_`${}\".contains(*letter)).collect();
    text::length(text::trim(&plain))
}
