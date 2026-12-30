//! Anki packages: a database in a zip archive. What is in them, and what goes
//! into them, says `keating_contracts::learning::anki`. A package can come from
//! a stranger, so it is read in memory, up to a size, and nothing in it runs.

use std::{
    collections::HashMap,
    io::{Cursor, Read, Write as _},
};

use keating_contracts::learning::{
    anki::{self, Import, MAX_CARDS, NoteType, Row, Source},
    cards::Deck,
};
use keating_core::failure::{Failure, Result, told};
use rusqlite::{Connection, params, types::ValueRef};
use serde_json::{Value, json};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

pub const MAX_PACKAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_COLLECTION_BYTES: u64 = 256 * 1024 * 1024;
const MAX_MEDIA_INDEX_BYTES: u64 = 4 * 1024 * 1024;
/// The databases that Anki puts into a package. A new Anki adds the older ones only to say that it is newer.
const MODERN: &str = "collection.anki21b";
const COLLECTIONS: [&str; 3] = [MODERN, "collection.anki21", "collection.anki2"];
const SECONDS_PER_DAY: i64 = 86_400;

/// Reads the decks and cards of a package. Its pictures and sounds are only counted.
pub fn read(package: &[u8], now: i64) -> Result<Import> {
    if package.is_empty() {
        return Err(told("This Anki package is empty."));
    }
    if package.len() as u64 > MAX_PACKAGE_BYTES {
        return Err(told("This Anki package is larger than the 128 MB import limit."));
    }
    let mut archive = ZipArchive::new(Cursor::new(package))
        .map_err(|_| told("This file is not an Anki package. Export it from Anki again, as an .apkg file."))?;
    let name = COLLECTIONS.into_iter().find(|name| archive.index_for_name(name).is_some());
    let name = name.ok_or_else(|| told("No Anki collection database was found in this package."))?;
    let too_large = || told("The Anki collection is too large to import safely.");
    let mut collection = take(&mut archive, name, MAX_COLLECTION_BYTES)?.ok_or_else(too_large)?;
    if name == MODERN {
        let unpacked = ruzstd::decoding::StreamingDecoder::new(Cursor::new(collection)).map_err(|_| broken())?;
        collection = up_to(unpacked, MAX_COLLECTION_BYTES)?.ok_or_else(too_large)?;
    }
    let media = match archive.index_for_name("media") {
        Some(_) => take(&mut archive, "media", MAX_MEDIA_INDEX_BYTES)?.unwrap_or_default(),
        None => Vec::new(),
    };
    let media = serde_json::from_slice::<Value>(&media).ok().and_then(|media| Some(media.as_object()?.len()));
    rows(collection, media.unwrap_or_default(), name, now)
}

fn broken() -> Failure {
    told("The Anki collection in this package is damaged. Export it from Anki again, then import the new file.")
}

/// A file of the archive, or nothing when it is larger than `limit`.
fn take(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    up_to(archive.by_name(name).map_err(|_| broken())?, limit)
}

fn up_to(from: impl Read, limit: u64) -> Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    from.take(limit + 1).read_to_end(&mut bytes).map_err(|_| broken())?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

