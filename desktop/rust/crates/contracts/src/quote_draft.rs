//! Quotes that wait in the composer of a chat until a message takes them along.
//! The Rust version of the rules in `web/src/keating/passage-quote-draft.ts`.

use std::fmt;

use crate::{
    number,
    passage_quote::{MAX_QUOTE_UNITS, MAX_QUOTES, Passage, QuotedTurn, clean_comment},
};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct QuoteDraft {
    waiting: Vec<Waiting>,
    count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waiting {
    /// Stays the same while the quote waits, for lists on the screen.
    pub id: u64,
    pub passage: Passage,
}

/// What came of adding a passage. Each reads as a sentence for the learner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Added {
    New {
        id: u64,
        is_cut: bool,
    },
    /// The passage waits already, under this id.
    Known(u64),
    Full,
}

impl QuoteDraft {
    pub fn quotes(&self) -> &[Waiting] {
        &self.waiting
    }

    pub fn is_full(&self) -> bool {
        self.waiting.len() >= MAX_QUOTES
    }

    pub fn add(&mut self, passage: Passage) -> Added {
        let is_same = |waiting: &&Waiting| {
            let (one, two) = (&waiting.passage.quote, &passage.quote);
            one.source.kind == two.source.kind && one.source.id == two.source.id && one.exact == two.exact
        };
        if let Some(known) = self.waiting.iter().find(is_same) {
            return Added::Known(known.id);
        }
        if self.is_full() {
            return Added::Full;
        }
        self.count += 1;
        let (id, is_cut) = (self.count, passage.is_cut);
        self.waiting.push(Waiting { id, passage });
        Added::New { id, is_cut }
    }

    pub fn remove(&mut self, id: u64) {
        self.waiting.retain(|waiting| waiting.id != id);
    }

    /// Sets what the learner says about a passage. Without words the comment goes away.
    pub fn comment(&mut self, id: u64, words: &str) {
        if let Some(waiting) = self.waiting.iter_mut().find(|waiting| waiting.id == id) {
            waiting.passage.quote.comment = Some(clean_comment(words)).filter(|comment| !comment.is_empty());
        }
    }

    /// The message with these quotes. Clear the draft only when the message is on its way.
    pub fn turn(&self, question: &str) -> QuotedTurn {
        let quotes = self.waiting.iter().map(|waiting| waiting.passage.quote.clone()).collect();
        QuotedTurn { quotes, question: question.to_owned() }
    }

    pub fn clear(&mut self) {
        self.waiting.clear();
    }
}

impl fmt::Display for Added {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::New { is_cut: false, .. } => write!(to, "Quote added to your message."),
            Self::New { is_cut: true, .. } => {
                let limit = number::shown(MAX_QUOTE_UNITS as f64, 0);
                write!(to, "Quote added to your message. It was shortened to the first {limit} characters.")
            }
            Self::Known(_) => write!(to, "That passage is already quoted in your message."),
            Self::Full => {
                write!(to, "You can attach up to {MAX_QUOTES} quotes to one message. Remove one to add another.")
            }
        }
    }
}
