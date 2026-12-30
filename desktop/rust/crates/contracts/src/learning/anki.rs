//! Decks from Anki and for Anki. The rules of `web/src/keating/anki-package.ts`:
//! what a card says as plain text, when it is due, and how a deck that arrives
//! a second time joins the one that is here. The package itself, a database in
//! a zip archive, is read and written where the file is.

mod card;
mod collection;
mod interests;
mod lines;

use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unicode_normalization::UnicodeNormalization as _;

pub use card::{NoteType, gap_numbers, html_to_text, plain_sides};
pub use collection::{Collection, Note, collection};
pub use interests::{Interest, Joined, interests};
pub use lines::{parse_text, to_text};

use super::cards::{Card, Deck, NEVER_DUE, Schedule, Sides};
use crate::text::{cut, length, mixed, trim, words};

/// Between the fields of a note.
pub const SEPARATOR: char = '\u{1f}';
pub const MAX_CARDS: usize = 50_000;
const MILLIS_PER_DAY: i64 = 86_400_000;
/// `queue` of a card that Anki does not ask for until the learner says so.
const SUSPENDED: i64 = -1;

/// What came out of a file.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Import {
    pub decks: Vec<Deck>,
    pub card_count: usize,
    pub media_count: usize,
    /// What was left out, for the learner.
    pub warnings: Vec<String>,
    /// The name of the database in the package, or `text`.
    pub collection_format: String,
}

/// A card of an Anki collection, with the note it was made from.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Row {
    pub card_id: i64,
    /// The deck and the due date. A card in a filtered deck keeps its own ones as `odid` and `odue`.
    pub did: i64,
    pub odid: i64,
    pub odue: i64,
    /// Which template of its note made this card, or which gap.
    pub ord: i64,
    #[serde(rename = "type")]
    pub kind: i64,
    pub queue: i64,
    pub due: i64,
    pub ivl: i64,
    pub factor: i64,
    pub reps: i64,
    pub lapses: i64,
    pub note_id: i64,
    /// The kind of its note.
    pub mid: i64,
    pub guid: String,
    pub tags: String,
    pub flds: String,
    pub note_mod: i64,
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is right")
}

fn slug(name: &str) -> String {
    let plain: String = name.to_lowercase().nfkd().filter(|letter| !('\u{300}'..='\u{36f}').contains(letter)).collect();
    let mut slug = String::new();
    for letter in plain.chars() {
        match letter {
            'a'..='z' | '0'..='9' => slug.push(letter),
            _ if slug.ends_with('-') => {}
            _ => slug.push('-'),
        }
    }
    let slug = slug.strip_prefix('-').unwrap_or(&slug);
    let slug = cut(slug.strip_suffix('-').unwrap_or(slug), 80);
    if slug.is_empty() { "anki-deck" } else { slug }.to_owned()
}

/// The first one is the title of a file or a deck, so this is the same number on every computer.
fn checksum(text: &str) -> i64 {
    mixed(text).into()
}

/// `50,000`
pub fn thousands(number: usize) -> String {
    let digits = number.to_string();
    let mut written = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            written.push(',');
        }
        written.push(digit);
    }
    written
}

/// Counts the text that comes out of a file, and refuses one that was made to fill the memory. Many cards can be made
/// of one long note.
struct Room(usize);

impl Room {
    fn new() -> Self {
        Self(256 * 1024 * 1024)
    }

    fn take(&mut self, sides: Option<Sides>) -> Result<Option<Sides>, String> {
        let letters = sides.as_ref().map_or(0, |sides| length(&sides.front) + length(&sides.back));
        let left = self.0.checked_sub(letters);
        self.0 = left.ok_or("The cards in this file are too large to import safely.")?;
        Ok(sides)
    }
}

fn due_at(row: &Row, created_seconds: i64, now: i64) -> i64 {
    if row.queue == SUSPENDED {
        return NEVER_DUE;
    }
    if row.kind == 0 {
        return now;
    }
    let due = if row.odid == 0 { row.due } else { row.odue };
    // The steps of a card that is being learned are moments, within one day. Everything else is a day of the collection.
    let is_moment = due > 1_000_000_000;
    let seconds = if is_moment { due } else { created_seconds.saturating_add(due.saturating_mul(86_400)) };
    seconds.saturating_mul(1000).clamp(0, NEVER_DUE)
}

