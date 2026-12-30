//! Activities that a learner takes in hand. Each kind has its own module with
//!
//! - its settings, read from [`Interactive::config`]. A board or a model that
//!   the web app would not show cannot be read, and
//!   [`InteractiveKind::not_shown`] is what the learner sees instead;
//! - a run: what the learner has done so far, what they can do now, and the
//!   words that stand beside it. A move gives the sentence that a screen reader
//!   says, or nothing when it was not possible;
//! - `share`: what goes to the tutor. [`shared`] makes a deed out of it.
//!
//! The web app has them in `web/src/components/interactive-replies`. It forgets
//! a run when the page closes, and only keeps what was shared.
//!
//! [`Interactive::config`]: crate::document::interactive::Interactive::config

pub mod equation;
pub mod sort_board;
pub mod state_machine;

use crate::{
    activity::Deed,
    document::interactive::{Interactive, InteractiveKind, Share},
    text,
};

impl InteractiveKind {
    /// What stands in the place of an activity with settings that cannot be read.
    pub fn not_shown(self) -> String {
        format!("This {} could not be shown here.", self.title().to_lowercase())
    }
}

/// The deed that shows the learner's work to the tutor, and the sentence for it.
pub fn shared(activity: &Interactive, share: &Share) -> (Deed, String) {
    (Deed::ShareInteractive { kind: activity.kind, share: share.clone() }, share.learner.clone())
}

impl Share {
    fn new(learner: &str, data: &str, analysis: &str) -> Self {
        let or = |text: String, usual: &str| if text.is_empty() { usual.to_owned() } else { text };
        Self {
            learner: or(clipped(learner, 600), "I shared my result."),
            data: or(clipped(data, 600), "No data recorded."),
            analysis: clipped(analysis, 2000),
        }
    }
}

fn clipped(words: &str, limit: usize) -> String {
    let words = text::trim(words);
    if text::length(words) <= limit {
        return words.to_owned();
    }
    format!("{}…", text::cut(words, limit - 1).trim_end_matches(text::is_space))
}

/// Words beside an activity: what to do now, or how it went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Note {
    pub words: String,
    pub tone: Tone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Plain,
    Good,
    Warning,
}

impl Tone {
    fn note(self, words: impl Into<String>) -> Note {
        Note { words: words.into(), tone: self }
    }
}

/// `one`, `one and two`, `one, two and three`.
fn listed(names: &[String]) -> String {
    match names {
        [names @ .., last] if !names.is_empty() => format!("{} and {last}", names.join(", ")),
        names => names.concat(),
    }
}

/// `1 step`, `2 steps`.
fn counted(count: usize, name: &str) -> String {
    format!("{count} {name}{}", if count == 1 { "" } else { "s" })
}

/// The words with a small first letter, to go on in a sentence.
fn small(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or_else(String::new, |first| first.to_lowercase().chain(letters).collect())
}
