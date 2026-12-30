//! Answers that a learner types into the chat instead of into the open card. The
//! Rust version of the reading in `web/src/keating/openui/chat-answer.ts`.

use std::sync::LazyLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use super::{Kind, Question};
use crate::text;

static LEAD_IN: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r"^(?i-u:i think|i'?d say|i guess|i choose|i pick|i'?ll go with|my answer is|the answer is|answer|it'?s|it is)\s*[:\-–—]?\s*",
    )
});
static LETTER: LazyLock<Regex> = LazyLock::new(|| regex(r"^(?i-u:option|choice|answer)?\s*\(?(?i-u:([a-z]))\)?$"));
static LETTER_AND_LABEL: LazyLock<Regex> =
    LazyLock::new(|| regex(r"^(?i-u:option|choice|answer)?\s*\(?(?i-u:([a-z]))\s*[.):\-–—]\s*(.+)$"));
static MARKS: LazyLock<Regex> = LazyLock::new(|| regex(r"[\p{P}\p{S}]+"));

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is valid")
}

impl Question {
    /// Whether a sentence in the chat can stand in for the card: for one free text or one choice.
    pub fn can_be_typed(&self) -> bool {
        use Kind::*;
        let is_built =
            matches!(self.kind, Some(Ordering | Classification | Matching | Blanks | FillIn | Slider | MultiSelect));
        !is_built && (self.choices.is_none() || self.multi_select != Some(true))
    }

    /// The one choice that a text means: its letter (`B`, `option b)`), what it
    /// says, or both when they agree. Anything doubtful means none.
    pub fn typed_choice(&self, typed: &str) -> Option<&str> {
        let choices = self.choices.as_deref()?;
        let typed = text::trim(text::trim(typed).trim_end_matches(['.', '!']));
        let typed = text::trim(&typed[LEAD_IN.find(typed).map_or(0, |lead_in| lead_in.end())..]);
        let by_label = |label: &str| {
            let wanted = Some(plain(label)).filter(|label| !label.is_empty())?;
            let mut found = choices.iter().filter(|choice| plain(&choice.label) == wanted);
            found.next().filter(|_| found.next().is_none()).map(|choice| choice.id.as_str())
        };
        let by_letter = |letter: &str| {
            let place = letter.bytes().next()?.to_ascii_lowercase().checked_sub(b'a')?;
            choices.get(usize::from(place)).map(|choice| choice.id.as_str())
        };
        let labelled = by_label(typed);
        if let Some(letter) = LETTER.captures(typed) {
            let lettered = by_letter(&letter[1]);
            // A label of one letter that is another choice's letter is doubtful.
            return if labelled.is_some() && labelled != lettered { None } else { lettered };
        }
        match LETTER_AND_LABEL.captures(typed) {
            Some(pair) if labelled.is_none() => {
                by_letter(&pair[1]).filter(|letter| by_label(&pair[2]) == Some(*letter))
            }
            _ => labelled,
        }
    }
}

/// A label without case, marks and extra space.
fn plain(label: &str) -> String {
    text::collapse(&MARKS.replace_all(&label.nfkc().collect::<String>().to_lowercase(), " "))
}
