//! Decks from Anki and for Anki. The rules of `web/src/keating/anki-package.ts`:
//! what a note says as plain text, when its card is due, and how a deck that
//! arrives a second time joins the one that is here. The package itself, a
//! database in a zip archive, is read and written where the file is.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unicode_normalization::UnicodeNormalization as _;

use super::cards::{Card, Deck, Schedule, Sides};
use crate::{
    number::round,
    text::{cut, trim},
};

/// Between the fields of a note.
pub const SEPARATOR: char = '\u{1f}';
pub const MAX_CARDS: usize = 50_000;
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
    pub did: i64,
    #[serde(rename = "type")]
    pub kind: i64,
    pub queue: i64,
    pub due: i64,
    pub ivl: i64,
    pub factor: i64,
    pub reps: i64,
    pub lapses: i64,
    pub note_id: i64,
    pub guid: String,
    pub tags: String,
    pub flds: String,
    pub note_mod: i64,
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is right")
}

/// The text of a field. Pictures become their description, sounds go, and nothing in it runs.
pub fn html_to_text(html: &str) -> String {
    static SOUND: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\[sound:[^\]]+\]"));
    static PICTURE: LazyLock<Regex> =
        LazyLock::new(|| pattern(r#"(?i)<img\b[^>]*\balt=(?:"([^"]*)"|'([^']*)')[^>]*>"#));
    static BREAK: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)<(?:br|hr)\s*/?>|</(?:div|p|li|tr|h[1-6])>"));
    static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"<[^>]+>"));
    static TRAILING: LazyLock<Regex> = LazyLock::new(|| pattern(r"[ \t]+\n"));
    static GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"\n{3,}"));
    let text = SOUND.replace_all(html, "");
    let text = PICTURE.replace_all(&text, |found: &Captures<'_>| {
        let described = found.get(1).or_else(|| found.get(2));
        described.map(|words| words.as_str().to_owned()).unwrap_or_default()
    });
    let text = BREAK.replace_all(&text, "\n");
    let text = TAG.replace_all(&text, "");
    let text = html_escape::decode_html_entities(&text).replace('\r', "");
    let text = TRAILING.replace_all(&text, "\n");
    trim(&GAP.replace_all(&text, "\n\n")).to_owned()
}

