//! Language practice while a learner works on it, and what is said about a
//! missed answer: which of the learner's own words hold and what kind of slip
//! the others are. The right word is never named, so that the next try is still
//! theirs. The Rust version of `web/src/components/language/game.ts`.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

use super::action::{PracticeResult, RoundOutcome, RoundResult};
use crate::{
    document::practice::{LanguagePractice, Round, RoundTask, plain},
    text,
};

/// What is off about one word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Right,
    Punctuation,
    Accent,
    Close,
    Wrong,
    Extra,
    /// A word is missing here. Its text is empty.
    Missing,
    Moved,
    /// Stands behind the first word that is out of place, so nothing is said about it.
    Later,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Word {
    pub text: String,
    pub mark: Mark,
}

/// What a missed answer says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Miss {
    pub words: Vec<Word>,
    /// What to look at next.
    pub note: String,
    /// How many of the words can stay for the next try.
    pub kept: usize,
    /// The language is written without spaces, so each mark is on one character.
    pub joined: bool,
}

/// What is dearer than half a wrong word, so that one wrong word reads as wrong,
/// and not as one that is missing and one too many.
const GAP: f64 = 0.7;

static JOINED: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]",
    )
});
static NO_LETTERS: LazyLock<Regex> = LazyLock::new(|| regex(r"[^\p{L}\p{M}\p{N}']+"));

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is valid")
}

fn bare(word: &str) -> String {
    NO_LETTERS.replace_all(&word.to_lowercase(), "").into_owned()
}

fn without_accents(word: &str) -> String {
    bare(word).nfd().filter(|letter| !('\u{300}'..='\u{36f}').contains(letter)).collect()
}

/// The words as they are written, without the marks at both ends that do not matter.
fn words(written: &str, is_joined: bool) -> Vec<String> {
    let written = written.nfc().collect::<String>().replace(['‘', '’'], "'");
    let written = text::trim(&written).trim_start_matches(['¡', '¿']).trim_end_matches(['.', '!', '?']);
    let parts: Vec<String> = if is_joined {
        let letters: String = written.chars().filter(|letter| !text::is_space(*letter)).collect();
        letters.graphemes(true).map(ToOwned::to_owned).collect()
    } else {
        text::words(written).map(ToOwned::to_owned).collect()
    };
    let mut words: Vec<String> = Vec::new();
    for part in parts {
        // A mark that stands alone belongs to the word before it: to leave it out is a slip and no missing word.
        match words.last_mut() {
            Some(before) if bare(&part).is_empty() => before.push_str(&part),
            _ => words.push(part),
        }
    }
    words
}

fn compared(given: &str, wanted: &str) -> (Mark, f64) {
    if given.to_lowercase() == wanted.to_lowercase() {
        return (Mark::Right, 0.0);
    }
    if bare(given) == bare(wanted) {
        return (Mark::Punctuation, 0.1);
    }
    let (given, wanted) = (without_accents(given), without_accents(wanted));
    if given == wanted {
        return (Mark::Accent, 0.2);
    }
    // `un` for `una` is another word and no slip, so short words are never close.
    let length = text::length(&wanted);
    if length > 3 && text::distance(&given, &wanted) <= (length / 4).max(1) {
        (Mark::Close, 0.4)
    } else {
        (Mark::Wrong, 1.0)
    }
}