fn rows(mut collection: Vec<u8>, media_count: usize, format: &str, now: i64) -> Result<Import> {
    // A database that was written with a log beside it says so here, and without that log SQLite does not open it.
    if let Some(versions) = collection.get_mut(18..20).filter(|versions| *versions == [2, 2]) {
        versions.fill(1);
    }
    let damaged = |_: rusqlite::Error| broken();
    let mut database = Connection::open_in_memory().map_err(damaged)?;
    let size = collection.len();
    database.deserialize_read_exact("main", Cursor::new(collection), size, true).map_err(damaged)?;
    // Nothing that a stranger wrote into the plan of the database is called.
    database.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;").map_err(damaged)?;
    // Anki has its own way to compare names, and SQLite does not look into tables that use it without knowing it.
    let unicase = |left: &str, right: &str| left.to_lowercase().cmp(&right.to_lowercase());
    database.create_collation("unicase", unicase).map_err(damaged)?;
    let has = |table: &str| {
        database.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?", [table], |row| {
            Ok(row.get::<_, i64>(0)? > 0)
        })
    };
    for table in ["col", "notes", "cards"] {
        if !has(table).map_err(damaged)? {
            return Err(told("This package does not contain a compatible Anki collection."));
        }
    }
    let (created_seconds, decks, models) = database
        .query_row("SELECT crt, decks, models FROM col LIMIT 1", [], |row| {
            Ok((number(row.get_ref(0)?), text(row.get_ref(1)?), text(row.get_ref(2)?)))
        })
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => told("The Anki collection metadata is missing."),
            _ => broken(),
        })?;
    let today = now.div_euclid(1000).div_euclid(SECONDS_PER_DAY) * SECONDS_PER_DAY;
    // Anki kept the decks and the kinds of notes as JSON in one cell each, and now keeps them in tables of their own.
    let decks = match has("decks").map_err(damaged)? {
        true => names_of(&database).map_err(damaged)?,
        false => serde_json::from_str(&decks).unwrap_or_default(),
    };
    let note_types = match has("fields").and_then(|fields| Ok(fields && has("templates")?)).map_err(damaged)? {
        true => kinds_in_tables(&database).map_err(damaged)?,
        false => kinds_in_json(&models),
    };
    let mut statement = database
        .prepare(
            "SELECT c.id, c.did, c.odid, c.odue, c.ord, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses,
                    n.id, n.mid, n.guid, n.tags, n.flds, n.mod
             FROM cards c JOIN notes n ON n.id = c.nid ORDER BY c.did, c.id LIMIT ?",
        )
        .map_err(damaged)?;
    let rows = statement
        .query_map([MAX_CARDS as i64 + 1], |row| {
            let whole = |column| Ok::<_, rusqlite::Error>(number(row.get_ref(column)?).unwrap_or_default());
            let words = |column| Ok::<_, rusqlite::Error>(text(row.get_ref(column)?));
            Ok(Row {
                card_id: whole(0)?,
                did: whole(1)?,
                odid: whole(2)?,
                odue: whole(3)?,
                ord: whole(4)?,
                kind: whole(5)?,
                queue: whole(6)?,
                due: whole(7)?,
                ivl: whole(8)?,
                factor: whole(9)?,
                reps: whole(10)?,
                lapses: whole(11)?,
                note_id: whole(12)?,
                mid: whole(13)?,
                guid: words(14)?,
                tags: words(15)?,
                flds: words(16)?,
                note_mod: whole(17)?,
            })
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(damaged)?;
    if rows.len() > MAX_CARDS {
        return Err(told("This package has more than 50,000 cards, above Keating's import limit."));
    }
    let created_seconds = created_seconds.unwrap_or(today);
    anki::decks_of(&rows, &Source { created_seconds, decks, note_types, media_count, format }, now).map_err(told)
}

fn names_of(database: &Connection) -> rusqlite::Result<Value> {
    let mut statement = database.prepare("SELECT id, name FROM decks")?;
    let names = statement.query_map([], |row| {
        let name = text(row.get_ref(1)?).replace(anki::SEPARATOR, "::");
        Ok((number(row.get_ref(0)?).unwrap_or_default().to_string(), json!({ "name": name })))
    })?;
    names.collect::<rusqlite::Result<serde_json::Map<_, _>>>().map(Value::Object)
}

/// The names of the fields, and the question and the answer of each template.
type Kind = (Vec<String>, Vec<(String, String)>);

fn kinds_in_tables(database: &Connection) -> rusqlite::Result<HashMap<i64, NoteType>> {
    let mut kinds: HashMap<i64, Kind> = HashMap::new();
    let mut fields = database.prepare("SELECT ntid, name FROM fields ORDER BY ntid, ord")?;
    let mut rows = fields.query([])?;
    while let Some(row) = rows.next()? {
        let kind = kinds.entry(number(row.get_ref(0)?).unwrap_or_default()).or_default();
        kind.0.push(text(row.get_ref(1)?));
    }
    let mut templates = database.prepare("SELECT ntid, config FROM templates ORDER BY ntid, ord")?;
    let mut rows = templates.query([])?;
    while let Some(row) = rows.next()? {
        let kind = kinds.entry(number(row.get_ref(0)?).unwrap_or_default()).or_default();
        let config = match row.get_ref(1)? {
            ValueRef::Blob(config) => config,
            _ => &[],
        };
        kind.1.push(template_texts(config));
    }
    Ok(kinds.into_iter().map(|(id, (fields, templates))| (id, NoteType::new(fields, &templates))).collect())
}

/// The question and the answer of a template, which are the first two texts of a protobuf message.
fn template_texts(message: &[u8]) -> (String, String) {
    let (mut question, mut answer, mut rest) = (String::new(), String::new(), message);
    while let Some((tag @ (0x0a | 0x12), after)) = rest.split_first() {
        let size = after.iter().take(5).position(|byte| *byte < 0x80).map_or(after.len().min(5), |end| end + 1);
        let (size, after) = after.split_at(size);
        let length = size.iter().rev().fold(0_usize, |length, byte| length << 7 | usize::from(byte & 0x7f));
        let (words, after) = after.split_at(length.min(after.len()));
        let side = if *tag == 0x0a { &mut question } else { &mut answer };
        *side = String::from_utf8_lossy(words).into_owned();
        rest = after;
    }
    (question, answer)
}

fn kinds_in_json(models: &str) -> HashMap<i64, NoteType> {
    let models: Value = serde_json::from_str(models).unwrap_or_default();
    let in_order = |list: &Value| {
        let mut list = list.as_array().cloned().unwrap_or_default();
        list.sort_by(|left, right| {
            let place = |part: &Value| part["ord"].as_f64().unwrap_or_default();
            place(left).total_cmp(&place(right))
        });
        list
    };
    let said = |part: &Value, name: &str| part[name].as_str().unwrap_or_default().to_owned();
    let kinds = models.as_object().into_iter().flatten().filter_map(|(id, model)| {
        let fields = in_order(&model["flds"]).iter().map(|field| said(field, "name")).collect();
        let templates = in_order(&model["tmpls"]);
        let templates: Vec<_> = templates.iter().map(|part| (said(part, "qfmt"), said(part, "afmt"))).collect();
        Some((id.parse().ok()?, NoteType::new(fields, &templates)))
    });
    kinds.collect()
}

fn number(value: ValueRef<'_>) -> Option<i64> {
    match value {
        ValueRef::Integer(number) => Some(number),
        ValueRef::Real(number) => Some(number as i64),
        _ => None,
    }
}

fn text(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Text(text) => String::from_utf8_lossy(text).into_owned(),
        _ => String::new(),
    }
}

