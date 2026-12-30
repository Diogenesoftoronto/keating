//! Decks from Anki and for Anki. The rules of `web/src/keating/anki-package.ts`:
//! what a note says as plain text, when its card is due, and how a deck that
//! arrives a second time joins the one that is here. The package itself, a
//! database in a zip archive, is read and written where the file is.

mod words;

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unicode_normalization::UnicodeNormalization as _;

pub use words::{NoteType, Words, gap_numbers, html_to_text, plain_words};

use super::cards::{Card, Deck, NEVER_DUE, Schedule, Sides};
use crate::{
    json,
    number::round,
    text::{cut, length, trim},
};

/// Between the fields of a note.
pub const SEPARATOR: char = '\u{1f}';
pub const MAX_CARDS: usize = 50_000;
/// Letters on all cards of one file. Many cards can be made of one long note.
const MAX_TEXT: usize = 256 * 1024 * 1024;
/// `queue` of a card that Anki does not ask for until the learner says so.
const SUSPENDED: i64 = -1;
/// A day in Anki begins at four in the morning by the learner's clock.
const DAY_START: i64 = 4 * 3_600_000;
const MILLIS_PER_DAY: i64 = 86_400_000;
const MODEL: &str = "Keating Basic";
/// Where the numbers begin that Keating gives to its own decks, notes and cards.
const OWN_IDS: i64 = 1_000_000_000_000;
/// JavaScript counts exactly up to here.
const MAX_SAFE: i64 = 9_007_199_254_740_991;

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
    /// Which template made the card, or which gap it asks for.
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
    /// The type of the note.
    pub mid: i64,
    pub guid: String,
    pub tags: String,
    pub flds: String,
    pub note_mod: i64,
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is right")
}

/// Counts the text that comes out of a file, and refuses one that was made to fill the memory.
struct Room(usize);

impl Room {
    fn count(&mut self, words: Option<Words>) -> Result<Option<Words>, String> {
        let size = words.as_ref().map_or(0, |words| length(&words.front) + length(&words.back));
        let left = self.0.checked_sub(size);
        self.0 = left.ok_or("The cards in this file are too large to import safely.")?;
        Ok(words)
    }
}

