//! A collection for Anki: every card becomes a note with a front and a back.

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use super::{super::cards::Deck, MAX_CARDS, MILLIS_PER_DAY, SEPARATOR, SUSPENDED, checksum, thousands};
use crate::number::round;

const MODEL: &str = "Keating Basic";
/// A day in Anki begins at four in the morning by the learner's clock.
const DAY_START: i64 = 4 * 3_600_000;
/// Where the numbers begin that Keating gives to its own decks, notes and cards.
const OWN_IDS: i64 = 1_000_000_000_000;
/// JavaScript counts exactly up to here.
const MAX_SAFE: i64 = 9_007_199_254_740_991;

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
    /// 0 for a new card, and 2 for one that was reviewed.
    pub kind: i64,
    pub queue: i64,
    /// The place of a new card among the others, or a day, counted from the one on which this was written.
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
    pub settings: Value,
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

/// Anki reads its fields as HTML.
fn text_to_html(text: &str) -> String {
    let text = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    text.replace("\r\n", "\n").replace('\n', "<br>")
}

/// Makes a collection that Anki opens. Every card is due on its day. `minutes_west` says how far the learner's clock is
/// behind the one of Greenwich.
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
    let day = |moment: i64| (moment - day_start).div_euclid(MILLIS_PER_DAY);
    let today = day(now);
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
    let mut notes = Vec::with_capacity(total);
    // Anki takes two notes with one guid for the same note. An imported note can have more than one card.
    let mut guids = HashSet::new();
    for (deck, deck_id) in decks.iter().zip(ids) {
        for card in &deck.cards {
            let anki = card.rest.get("anki");
            let source = |field: &str| anki.and_then(|anki| anki[field].as_i64());
            let guid = anki.and_then(|anki| anki["noteGuid"].as_str()).filter(|guid| !guid.is_empty());
            let guid = guid.filter(|guid| !guids.contains(*guid));
            let guid = guid.map_or_else(|| format!("keating-{}", card.id), str::to_owned);
            guids.insert(guid.clone());
            let tags = card.tags.as_deref().filter(|tags| !tags.is_empty());
            let kind = if card.srs.reps == 0 { 0 } else { 2 };
            let changed = if card.updated_at == 0 { now } else { card.updated_at };
            notes.push(Note {
                note_id: stable_id(&card.id, "note", source("noteId"), &mut note_ids),
                guid,
                card_id: stable_id(&card.id, "card", source("cardId"), &mut card_ids),
                deck_id,
                changed_seconds: changed.div_euclid(1000),
                tags: tags.map_or_else(String::new, |tags| format!(" {} ", tags.join(" "))),
                front: card.front.clone(),
                fields: format!("{}{SEPARATOR}{}", text_to_html(&card.front), text_to_html(&card.back)),
                checksum: checksum(&card.front),
                kind,
                queue: if card.srs.is_paused() { SUSPENDED } else { kind },
                due: match kind {
                    0 => notes.len() as i64,
                    _ if card.srs.is_paused() => 0,
                    _ => day(card.srs.due_at) - today,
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
    Ok(Collection { created_seconds, settings, model_id, models: models.into(), decks: named.into(), options, notes })
}
