//! What a learner hears after they brought their decks in the first run. The
//! rules of `web/src/keating/anki-interests.ts`, and what
//! `onboarding-anki-import.ts` says.

use std::collections::HashMap;

use regex::Regex;

use super::pattern;
use crate::{
    learning::cards::Deck,
    text::{collapse, compare_names, length},
};

/// What Anki and its add-ons write on cards for themselves, and names that every collection has.
const NO_SUBJECTS: [&str; 20] = [
    "default",
    "marked",
    "leech",
    "suspended",
    "buried",
    "duplicate",
    "untagged",
    "misc",
    "miscellaneous",
    "other",
    "inbox",
    "todo",
    "new",
    "imported",
    "import",
    "temp",
    "test",
    "cards",
    "deck",
    "notes",
];
/// So many are proposed. A learner with forty decks should not have to decide about forty names.
const MOST: usize = 8;

/// What the learner seems to study, by the names on their cards. It is only
/// proposed: they decide whether Keating should know it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Interest {
    pub value: String,
    /// Where it was found, in words for the learner.
    pub evidence: String,
}

/// What became of the cards of a file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Joined {
    pub decks: usize,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// What was left out, for the learner.
    pub warnings: Vec<String>,
    pub interests: Vec<Interest>,
}

impl Joined {
    /// One sentence instead of four numbers.
    pub fn told(&self) -> String {
        let Self { decks, added, updated, unchanged, .. } = self;
        let several = |count: usize, name: &str| format!("{count} {name}{}", if count == 1 { "" } else { "s" });
        let all =
            format!("Imported {} across {}", several(added + updated + unchanged, "card"), several(*decks, "deck"));
        match (updated, unchanged) {
            (0, 0) => format!("{all}."),
            _ => format!("{all} · {added} new, {updated} updated, {unchanged} already up to date."),
        }
    }
}

/// Names with the number of their cards, in the order in which they were found.
struct Names {
    /// A chapter or a year, or no word at all.
    is_number: Regex,
    places: HashMap<String, usize>,
    found: Vec<(usize, Interest)>,
}

impl Names {
    fn new() -> Self {
        let is_number = pattern(r"^(?:(?:\p{L}+ )?[0-9]+|\P{L}*)$");
        Self { is_number, places: HashMap::new(), found: Vec::new() }
    }

    /// The same name in other letters is the same subject.
    fn add(&mut self, name: &str, cards: usize, evidence: impl FnOnce() -> String) {
        let value = collapse(&name.replace(['_', '-'], " "));
        let key = value.to_lowercase();
        if let Some(place) = self.places.get(&key) {
            self.found[*place].0 += cards;
        } else if (3..=60).contains(&length(&value))
            && !NO_SUBJECTS.contains(&key.as_str())
            && !self.is_number.is_match(&value)
        {
            self.places.insert(key, self.found.len());
            self.found.push((cards, Interest { value, evidence: evidence() }));
        }
    }
}

/// The subjects of decks from Anki, by the names of the decks and the tags on their cards. The one with the most cards
/// comes first.
pub fn interests(decks: &[Deck]) -> Vec<Interest> {
    let mut names = Names::new();
    for deck in decks {
        for part in deck.title.split("::") {
            names.add(part, deck.cards.len(), || format!("Imported Anki deck \"{}\"", deck.title));
        }
        let mut tags = Names::new();
        for tag in deck.cards.iter().flat_map(|card| card.tags.iter().flatten()) {
            tag.split("::").for_each(|part| tags.add(part, 1, String::new));
        }
        for (cards, tag) in tags.found {
            let evidence = || format!("Tagged on {cards} imported card{}", if cards == 1 { "" } else { "s" });
            names.add(&tag.value, cards, evidence);
        }
    }
    let mut found = names.found;
    found
        .sort_by(|(cards, name), (more, other)| more.cmp(cards).then_with(|| compare_names(&name.value, &other.value)));
    found.into_iter().map(|(_, interest)| interest).take(MOST).collect()
}