/// The types of notes in the JSON of an older collection, by their numbers.
pub fn note_types(models: &str) -> HashMap<i64, NoteType> {
    let in_order = |list: &Value| {
        let mut list = list.as_array().cloned().unwrap_or_default();
        list.sort_by_key(|part| part["ord"].as_i64().unwrap_or_default());
        list
    };
    let text = |part: &Value, field: &str| part[field].as_str().unwrap_or_default().to_owned();
    let models = json::parse(models).ok();
    let models = models.as_ref().and_then(Value::as_object).into_iter().flatten();
    let types = models.filter_map(|(id, model)| {
        let names = in_order(&model["flds"]).iter().map(|field| text(field, "name")).collect();
        let templates: Vec<_> =
            in_order(&model["tmpls"]).iter().map(|part| (text(part, "qfmt"), text(part, "afmt"))).collect();
        Some((id.parse().ok()?, NoteType::new(names, &templates)))
    });
    types.collect()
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

/// FNV-1a over the units that JavaScript counts.
fn checksum(text: &str) -> i64 {
    let hash =
        text.encode_utf16().fold(0x811c_9dc5_u32, |hash, unit| (hash ^ u32::from(unit)).wrapping_mul(0x0100_0193));
    i64::from(hash)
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

fn schedule(row: &Row, created_seconds: i64, now: i64) -> Schedule {
    let due_at = match (row.queue, row.kind) {
        (SUSPENDED, _) => NEVER_DUE,
        (_, 0) => now,
        _ => {
            let due = if row.odid == 0 { row.due } else { row.odue };
            // The steps of a card that is being learned are moments, within one day. Everything else is a day of the
            // collection.
            let is_moment = due > 1_000_000_000;
            let seconds = if is_moment { due } else { created_seconds.saturating_add(due.saturating_mul(86_400)) };
            seconds.saturating_mul(1000).clamp(0, NEVER_DUE)
        }
    };
    let mut srs = Schedule::new(due_at);
    srs.ease = if row.factor >= 1300 { row.factor as f64 / 1000.0 } else { 2.5 };
    (srs.interval_days, srs.reps, srs.lapses) = (row.ivl.max(0) as f64, row.reps.max(0), row.lapses.max(0));
    srs
}

fn with(rest: &[(&str, Value)]) -> Map<String, Value> {
    rest.iter().map(|(name, value)| ((*name).to_owned(), value.clone())).collect()
}

/// What a collection says about itself, besides its rows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct About {
    /// When it was made.
    pub created_seconds: i64,
    /// Its list of decks: `{"1": {"name": "Default"}}`.
    pub deck_names: Value,
    pub note_types: HashMap<i64, NoteType>,
    pub media_count: usize,
    /// The name of its database in the package.
    pub format: String,
}

/// The decks of a collection. The rows come in the order of their decks.
pub fn decks_of(rows: &[Row], about: &About, now: i64) -> Result<Import, String> {
    let mut room = Room(MAX_TEXT);
    let plain = |fields: &[&str], row: &Row| {
        plain_words(fields, u64::try_from(row.ord.saturating_add(1)).unwrap_or(0), html_to_text)
    };
    let mut words = Vec::with_capacity(rows.len());
    for row in rows {
        let fields: Vec<_> = row.flds.split(SEPARATOR).collect();
        words.push(room.count(match about.note_types.get(&row.mid) {
            Some(kind) => kind.words(&fields, row.ord),
            None => plain(&fields, row),
        })?);
    }
    let shown = rows.iter().zip(&words).filter(|(_, words)| words.is_some());
    let mut readable: HashSet<_> = shown.map(|(row, _)| row.note_id).collect();
    let mut decks: Vec<(i64, Vec<Card>)> = Vec::new();
    let mut places = HashMap::new();
    let (mut skipped, mut suspended) = (0, 0);
    for (row, words) in rows.iter().zip(words) {
        // A note whose cards show only sounds or pictures still comes along once, with the words of its fields.
        let words = words.or_else(|| {
            let is_new = !readable.contains(&row.note_id);
            is_new.then(|| plain(&row.flds.split(SEPARATOR).collect::<Vec<_>>(), row)).flatten()
        });
        let Some(Words { front, back }) = words else {
            skipped += 1;
            continue;
        };
        readable.insert(row.note_id);
        suspended += usize::from(row.queue == SUSPENDED);
        let deck = if row.odid == 0 { row.did } else { row.odid };
        let made = if row.note_mod > 0 { row.note_mod.saturating_mul(1000) } else { now };
        let tags = Some(row.tags.split_whitespace().map(str::to_owned).collect());
        let mut card = Card::new(&format!("anki-card-{}", row.card_id), Sides { front, back, tags }, made);
        card.srs = schedule(row, about.created_seconds, now);
        let source = json!({ "noteGuid": row.guid, "noteId": row.note_id, "cardId": row.card_id, "deckId": deck });
        card.rest = with(&[("anki", source)]);
        let place = *places.entry(deck).or_insert_with(|| {
            decks.push((deck, Vec::new()));
            decks.len() - 1
        });
        decks[place].1.push(card);
    }
    let mut warnings = Vec::new();
    if skipped > 0 {
        let were = if skipped == 1 { " was" } else { "s were" };
        warnings.push(format!("{} card{were} skipped because a front or back has no text.", thousands(skipped)));
    }
    if suspended > 0 {
        let (were, are) = if suspended == 1 {
            (" is suspended in Anki. It was", "is")
        } else {
            ("s are suspended in Anki. They were", "are")
        };
        warnings.push(format!("{} card{were} imported, but {are} not due.", thousands(suspended)));
    }
    if about.media_count > 0 || about.format == "collection.anki21b" {
        warnings.push(
            "Card media and template styling were not imported; Keating keeps the review text safe and local.".into(),
        );
    }
    let decks: Vec<_> = decks.into_iter().map(|(id, cards)| deck_of(id, cards, &about.deck_names, now)).collect();
    let card_count = decks.iter().map(|deck| deck.cards.len()).sum();
    let About { media_count, format, .. } = about.clone();
    Ok(Import { decks, card_count, media_count, warnings, collection_format: format })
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

/// Lines with fields between `delimiter`. Quotes hold a field together, and two of them stand for one.
fn table(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let (mut rows, mut row, mut field, mut is_quoted) = (Vec::new(), Vec::new(), String::new(), false);
    let mut letters = text.chars().peekable();
    let is_written = |row: &[String]| row.iter().any(|cell| !trim(cell).is_empty());
    while let Some(letter) = letters.next() {
        match letter {
            '"' if is_quoted && letters.peek() == Some(&'"') => {
                letters.next();
                field.push('"');
            }
            // A quote inside a field that has begun without one is a letter like any other.
            '"' if is_quoted || trim(&field).is_empty() => is_quoted = !is_quoted,
            _ if letter == delimiter && !is_quoted => row.push(std::mem::take(&mut field)),
            '\n' | '\r' if !is_quoted => {
                if letter == '\r' && letters.peek() == Some(&'\n') {
                    letters.next();
                }
                row.push(std::mem::take(&mut field));
                let row = std::mem::take(&mut row);
                if is_written(&row) {
                    rows.push(row);
                }
            }
            _ => field.push(letter),
        }
    }
    row.push(field);
    if is_written(&row) {
        rows.push(row);
    }
    rows
}

/// What the first lines of a text file from Anki say about its rows, by name, and the rows.
fn file_notes(text: &str) -> (HashMap<String, &str>, &str) {
    static NOTE: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"^#((?i-u:separator|html|tags|columns|notetype|deck|if matches|match scope|(?:guid|notetype|deck|tags) column)):([^\n\r\x{2028}\x{2029}]*)(?:\r?\n|\z)",
        )
    });
    let (mut notes, mut rest) = (HashMap::new(), text);
    while let Some(line) = NOTE.captures(rest) {
        let part = |group: usize| line.get(group).map_or("", |part| part.as_str());
        notes.insert(part(1).to_ascii_lowercase(), part(2));
        rest = &rest[part(0).len()..];
    }
    (notes, rest)
}