fn schedule(row: &Row, created_seconds: i64, now: i64) -> Schedule {
    let mut srs = Schedule::new(due_at(row, created_seconds, now));
    srs.ease = if row.factor >= 1300 { row.factor as f64 / 1000.0 } else { 2.5 };
    (srs.interval_days, srs.reps, srs.lapses) = (row.ivl.max(0) as f64, row.reps.max(0), row.lapses.max(0));
    srs
}

fn with(rest: &[(&str, Value)]) -> Map<String, Value> {
    rest.iter().map(|(name, value)| ((*name).to_owned(), value.clone())).collect()
}

/// The cards of each deck. The deck that is named first comes first.
fn by_deck<K: Clone + Eq + Hash>(cards: Vec<(K, Card)>) -> Vec<(K, Vec<Card>)> {
    let (mut places, mut decks) = (HashMap::new(), Vec::<(K, Vec<Card>)>::new());
    for (deck, card) in cards {
        let place = *places.entry(deck.clone()).or_insert(decks.len());
        match decks.get_mut(place) {
            Some((_, cards)) => cards.push(card),
            None => decks.push((deck, vec![card])),
        }
    }
    decks
}

/// What the tables of a collection hold beside its cards.
#[derive(Default)]
pub struct Source<'a> {
    /// When the collection was made.
    pub created_seconds: i64,
    /// The decks by their numbers, as `{ "1": { "name": "Tides" } }`.
    pub decks: Value,
    pub note_types: HashMap<i64, NoteType>,
    pub media_count: usize,
    /// The name of the database.
    pub format: &'a str,
}

/// The decks of a collection. The rows come in the order of their decks.
pub fn decks_of(rows: &[Row], source: &Source<'_>, now: i64) -> Result<Import, String> {
    let mut room = Room::new();
    let sides = rows.iter().map(|row| {
        let fields: Vec<_> = row.flds.split(SEPARATOR).collect();
        room.take(match source.note_types.get(&row.mid) {
            Some(kind) => kind.sides(&fields, row.ord),
            None => plain_sides(&fields, row.ord.saturating_add(1), html_to_text),
        })
    });
    let sides = sides.collect::<Result<Vec<_>, _>>()?;
    let readable = rows.iter().zip(&sides).filter(|(_, sides)| sides.is_some()).map(|(row, _)| row.note_id);
    let mut readable: HashSet<_> = readable.collect();
    let (mut cards, mut skipped, mut suspended) = (Vec::new(), 0, 0);
    for (row, sides) in rows.iter().zip(sides) {
        // A note whose cards show only sounds or pictures still comes along once, with the words of its fields.
        let plain = || {
            let fields: Vec<_> = row.flds.split(SEPARATOR).collect();
            plain_sides(&fields, row.ord.saturating_add(1), html_to_text)
        };
        let sides = if sides.is_none() && !readable.contains(&row.note_id) { plain() } else { sides };
        let Some(sides) = sides else {
            skipped += 1;
            continue;
        };
        readable.insert(row.note_id);
        suspended += usize::from(row.queue == SUSPENDED);
        let deck = if row.odid == 0 { row.did } else { row.odid };
        let made = if row.note_mod > 0 { row.note_mod.saturating_mul(1000) } else { now };
        let tags = Some(words(&row.tags).map(str::to_owned).collect());
        let mut card = Card::new(&format!("anki-card-{}", row.card_id), Sides { tags, ..sides }, made);
        card.srs = schedule(row, source.created_seconds, now);
        let from = json!({ "noteGuid": row.guid, "noteId": row.note_id, "cardId": row.card_id, "deckId": deck });
        card.rest = with(&[("anki", from)]);
        cards.push((deck, card));
    }
    let mut warnings = Vec::new();
    if skipped > 0 {
        let were = if skipped == 1 { " was" } else { "s were" };
        warnings.push(format!("{} card{were} skipped because a front or back has no text.", thousands(skipped)));
    }
    if suspended > 0 {
        let [are, they, stay] = if suspended == 1 { [" is", "It was", "is"] } else { ["s are", "They were", "are"] };
        let count = thousands(suspended);
        warnings.push(format!("{count} card{are} suspended in Anki. {they} imported, but {stay} not due."));
    }
    if source.media_count > 0 || source.format == "collection.anki21b" {
        warnings.push(
            "Card media and template styling were not imported; Keating keeps the review text safe and local.".into(),
        );
    }
    let card_count = cards.len();
    let decks = by_deck(cards).into_iter().map(|(id, cards)| deck_of(id, cards, &source.decks, now)).collect();
    let (media_count, collection_format) = (source.media_count, source.format.to_owned());
    Ok(Import { decks, card_count, media_count, warnings, collection_format })
}