/// Front and back of a card. A gap in a sentence is empty on the front, or holds its hint.
fn sides(fields: &str) -> (String, String) {
    static GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\{\{c\d+::(.*?)(?:::(.*?))?\}\}"));
    static HAS_GAP: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)\{\{c\d+::"));
    let mut fields = fields.split(SEPARATOR);
    let first = fields.next().unwrap_or_default();
    let rest: Vec<_> = fields.map(html_to_text).filter(|text| !text.is_empty()).collect();
    let rest = rest.join("\n\n");
    if !HAS_GAP.is_match(first) {
        return (html_to_text(first), rest);
    }
    let front = GAP.replace_all(first, |found: &Captures<'_>| {
        let hint = found.get(2).map(|hint| hint.as_str()).filter(|hint| !hint.is_empty());
        hint.map_or("[…]".to_owned(), |hint| format!("[{hint}]"))
    });
    let back = html_to_text(&GAP.replace_all(first, |found: &Captures<'_>| found[1].to_owned()));
    (html_to_text(&front), if rest.is_empty() { back } else { format!("{back}\n\n{rest}") })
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
    let days = |days: i64| days.max(0).saturating_mul(MILLIS_PER_DAY);
    let due_at = match row.queue {
        1 | 3 => Some(row.due.saturating_mul(1000)).filter(|due| *due > 0),
        queue if queue == 2 || row.kind == 2 => {
            let due = created_seconds.saturating_mul(1000).saturating_add(days(row.due));
            Some(if due > 0 { due } else { now.saturating_add(days(row.ivl)) })
        }
        _ => None,
    };
    let mut srs = Schedule::new(due_at.unwrap_or(now));
    srs.ease = if row.factor >= 1300 { row.factor as f64 / 1000.0 } else { 2.5 };
    (srs.interval_days, srs.reps, srs.lapses) = (row.ivl.max(0) as f64, row.reps.max(0), row.lapses.max(0));
    srs
}

fn with(rest: &[(&str, Value)]) -> Map<String, Value> {
    rest.iter().map(|(name, value)| ((*name).to_owned(), value.clone())).collect()
}

/// The decks of a collection. `created_seconds` is when the collection was made, and `names` is its list of decks.
/// The rows come in the order of their decks.
pub fn decks_of(
    rows: &[Row],
    created_seconds: i64,
    names: &Value,
    media_count: usize,
    format: &str,
    now: i64,
) -> Import {
    let mut decks: Vec<(i64, Vec<Card>)> = Vec::new();
    let mut skipped = 0;
    for row in rows {
        let (front, back) = sides(&row.flds);
        if front.is_empty() || back.is_empty() {
            skipped += 1;
            continue;
        }
        let made = if row.note_mod > 0 { row.note_mod.saturating_mul(1000) } else { now };
        let tags = Some(row.tags.split_whitespace().map(str::to_owned).collect());
        let mut card = Card::new(&format!("anki-card-{}", row.card_id), Sides { front, back, tags }, made);
        card.srs = schedule(row, created_seconds, now);
        let source = json!({ "noteGuid": row.guid, "noteId": row.note_id, "cardId": row.card_id, "deckId": row.did });
        card.rest = with(&[("anki", source)]);
        match decks.iter_mut().find(|(deck, _)| *deck == row.did) {
            Some((_, cards)) => cards.push(card),
            None => decks.push((row.did, vec![card])),
        }
    }
    let mut warnings = Vec::new();
    if skipped > 0 {
        let were = if skipped == 1 { " was" } else { "s were" };
        warnings.push(format!("{} card{were} skipped because a front or back was empty.", thousands(skipped)));
    }
    if media_count > 0 || format == "collection.anki21b" {
        warnings.push(
            "Card media and template styling were not imported; Keating keeps the review text safe and local.".into(),
        );
    }
    let decks: Vec<_> = decks.into_iter().map(|(id, cards)| deck_of(id, cards, names, now)).collect();
    let card_count = decks.iter().map(|deck| deck.cards.len()).sum();
    Import { decks, card_count, media_count, warnings, collection_format: format.to_owned() }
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
            '"' => is_quoted = !is_quoted,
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

/// A text that Anki or a spreadsheet wrote: a front, a back and tags on each line.
pub fn parse_text(text: &str, file: &str, now: i64) -> Result<Import, String> {
    let delimiter = if file.to_lowercase().ends_with(".csv") { ',' } else { '\t' };
    let rows = table(text.strip_prefix('\u{feff}').unwrap_or(text), delimiter);
    let Some(first) = rows.first() else { return Err("This text export has no cards.".into()) };
    let header: Vec<_> = first.iter().map(|cell| trim(cell).to_lowercase()).collect();
    let place = |name: &str| header.iter().position(|cell| cell == name);
    let (columns, rows) = match (place("front"), place("back")) {
        (Some(front), Some(back)) => ([Some(front), Some(back), place("tags")], &rows[1..]),
        _ => ([Some(0), Some(1), Some(2)], &rows[..]),
    };
    let mut cards = Vec::new();
    for (index, row) in rows.iter().take(MAX_CARDS).enumerate() {
        let cell = |column: usize| columns[column].and_then(|place| row.get(place)).map_or("", String::as_str);
        let (front, back) = (html_to_text(cell(0)), html_to_text(cell(1)));
        if front.is_empty() || back.is_empty() {
            continue;
        }
        let id = format!("anki-text-{}", checksum(&format!("{front}\n{back}")));
        let tags = cell(2).split([' ', ',']).filter(|tag| !tag.is_empty()).map(str::to_owned).collect();
        let mut card = Card::new(&id, Sides { front, back, tags: Some(tags) }, now + index as i64);
        card.srs = Schedule::new(now);
        cards.push(card);
    }
    if cards.is_empty() {
        return Err("No cards with both a front and back were found.".into());
    }
    let ending = [".csv", ".tsv", ".txt"].iter().any(|ending| file.to_lowercase().ends_with(ending));
    let title = trim(if ending { &file[..file.len() - 4] } else { file });
    let title = if title.is_empty() { "Imported cards" } else { title };
    let (skipped, card_count) = (rows.len() - cards.len(), cards.len());
    let id = format!("anki-text-deck-{}", checksum(title));
    let mut deck = Deck::new(&id, title, &format!("anki-{}", slug(title)), title, cards, now);
    deck.description = Some(format!("Imported from {file}"));
    let were = if skipped == 1 { " was" } else { "s were" };
    let warnings = (skipped > 0)
        .then(|| format!("{skipped} row{were} skipped because a front or back was empty."))
        .into_iter()
        .collect();
    Ok(Import { decks: vec![deck], card_count, media_count: 0, warnings, collection_format: "text".into() })
}

/// All cards as lines with tabs, for Anki or a spreadsheet.
pub fn to_text(decks: &[Deck]) -> String {
    let cell = |text: &str| text.replace('\t', " ").replace("\r\n", "\n").replace('\n', "<br>");
    let mut lines = vec!["Front\tBack\tTags\tDeck".to_owned()];
    for deck in decks {
        for card in &deck.cards {
            let tags = card.tags.as_deref().unwrap_or_default().join(" ");
            lines.push([&card.front, &card.back, &tags, &deck.title].map(|text| cell(text)).join("\t"));
        }
    }
    lines.join("\n")
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Merge {
    pub deck: Deck,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
}

/// When a schedule was last set by a review. An imported one only says when the card is due again; a card never
/// studied has none.
fn scheduled_at(srs: &Schedule) -> f64 {
    match srs.last_reviewed_at {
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
    pub is_new: bool,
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
pub fn collection(decks: &[Deck], now: i64) -> Result<Collection, String> {
    let total: usize = decks.iter().map(|deck| deck.cards.len()).sum();
    if total == 0 {
        return Err("There are no flashcards to export.".into());
    }
    if total > MAX_CARDS {
        return Err(format!("Anki exports are limited to {} cards.", thousands(MAX_CARDS)));
    }
    let seconds = now.div_euclid(1000);
    let created_seconds = seconds.div_euclid(86_400) * 86_400;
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
                "collapsed": false, "browserCollapsed": false, "conf": 1, "extendNew": 0, "extendRev": 0 }),
        );
    }
    let mut notes = Vec::with_capacity(total);
    for (deck, deck_id) in decks.iter().zip(ids) {
        for card in &deck.cards {
            let anki = card.rest.get("anki");
            let source = |field: &str| anki.and_then(|anki| anki[field].as_i64());
            let guid = anki.and_then(|anki| anki["noteGuid"].as_str()).filter(|guid| !guid.is_empty());
            let tags = card.tags.as_deref().filter(|tags| !tags.is_empty());
            let is_new = card.srs.reps == 0;
            let days = (card.srs.due_at - created_seconds * 1000) as f64 / MILLIS_PER_DAY as f64;
            let changed = if card.updated_at == 0 { now } else { card.updated_at };
            notes.push(Note {
                note_id: stable_id(&card.id, "note", source("noteId"), &mut note_ids),
                guid: guid.map_or_else(|| format!("keating-{}", card.id), str::to_owned),
                card_id: stable_id(&card.id, "card", source("cardId"), &mut card_ids),
                deck_id,
                changed_seconds: changed.div_euclid(1000),
                tags: tags.map_or_else(String::new, |tags| format!(" {} ", tags.join(" "))),
                front: card.front.clone(),
                fields: format!("{}{SEPARATOR}{}", card.front, card.back),
                checksum: checksum(&card.front),
                is_new,
                due: if is_new { notes.len() as i64 } else { round(days).max(0.0) as i64 },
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
        "css": ".card { font-family: Arial; font-size: 20px; text-align: left; color: black; background-color: white; }",
        "latexPre": "", "latexPost": "", "latexsvg": false, "req": [[0, "all", [0]]],
    });
    let options = json!({ "1": { "id": 1, "name": "Default", "mod": seconds, "usn": -1, "maxTaken": 60,
        "autoplay": true, "timer": 0, "replayq": true, "dyn": false } });
    let mut models = Map::new();
    models.insert(model_id.to_string(), model);
    Ok(Collection { created_seconds, model_id, models: models.into(), decks: named.into(), options, notes })
}
