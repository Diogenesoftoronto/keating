//! What changed between a printed line and the line it should have been, as a proofreader would mark it: strike these
//! words, write those in. It works on whole tokens, so a formula or a phrase in bold is marked as one thing.

use std::sync::LazyLock;

use keating_contracts::text;
use regex::Regex;
use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct ProofMark {
    /// The same in both.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same: Option<String>,
    /// Printed, and to be struck out.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut: Option<String>,
    /// Missing, and to be written in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub add: Option<String>,
}

fn tokens(words: &str) -> Vec<&str> {
    static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"\$\$[^$]+\$\$|\$[^$\n]+\$|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*|[\p{L}\p{N}_]+(?:['’.-][\p{L}\p{N}_]+)*|\s+|[^\s]",
        )
        .unwrap()
    });
    TOKENS.find_iter(words).map(|token| token.as_str()).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Part {
    Same,
    Cut,
    Add,
}

/// The marks that turn `printed` into `right`, from left to right. `same` and `cut` together give back what was printed.
pub fn proof_marks(printed: &str, right: &str) -> Vec<ProofMark> {
    let (old, new) = (tokens(printed), tokens(right));
    // The longest common subsequence. A line is a sentence long, so the full table stays small.
    let mut best = vec![vec![0_u16; new.len() + 1]; old.len() + 1];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            best[i][j] = if old[i] == new[j] { best[i + 1][j + 1] + 1 } else { best[i + 1][j].max(best[i][j + 1]) };
        }
    }
    let mut marks: Vec<ProofMark> = Vec::new();
    let mut push = |part: Part, token: &str| {
        if marks.last().is_none_or(|last| (part == Part::Same) != last.same.is_some()) {
            marks.push(ProofMark::default());
        }
        let last = marks.last_mut().expect("there is one now");
        let words = match part {
            Part::Same => &mut last.same,
            Part::Cut => &mut last.cut,
            Part::Add => &mut last.add,
        };
        words.get_or_insert_default().push_str(token);
    };
    let (mut i, mut j) = (0, 0);
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && old[i] == new[j] {
            push(Part::Same, old[i]);
            (i, j) = (i + 1, j + 1);
        } else if i < old.len() && (j >= new.len() || best[i + 1][j] >= best[i][j + 1]) {
            push(Part::Cut, old[i]);
            i += 1;
        } else {
            push(Part::Add, new[j]);
            j += 1;
        }
    }
    join_near(marks)
}

/// Two changes with only a space or a joining mark between them read as one change.
fn join_near(marks: Vec<ProofMark>) -> Vec<ProofMark> {
    static WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}$`]").unwrap());
    let mut out: Vec<ProofMark> = Vec::new();
    let mut marks = marks.into_iter().peekable();
    while let Some(mark) = marks.next() {
        if let (Some(between), Some(last)) = (&mark.same, out.last_mut())
            && last.same.is_none()
            && !WORDS.is_match(between)
            && let Some(next) = marks.next_if(|_| true)
        {
            let joined = |before: &Option<String>, after: &Option<String>| {
                let words = |part: &Option<String>| part.clone().unwrap_or_default();
                Some(format!("{}{between}{}", words(before), words(after)))
            };
            (last.cut, last.add) = (joined(&last.cut, &next.cut), joined(&last.add, &next.add));
            continue;
        }
        out.push(mark);
    }
    out
}

/// Where the words were.
pub const GAP: &str = "____";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LineGap {
    /// The right line with [`GAP`] in the place of the words that were changed.
    pub line: String,
    pub answer: String,
    pub wrong: String,
}

/// The right line with a hole where a wrong version differs from it. Nothing when the two differ in several places or by
/// a word that was left out, and when so little is left around the hole that it asks nothing.
pub fn line_gap(printed: &str, right: &str) -> Option<LineGap> {
    let marks = proof_marks(printed, right);
    let mut changes = marks.iter().filter(|mark| mark.same.is_none());
    let (Some(change), None) = (changes.next(), changes.next()) else { return None };
    let (wrong, add) = (text::trim(change.cut.as_deref()?), change.add.as_deref()?);
    let answer = text::trim(add);
    if wrong.is_empty() || answer.is_empty() {
        return None;
    }
    let hole = add.replacen(answer, GAP, 1);
    let line: String = marks.iter().map(|mark| mark.same.as_deref().unwrap_or(&hole)).collect();
    let around =
        line.replacen(GAP, "", 1).chars().filter(|letter| letter.is_alphanumeric()).map(char::len_utf16).sum::<usize>();
    (around >= 10).then(|| LineGap { line, answer: answer.to_owned(), wrong: wrong.to_owned() })
}