fn deck_of(id: i64, cards: Vec<Card>, names: &Value, now: i64) -> Deck {
    let name = names[id.to_string()]["name"].as_str().map(trim).filter(|name| !name.is_empty());
    let title = name.map_or_else(|| format!("Anki deck {id}"), str::to_owned);
    let topic = title.rsplit("::").next().filter(|topic| !topic.is_empty()).unwrap_or(&title);
    let created_at = cards.iter().map(|card| card.created_at).min().unwrap_or(now).min(now);
    let updated_at = cards.iter().map(|card| card.updated_at).max().unwrap_or(now).max(now);
    let count = thousands(cards.len());
    let slug = format!("anki-{}-{id}", slug(&title));
    let mut deck = Deck::new(&format!("anki-deck-{id}"), topic, &slug, &title, cards, created_at);
    deck.description = Some(format!("Imported from Anki · {count} cards"));
    deck.updated_at = updated_at;
    deck.rest = with(&[("anki", json!({ "deckId": id }))]);
    deck
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Merge {
    pub deck: Deck,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
}

/// When a schedule was last set by a review. An imported one only says when the card is due again; a card never
/// studied has none. A suspended card comes before all of these: it takes nothing from a card that is asked for, and
/// is asked for again when Anki says so.
fn scheduled_at(srs: &Schedule) -> f64 {
    match srs.last_reviewed_at {
        _ if srs.is_paused() => -1.0,
        0 if srs.reps > 0 => srs.due_at as f64 - srs.interval_days * MILLIS_PER_DAY as f64,
        moment => moment as f64,
    }
}

/// Takes the newer wording and the later review of each card. They can come from different sides.
pub fn merge(existing: Option<Deck>, incoming: Deck) -> Merge {
    let Some(mut deck) = existing else {
        return Merge { added: incoming.cards.len(), deck: incoming, updated: 0, unchanged: 0 };
    };
    let (mut added, mut updated, mut unchanged) = (0, 0, 0);
    let mut places: HashMap<String, usize> =
        deck.cards.iter().enumerate().map(|(place, card)| (card.id.clone(), place)).collect();
    for card in incoming.cards {
        let Some(place) = places.get(&card.id).copied() else {
            places.insert(card.id.clone(), deck.cards.len());
            deck.cards.push(card);
            added += 1;
            continue;
        };
        let current = &deck.cards[place];
        let srs = if scheduled_at(&card.srs) > scheduled_at(&current.srs) { &card.srs } else { &current.srs }.clone();
        let (created_at, updated_at) = (current.created_at, card.updated_at.max(current.updated_at));
        let newer = if card.updated_at > current.updated_at { &card } else { current };
        let merged = Card { srs, created_at, updated_at, ..newer.clone() };
        let tags = |card: &Card| card.tags.clone().unwrap_or_default();
        let is_same = (&merged.front, &merged.back, &merged.srs) == (&current.front, &current.back, &current.srs)
            && tags(&merged) == tags(current);
        if is_same {
            unchanged += 1;
        } else {
            deck.cards[place] = merged;
            updated += 1;
        }
    }
    (deck.title, deck.topic, deck.description) = (incoming.title, incoming.topic, incoming.description);
    deck.updated_at = deck.updated_at.max(incoming.updated_at);
    Merge { deck, added, updated, unchanged }
}