/// Lines up the learner's words with an accepted answer, so that one missing
/// word does not make every word after it wrong.
fn aligned(given: &[String], wanted: &[String]) -> (Vec<Word>, f64) {
    let mut costs = vec![vec![0.0; wanted.len() + 1]; given.len() + 1];
    for row in 0..=given.len() {
        for column in 0..=wanted.len() {
            costs[row][column] = match (row, column) {
                (0, count) | (count, 0) => count as f64 * GAP,
                _ => {
                    let pair = costs[row - 1][column - 1] + compared(&given[row - 1], &wanted[column - 1]).1;
                    pair.min(costs[row - 1][column] + GAP).min(costs[row][column - 1] + GAP)
                }
            };
        }
    }
    let mut words = Vec::new();
    let (mut row, mut column) = (given.len(), wanted.len());
    let is_same = |left: f64, right: f64| (left - right).abs() < 1e-9;
    while row > 0 || column > 0 {
        let cost = costs[row][column];
        let pair = (row > 0 && column > 0).then(|| compared(&given[row - 1], &wanted[column - 1]));
        let pair = pair.filter(|(_, price)| is_same(costs[row - 1][column - 1] + price, cost));
        let (text, mark) = match pair {
            Some((mark, _)) => {
                (row, column) = (row - 1, column - 1);
                (given[row].clone(), mark)
            }
            None if row > 0 && is_same(costs[row - 1][column] + GAP, cost) => {
                row -= 1;
                (given[row].clone(), Mark::Extra)
            }
            None => {
                column -= 1;
                (String::new(), Mark::Missing)
            }
        };
        words.push(Word { text, mark });
    }
    words.reverse();
    (words, costs[given.len()][wanted.len()])
}

fn has_same_words(one: &[String], other: &[String]) -> bool {
    let sorted = |words: &[String]| {
        let mut words: Vec<_> = words.iter().map(|word| bare(word)).collect();
        words.sort_unstable();
        words
    };
    sorted(one) == sorted(other)
}

fn note(words: &[Word], unit: &str) -> String {
    let count = |mark: Mark| words.iter().filter(|word| word.mark == mark).count();
    let several = |number: usize| format!("{unit}{}", if number == 1 { "" } else { "s" });
    let [missing, extra, close, wrong] = [Mark::Missing, Mark::Extra, Mark::Close, Mark::Wrong].map(count);
    let [accent, punctuation] = [Mark::Accent, Mark::Punctuation].map(count);
    let slips = [(accent, "accents"), (punctuation, "punctuation")];
    let slips = slips.iter().filter(|(count, _)| *count > 0).map(|(_, name)| *name).collect::<Vec<_>>().join(" and ");
    if count(Mark::Moved) > 0 {
        return format!("The right {unit}s, in another order.");
    }
    if missing + extra + wrong == 0 {
        if close == 0 {
            return format!("Every {unit} is right. Check the {slips}.");
        }
        let what = if accent > 0 { "spelling, the ending and the accents" } else { "spelling and the ending" };
        return format!("Nearly right. Check the {what} of the marked {}.", several(close + accent));
    }
    // A slip never hides behind a missing word: both are marked, so both are named.
    let then = if slips.is_empty() {
        String::new()
    } else {
        format!(" Then check the {slips} of the dotted {}.", several(accent + punctuation))
    };
    if extra + close + wrong == 0 {
        let gap = if missing == 1 { format!("One {unit} is") } else { format!("{missing} {unit}s are") };
        return format!("{gap} missing.{then}");
    }
    if missing + close + wrong == 0 {
        let surplus = if extra == 1 { format!("One {unit}") } else { format!("{extra} {unit}s") };
        return format!("{surplus} too many.{then}");
    }
    if count(Mark::Right) + punctuation + accent > 0 {
        format!("Look again at the marked {}.", several(missing + extra + close + wrong))
    } else {
        format!("This round expects different {unit}s.")
    }
}

impl Round {
    fn labels(&self, ids: &[String]) -> Vec<String> {
        let RoundTask::WordOrder { words, .. } = &self.task else { return vec![] };
        let label = |id: &String| words.iter().find(|word| word.id == *id).map_or("", |word| &word.label);
        ids.iter().map(|id| label(id).to_owned()).collect()
    }

    /// The answer to show when the learner asks for it.
    pub fn reference(&self) -> String {
        match &self.task {
            RoundTask::WordOrder { order, .. } => self.labels(order).join(" "),
            RoundTask::Pronunciation { text, .. } => text.clone(),
            RoundTask::Translation { text, accepted } | RoundTask::Listening { text, accepted, .. } => {
                accepted.first().unwrap_or(text).clone()
            }
        }
    }