/// `Number.parseInt` of the number of a column, counted from one.
fn column(note: Option<&&str>) -> Option<usize> {
    let note = trim(note?);
    let digits = &note[..note.bytes().take_while(u8::is_ascii_digit).count()];
    digits.parse::<usize>().ok()?.checked_sub(1)
}

/// A text that Anki or a spreadsheet wrote: a front, a back and tags on each line. Its first lines can say more.
pub fn parse_text(text: &str, file: &str, now: i64) -> Result<Import, String> {
    let (notes, rest) = file_notes(text.strip_prefix('\u{feff}').unwrap_or(text));
    let is_csv = file.to_lowercase().ends_with(".csv");
    let separator = notes.get("separator").copied().unwrap_or(if is_csv { "comma" } else { "tab" });
    let delimiter = match trim(separator).to_lowercase().as_str() {
        "tab" => '\t',
        "comma" => ',',
        "semicolon" => ';',
        "space" => ' ',
        "pipe" => '|',
        "colon" => ':',
        _ => separator.chars().next().unwrap_or('\t'),
    };
    let rows = table(rest, delimiter);
    let Some(first) = rows.first() else { return Err("This text export has no cards.".into()) };
    let listed: Option<Vec<_>> = notes.get("columns").map(|columns| columns.split(delimiter).collect());
    let has_list = listed.is_some();
    let names = listed.unwrap_or_else(|| first.iter().map(String::as_str).collect());
    let names: Vec<_> = names
        .into_iter()
        .map(|name| {
            let name = trim(name);
            name.strip_prefix('#').unwrap_or(name).to_lowercase()
        })
        .collect();
    let place = |name: &str| names.iter().position(|cell| cell == name);
    let named = place("front").zip(place("back"));
    let rows = if named.is_some() && !has_list { &rows[1..] } else { &rows[..] };
    let [guids, types, decks, tagged] =
        ["guid column", "notetype column", "deck column", "tags column"].map(|name| column(notes.get(name)));
    let special = [guids, types, decks, tagged];
    let has_types = ["tags column", "notetype column"].iter().any(|name| notes.contains_key(*name));
    // The fields of a row, and its tags.
    let read = |row: &'_ [String]| -> (Vec<String>, String) {
        let cell = |place: Option<usize>| place.and_then(|place| row.get(place)).cloned();
        let tags = cell(tagged);
        if let Some((front, back)) = named {
            let fields = [front, back].map(|place| cell(Some(place)).unwrap_or_default());
            return (fields.into(), tags.or_else(|| cell(place("tags"))).unwrap_or_default());
        }
        let cells = row.iter().enumerate().filter(|(index, _)| !special.contains(&Some(*index)));
        let mut cells: Vec<_> = cells.map(|(_, cell)| cell.clone()).collect();
        if has_types {
            return (cells, tags.unwrap_or_default());
        }
        let tags = cells.get(2).cloned().unwrap_or_default();
        cells.truncate(2);
        (cells, tags)
    };
    let is_plain = notes.get("html").is_some_and(|html| trim(html).eq_ignore_ascii_case("false"));
    let to_text = |cell: &str| {
        if is_plain { trim(&cell.replace("\r\n", "\n").replace('\r', "\n")).to_owned() } else { html_to_text(cell) }
    };
    let ending = [".csv", ".tsv", ".txt"].iter().any(|ending| file.to_lowercase().ends_with(ending));
    let file_title = trim(if ending { &file[..file.len() - 4] } else { file });
    let file_title = if file_title.is_empty() { "Imported cards" } else { file_title };
    let mut room = Room(MAX_TEXT);
    let mut grouped: Vec<(String, Vec<Card>)> = Vec::new();
    let mut places = HashMap::new();
    let mut skipped = rows.len().saturating_sub(MAX_CARDS);
    for (index, row) in rows.iter().take(MAX_CARDS).enumerate() {
        let (fields, tags) = read(row);
        let fields: Vec<_> = fields.iter().map(String::as_str).collect();
        let tags = format!("{} {tags}", notes.get("tags").copied().unwrap_or_default());
        let tags: Vec<_> = tags.split([' ', ',']).filter(|tag| !tag.is_empty()).map(str::to_owned).collect();
        let mut gaps = gap_numbers(fields.first().copied().unwrap_or_default());
        if gaps.is_empty() {
            gaps.push(0);
        }
        let mut cards = Vec::new();
        for gap in gaps {
            if let Some(Words { front, back }) = room.count(plain_words(&fields, gap, to_text))? {
                let id = format!("anki-text-{}", checksum(&format!("{front}\n{back}")));
                let sides = Sides { front, back, tags: Some(tags.clone()) };
                let mut card = Card::new(&id, sides, now + index as i64);
                card.srs = Schedule::new(now);
                cards.push(card);
            }
        }
        if cards.is_empty() {
            skipped += 1;
            continue;
        }
        let own = decks.and_then(|place| row.get(place)).map(|title| trim(title)).filter(|title| !title.is_empty());
        let common = || notes.get("deck").map(|title| trim(title)).filter(|title| !title.is_empty());
        let title = own.or_else(common).unwrap_or(file_title);
        let place = *places.entry(title.to_owned()).or_insert_with(|| {
            grouped.push((title.to_owned(), Vec::new()));
            grouped.len() - 1
        });
        grouped[place].1.append(&mut cards);
    }
    if grouped.is_empty() {
        return Err("No cards with both a front and back were found.".into());
    }
    let decks: Vec<_> = grouped
        .into_iter()
        .map(|(title, cards)| {
            let number = checksum(&title);
            let topic = title.rsplit("::").next().filter(|topic| !topic.is_empty()).unwrap_or(&title);
            let mut name = format!("anki-{}", slug(&title));
            if title != file_title {
                name = format!("{name}-{number}");
            }
            let mut deck = Deck::new(&format!("anki-text-deck-{number}"), topic, &name, &title, cards, now);
            deck.description = Some(format!("Imported from {file}"));
            deck
        })
        .collect();
    let were = if skipped == 1 { " was" } else { "s were" };
    let warning = (skipped > 0).then(|| format!("{skipped} row{were} skipped because a front or back has no text."));
    let card_count = decks.iter().map(|deck| deck.cards.len()).sum();
    let warnings = warning.into_iter().collect();
    Ok(Import { decks, card_count, media_count: 0, warnings, collection_format: "text".into() })
}