const TABLES: &str = "
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn ON notes (usn); CREATE INDEX ix_cards_usn ON cards (usn); CREATE INDEX ix_cards_nid ON cards (nid); CREATE INDEX ix_cards_sched ON cards (did, queue, due); CREATE INDEX ix_revlog_cid ON revlog (cid); CREATE INDEX ix_notes_csum ON notes (csum);
";

/// Writes all cards into a package that Anki opens. `minutes_west` is for the learner's clock, see `anki::collection`.
pub fn write(decks: &[Deck], now: i64, minutes_west: i64) -> Result<Vec<u8>> {
    let collection = anki::collection(decks, now, minutes_west).map_err(told)?;
    let database = database(&collection, now).map_err(Failure::hidden)?;
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, bytes) in [("collection.anki21", database.as_slice()), ("media", b"{}")] {
        archive.start_file(name, options).map_err(Failure::hidden)?;
        archive.write_all(bytes).map_err(Failure::hidden)?;
    }
    Ok(archive.finish().map_err(Failure::hidden)?.into_inner())
}

fn database(collection: &anki::Collection, now: i64) -> rusqlite::Result<Vec<u8>> {
    let mut database = Connection::open_in_memory()?;
    database.execute_batch(TABLES)?;
    let anki::Collection { created_seconds, settings, model_id, models, decks, options, notes } = collection;
    let [settings, models, decks, options] = [settings, models, decks, options].map(Value::to_string);
    let writing = database.transaction()?;
    // Anki brings a file of version 11 up to date itself. A newer version would need tables that are not here.
    writing.execute(
        "INSERT INTO col VALUES (1, ?1, ?2, ?2, 11, 0, -1, 0, ?3, ?4, ?5, ?6, '{}')",
        params![created_seconds, now, settings, models, decks, options],
    )?;
    {
        let mut note_rows = writing.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')")?;
        let mut card_rows =
            writing.prepare("INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, '')")?;
        for note in notes {
            let anki::Note { note_id, card_id, deck_id, changed_seconds, .. } = note;
            let text = params![
                note_id,
                note.guid,
                model_id,
                changed_seconds,
                note.tags,
                note.fields,
                note.front,
                note.checksum
            ];
            note_rows.execute(text)?;
            let state = [note.kind, note.queue, note.due, note.interval_days, note.factor, note.reps, note.lapses];
            let [kind, queue, due, days, ease, reps, lapses] = state;
            let card = [*card_id, *note_id, *deck_id, *changed_seconds, kind, queue, due, days, ease, reps, lapses];
            card_rows.execute(card)?;
        }
    }
    writing.commit()?;
    Ok(database.serialize("main")?.to_vec())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use keating_contracts::learning::cards::Deck;
    use serde_json::json;

    use super::{read, write};

    const NOW: i64 = 1_787_616_000_000;
    /// One small collection, as Anki 26.11 writes it, and as it writes it for old versions.
    const CURRENT: &[u8] = include_bytes!("../../../../../web/src/test/fixtures/anki/current.apkg");
    const OLDER: &[u8] = include_bytes!("../../../../../web/src/test/fixtures/anki/older.apkg");

    #[test]
    fn packages_say_the_same_as_on_the_web() {
        let expected: serde_json::Value = serde_json::from_str(include_str!("../tests/files/packages.json")).unwrap();
        let web = include_bytes!("../tests/files/web.apkg").as_slice();
        let files = [("web.apkg", web), ("current.apkg", CURRENT), ("older.apkg", OLDER)];
        for (name, file) in files {
            assert_eq!(json!(read(file, NOW).unwrap()), expected[name], "{name}");
        }
    }

    #[test]
    fn a_written_package_keeps_every_card_and_its_dates() {
        let first = read(OLDER, NOW).unwrap().decks;
        let package = write(&first, NOW, 0).unwrap();
        if let Some(folder) = std::env::var_os("KEATING_PICTURES") {
            // For a look at it with the web app's reader.
            std::fs::write(std::path::Path::new(&folder).join("from-rust.apkg"), &package).unwrap();
        }
        let second = read(&package, NOW).unwrap().decks;
        // A card that Anki held in a filtered deck comes last there, and lies in its own deck here.
        let cards = |decks: Vec<Deck>| {
            let cards = decks.into_iter().flat_map(|deck| {
                let title = deck.title;
                deck.cards.into_iter().map(move |card| (card.id.clone(), (title.clone(), card)))
            });
            cards.collect::<BTreeMap<_, _>>()
        };
        let (first, second) = (cards(first), cards(second));
        assert_eq!((first.len(), second.len()), (25, 25));
        for (id, (title, before)) in &first {
            let (deck, after) = &second[id];
            assert_eq!(
                (title, &before.front, &before.back, &before.tags),
                (deck, &after.front, &after.back, &after.tags)
            );
            assert_eq!((before.srs.interval_days, before.srs.reps), (after.srs.interval_days, after.srs.reps));
            // Anki only knows the day, which begins at four in the morning.
            let since = before.srs.due_at - after.srs.due_at;
            assert!(before.srs.reps == 0 || (0..86_400_000).contains(&since), "{id}: {since}");
            assert_eq!(before.srs.is_paused(), after.srs.is_paused());
        }
    }

    #[test]
    fn what_is_no_package_says_so() {
        let said = |file: &[u8]| read(file, NOW).unwrap_err().to_string();
        assert_eq!(said(b""), "This Anki package is empty.");
        assert!(said(b"PK no archive").starts_with("This file is not an Anki package."));
        let mut cut = OLDER.to_vec();
        for byte in &mut cut[60..200] {
            *byte = 0x55;
        }
        assert!(said(&cut).starts_with("The Anki collection in this package is damaged."), "{}", said(&cut));
        assert_eq!(write(&[], NOW, 0).unwrap_err().to_string(), "There are no flashcards to export.");
    }
}