    /// The sentence that the chosen words make. It is what a round saves as its answer.
    pub fn sentence(&self, chosen: &[String]) -> String {
        self.labels(chosen).join(" ")
    }

    /// Whether the chosen words make the right sentence. Of a word that is there twice, either one will do.
    pub fn accepts_order(&self, chosen: &[String]) -> bool {
        let RoundTask::WordOrder { order, .. } = &self.task else { return false };
        chosen.len() == order.len() && plain(&self.sentence(chosen)) == plain(&self.reference())
    }

    /// What is off about words in the wrong order: how far they are right.
    pub fn miss_order(&self, chosen: &[String]) -> Miss {
        let RoundTask::WordOrder { order, .. } = &self.task else { return self.miss("") };
        let (given, wanted) = (self.labels(chosen), self.labels(order));
        let slip = given.iter().enumerate().position(|(place, label)| wanted.get(place) != Some(label));
        let kept = slip.unwrap_or(given.len());
        let note = match kept.checked_sub(1).and_then(|place| given.get(place)) {
            Some(last) => format!("Right as far as “{last}”. The next word is out of place."),
            None => "The sentence starts with another word.".to_owned(),
        };
        let mark = |place: usize| match place.cmp(&kept) {
            std::cmp::Ordering::Less => Mark::Right,
            std::cmp::Ordering::Equal => Mark::Moved,
            std::cmp::Ordering::Greater => Mark::Later,
        };
        let words = given.into_iter().enumerate().map(|(place, text)| Word { text, mark: mark(place) }).collect();
        Miss { words, note, kept, joined: false }
    }

    /// What is off about a written answer, compared with the accepted one that is nearest to it.
    pub fn miss(&self, answer: &str) -> Miss {
        let accepted = match &self.task {
            RoundTask::Translation { accepted, .. } | RoundTask::Listening { accepted, .. } => accepted.clone(),
            RoundTask::Pronunciation { .. } | RoundTask::WordOrder { .. } => vec![self.reference()],
        };
        let first = accepted.first().map_or("", |answer| text::trim(answer));
        let joined = JOINED.is_match(first) && !first.contains(text::is_space);
        let given = words(answer, joined);
        let mut nearest: Option<(Vec<String>, Vec<Word>, f64)> = None;
        for answer in &accepted {
            let wanted = words(answer, joined);
            let (words, cost) = aligned(&given, &wanted);
            if nearest.as_ref().is_none_or(|(_, _, least)| cost < *least) {
                nearest = Some((wanted, words, cost));
            }
        }
        let (wanted, mut words, _) = nearest.unwrap_or_default();
        let is_off = |word: &Word| matches!(word.mark, Mark::Extra | Mark::Wrong);
        if has_same_words(&given, &wanted) && words.iter().any(is_off) {
            words.retain(|word| word.mark != Mark::Missing);
            words.iter_mut().filter(|word| is_off(word)).for_each(|word| word.mark = Mark::Moved);
        }
        let length = given.len().max(wanted.len()).max(1) as f64;
        let count = |wanted: &[Mark]| words.iter().filter(|word| wanted.contains(&word.mark)).count() as f64;
        let held = count(&[Mark::Right, Mark::Punctuation, Mark::Accent]);
        let is_near = held / length >= 0.5 || (held + count(&[Mark::Close])) / length > 0.5;
        let note = note(&words, if joined { "character" } else { "word" });
        Miss { words, note, kept: if is_near { given.len() } else { 0 }, joined }
    }
}

impl PracticeResult {
    /// What is handed in when every round is done.
    pub fn new(practice: &LanguagePractice, rounds: Vec<RoundResult>, total_ms: u64) -> Self {
        let count = |outcome| rounds.iter().filter(|round| round.outcome == outcome).count() as u64;
        Self {
            correct: count(RoundOutcome::Correct),
            objective_total: practice.rounds.iter().filter(|round| !round.is_spoken()).count() as u64,
            pronunciation_practiced: count(RoundOutcome::Practiced),
            total_ms,
            rounds,
        }
    }
}