/// All cards as text that Anki reads: its first lines say where the tags and the decks are. A line with `#` is a note
/// to Anki, and names the columns in a spreadsheet.
pub fn to_text(decks: &[Deck]) -> String {
    let cell = |text: &str| {
        if !text.starts_with('#') && !text.contains(['"', '\t', '\r', '\n']) {
            return text.to_owned();
        }
        format!("\"{}\"", text.replace("\r\n", "\n").replace('\r', "\n").replace('"', "\"\""))
    };
    let notes = ["#separator:tab", "#html:false", "#tags column:3", "#deck column:4", "#Front\tBack\tTags\tDeck"];
    let mut lines = notes.map(str::to_owned).to_vec();
    for deck in decks {
        for card in &deck.cards {
            let tags = card.tags.as_deref().unwrap_or_default().join(" ");
            lines.push([&card.front, &card.back, &tags, &deck.title].map(|text| cell(text)).join("\t"));
        }
    }
    lines.join("\n")
}

/// Anki reads its fields as HTML.
fn to_html(text: &str) -> String {
    let text = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    text.replace("\r\n", "\n").replace('\n', "<br>")
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Merge {
    pub deck: Deck,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
}

/// When a schedule was last set by a review. An imported one only says when the card is due again; a card never
/// studied has none. A suspended card comes before all of these: it takes nothing from a card that is asked for, and is
/// asked for again when Anki says so.
fn scheduled_at(srs: &Schedule) -> f64 {
    match srs.last_reviewed_at {
        _ if srs.due_at >= NEVER_DUE => -1.0,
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

/// A note and its card, as they stand in the tables of a collection.
#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    pub note_id: i64,
    pub guid: String,
    pub card_id: i64,
    pub deck_id: i64,
    pub changed_seconds: i64,
    /// With a space around, so that Anki finds each of them.
    pub tags: String,
    pub front: String,
    pub fields: String,
    pub checksum: i64,
    /// 0 for a card that was never answered, and 2 for one that returns.
    pub kind: i64,
    /// The same, or -1 for a card that is suspended.
    pub queue: i64,
    pub due: i64,
    pub interval_days: i64,
    pub factor: i64,
    pub reps: i64,
    pub lapses: i64,
}

/// What goes into the database of a package.
#[derive(Debug, Clone, PartialEq)]
pub struct Collection {
    pub created_seconds: i64,
    pub model_id: i64,
    pub models: Value,
    pub decks: Value,
    pub options: Value,
    pub settings: Value,
    pub notes: Vec<Note>,
}

fn is_usable(id: &i64) -> bool {
    (1..=MAX_SAFE).contains(id)
}

/// The number that a thing had in Anki, or one that it always gets again.
fn stable_id(name: &str, kind: &str, source: Option<i64>, used: &mut HashSet<i64>) -> i64 {
    if let Some(source) = source.filter(is_usable).filter(|id| !used.contains(id)) {
        used.insert(source);
        return source;
    }
    let imported = name.strip_prefix("anki-").and_then(|name| name.strip_prefix(kind)?.strip_prefix('-'));
    let imported = imported.filter(|_| kind != "note").filter(|id| id.bytes().all(|byte| byte.is_ascii_digit()));
    let mut id = match imported.filter(|id| !id.is_empty()) {
        Some(id) => {
            id.parse().ok().filter(is_usable).unwrap_or_else(|| OWN_IDS + checksum(&format!("{kind}:fallback:{name}")))
        }
        None => OWN_IDS + checksum(&format!("{kind}:{name}")),
    };
    while !used.insert(id) {
        id += 1;
    }
    id
}

/// Makes a collection that Anki opens. Every card becomes a note with a front and a back, and keeps its dates.
/// `minutes_west` is how far the learner's clock is behind UTC, as JavaScript says it.
pub fn collection(decks: &[Deck], now: i64, minutes_west: i64) -> Result<Collection, String> {
    let total: usize = decks.iter().map(|deck| deck.cards.len()).sum();
    if total == 0 {
        return Err("There are no flashcards to export.".into());
    }
    if total > MAX_CARDS {
        return Err(format!("Anki exports are limited to {} cards.", thousands(MAX_CARDS)));
    }
    let seconds = now.div_euclid(1000);
    let day_start = DAY_START + minutes_west * 60_000;
    let day_of = |moment: i64| (moment - day_start).div_euclid(MILLIS_PER_DAY);
    let today = day_of(now);
    let created_seconds = (today * MILLIS_PER_DAY + day_start) / 1000;
    let model_id = OWN_IDS + checksum("keating-basic-model");
    let (mut deck_ids, mut card_ids, mut note_ids) = (HashSet::new(), HashSet::new(), HashSet::new());
    let mut named = Map::new();
    let mut ids = Vec::new();
    for deck in decks {
        let source = deck.rest.get("anki").and_then(|anki| anki["deckId"].as_i64());
        let id = stable_id(&deck.id, "deck", source, &mut deck_ids);
        ids.push(id);
        named.insert(
            id.to_string(),
            json!({ "id": id, "name": deck.title, "mod": seconds, "usn": -1, "desc": "Exported from Keating", "dyn": 0,
                "collapsed": false, "browserCollapsed": false, "conf": 1, "extendNew": 0, "extendRev": 0,
                "newToday": [0, 0], "revToday": [0, 0], "lrnToday": [0, 0], "timeToday": [0, 0] }),
        );
    }
    let mut guids = HashSet::new();
    let mut notes = Vec::with_capacity(total);
    for (deck, deck_id) in decks.iter().zip(ids) {
        for card in &deck.cards {
            let anki = card.rest.get("anki");
            let source = |field: &str| anki.and_then(|anki| anki[field].as_i64());
            // Anki takes two notes with one guid for the same note. An imported note can have more than one card.
            let guid = anki.and_then(|anki| anki["noteGuid"].as_str()).filter(|guid| !guid.is_empty());
            let guid = guid.filter(|guid| !guids.contains(*guid));
            let guid = guid.map_or_else(|| format!("keating-{}", card.id), str::to_owned);
            guids.insert(guid.clone());
            let tags = card.tags.as_deref().filter(|tags| !tags.is_empty());
            let kind = if card.srs.reps == 0 { 0 } else { 2 };
            let is_suspended = card.srs.due_at >= NEVER_DUE;
            let changed = if card.updated_at == 0 { now } else { card.updated_at };
            notes.push(Note {
                note_id: stable_id(&card.id, "note", source("noteId"), &mut note_ids),
                guid,
                card_id: stable_id(&card.id, "card", source("cardId"), &mut card_ids),
                deck_id,
                changed_seconds: changed.div_euclid(1000),
                tags: tags.map_or_else(String::new, |tags| format!(" {} ", tags.join(" "))),
                front: card.front.clone(),
                fields: format!("{}{SEPARATOR}{}", to_html(&card.front), to_html(&card.back)),
                checksum: checksum(&card.front),
                kind,
                queue: if is_suspended { SUSPENDED } else { kind },
                due: match kind {
                    0 => notes.len() as i64,
                    _ if is_suspended => 0,
                    _ => day_of(card.srs.due_at) - today,
                },
                interval_days: round(card.srs.interval_days).max(0.0) as i64,
                factor: round(card.srs.ease * 1000.0).max(1300.0) as i64,
                reps: card.srs.reps.max(0),
                lapses: card.srs.lapses.max(0),
            });
        }
    }
    let field = |name: &str, place: usize| {
        json!({ "name": name, "ord": place, "sticky": false, "rtl": false, "font": "Arial", "size": 20,
            "description": "", "plainText": false, "collapsed": false, "excludeFromSearch": false })
    };
    let model = json!({
        "id": model_id, "name": MODEL, "type": 0, "mod": seconds, "usn": -1, "sortf": 0, "did": null,
        "tmpls": [{ "name": "Card 1", "ord": 0, "qfmt": "{{Front}}", "afmt": "{{FrontSide}}<hr id=answer>{{Back}}",
            "bqfmt": "", "bafmt": "", "did": null }],
        "flds": [field("Front", 0), field("Back", 1)],
        "css": ".card { font-family: Arial; font-size: 20px; text-align: left; white-space: pre-wrap; color: black; background-color: white; }",
        "latexPre": "", "latexPost": "", "latexsvg": false, "req": [[0, "all", [0]]],
    });
    // Anki's own choices for a new deck. Its import wants all of them.
    let options = json!({ "1": { "id": 1, "name": "Default", "mod": seconds, "usn": -1, "maxTaken": 60,
        "autoplay": true, "timer": 0, "replayq": true, "dyn": false,
        "new": { "bury": false, "delays": [1, 10], "initialFactor": 2500, "ints": [1, 4, 0], "order": 1, "perDay": 20 },
        "rev": { "bury": false, "ease4": 1.3, "ivlFct": 1, "maxIvl": 36500, "perDay": 200, "hardFactor": 1.2 },
        "lapse": { "delays": [10], "leechAction": 1, "leechFails": 8, "minInt": 1, "mult": 0 } } });
    let settings = json!({ "schedVer": 2, "sched2021": true, "creationOffset": minutes_west });
    let mut models = Map::new();
    models.insert(model_id.to_string(), model);
    Ok(Collection { created_seconds, model_id, models: models.into(), decks: named.into(), options, settings, notes })
}
