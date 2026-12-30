//! Anki packages: a database in a zip archive. What is in them, and what goes
//! into them, says `keating_contracts::learning::anki`. A package can come from
//! a stranger, so it is read in memory, up to a size, and nothing in it runs.

use std::{
    collections::HashMap,
    io::{Cursor, Read, Write as _},
};

use keating_contracts::learning::{
    anki::{self, About, Import, MAX_CARDS, NoteType, Row},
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
    // Anki puts names in an order of its own, and SQLite does not read a table with an order that it does not know.
    let by_name = |one: &str, other: &str| one.to_lowercase().cmp(&other.to_lowercase());
    database.create_collation("unicase", by_name).map_err(damaged)?;
    // Nothing that a stranger wrote into the plan of the database is called.
    database.execute_batch("PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;").map_err(damaged)?;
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
    let (created_seconds, names, models) = database
        .query_row("SELECT crt, decks, models FROM col LIMIT 1", [], |row| {
            Ok((number(row.get_ref(0)?), text(row.get_ref(1)?), text(row.get_ref(2)?)))
        })
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => told("The Anki collection metadata is missing."),
            _ => broken(),
        })?;
    let today = now.div_euclid(1000).div_euclid(SECONDS_PER_DAY) * SECONDS_PER_DAY;
    // The newest collections have tables for decks and types of notes, instead of JSON in one cell.
    let deck_names = if has("decks").map_err(damaged)? {
        names_of(&database).map_err(damaged)?
    } else {
        serde_json::from_str(&names).unwrap_or_default()
    };
    let note_types = if has("fields").map_err(damaged)? && has("templates").map_err(damaged)? {
        note_types_of(&database).map_err(damaged)?
    } else {
        anki::note_types(&models)
    };
    let mut statement = database
        .prepare(
            "SELECT c.id, c.did, c.type, c.queue, c.due, c.ivl, c.factor, c.reps, c.lapses, n.id, n.guid, n.tags, n.flds, n.mod,
                    c.odid, c.odue, c.ord, n.mid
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
                kind: whole(2)?,
                queue: whole(3)?,
                due: whole(4)?,
                ivl: whole(5)?,
                factor: whole(6)?,
                reps: whole(7)?,
                lapses: whole(8)?,
                note_id: whole(9)?,
                guid: words(10)?,
                tags: words(11)?,
                flds: words(12)?,
                note_mod: whole(13)?,
                odid: whole(14)?,
                odue: whole(15)?,
                ord: whole(16)?,
                mid: whole(17)?,
            })
        })
        .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
        .map_err(damaged)?;
    if rows.len() > MAX_CARDS {
        return Err(told("This package has more than 50,000 cards, above Keating's import limit."));
    }
    let created_seconds = created_seconds.unwrap_or(today);
    let about = About { created_seconds, deck_names, note_types, media_count, format: format.to_owned() };
    anki::decks_of(&rows, &about, now).map_err(told)
}

fn names_of(database: &Connection) -> rusqlite::Result<Value> {
    let mut statement = database.prepare("SELECT id, name FROM decks")?;
    let names = statement.query_map([], |row| {
        let name = text(row.get_ref(1)?).replace(anki::SEPARATOR, "::");
        Ok((number(row.get_ref(0)?).unwrap_or_default().to_string(), json!({ "name": name })))
    })?;
    names.collect::<rusqlite::Result<serde_json::Map<_, _>>>().map(Value::Object)
}

/// The types of notes by their numbers, from the tables of a newer collection.
fn note_types_of(database: &Connection) -> rusqlite::Result<HashMap<i64, NoteType>> {
    #[derive(Default)]
    struct Parts {
        names: Vec<String>,
        templates: Vec<(String, String)>,
    }
    let mut found: HashMap<i64, Parts> = HashMap::new();
    let mut fields = database.prepare("SELECT ntid, name FROM fields ORDER BY ntid, ord")?;
    let mut rows = fields.query([])?;
    while let Some(row) = rows.next()? {
        let kind = number(row.get_ref(0)?).unwrap_or_default();
        found.entry(kind).or_default().names.push(text(row.get_ref(1)?));
    }
    let mut templates = database.prepare("SELECT ntid, config FROM templates ORDER BY ntid, ord")?;
    let mut rows = templates.query([])?;
    while let Some(row) = rows.next()? {
        let kind = number(row.get_ref(0)?).unwrap_or_default();
        let config = match row.get_ref(1)? {
            ValueRef::Blob(config) => config,
            _ => &[],
        };
        found.entry(kind).or_default().templates.push(template_texts(config));
    }
    Ok(found.into_iter().map(|(kind, of)| (kind, NoteType::new(of.names, &of.templates))).collect())
}

/// The question and the answer of a template, which are the first two texts of a protobuf message.
fn template_texts(mut message: &[u8]) -> (String, String) {
    const QUESTION: u8 = 0x0a;
    const ANSWER: u8 = 0x12;
    let (mut question, mut answer) = (String::new(), String::new());
    while let [tag @ (QUESTION | ANSWER), rest @ ..] = message {
        let digits = rest.iter().take(5).take_while(|byte| **byte >= 0x80).count() + 1;
        let (size, rest) = rest.split_at(digits.min(rest.len()).min(5));
        let size = size.iter().rev().fold(0_u64, |size, byte| size << 7 | u64::from(byte & 0x7f));
        let (text, rest) = rest.split_at(usize::try_from(size).unwrap_or(usize::MAX).min(rest.len()));
        let text = String::from_utf8_lossy(text).into_owned();
        *if *tag == QUESTION { &mut question } else { &mut answer } = text;
        message = rest;
    }
    (question, answer)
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

/// Writes all cards into a package that Anki opens. `minutes_west` is how far the learner's clock is behind UTC.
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
    let anki::Collection { created_seconds, model_id, models, decks, options, settings, notes } = collection;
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
            let times = [note.due, note.interval_days, note.factor, note.reps, note.lapses];
            let [due, days, ease, reps, lapses] = times;
            card_rows.execute([
                *card_id,
                *note_id,
                *deck_id,
                *changed_seconds,
                note.kind,
                note.queue,
                due,
                days,
                ease,
                reps,
                lapses,
            ])?;
        }
    }
    writing.commit()?;
    Ok(database.serialize("main")?.to_vec())
}

#[cfg(test)]
mod tests {
    use keating_contracts::learning::cards::NEVER_DUE;
    use serde_json::json;

    use super::{read, write};

    const NOW: i64 = 1_787_616_000_000;

    /// The clock of New York in summer.
    const WEST: i64 = 240;

    #[test]
    fn packages_say_the_same_as_on_the_web() {
        let expected: serde_json::Value = serde_json::from_str(include_str!("../tests/files/packages.json")).unwrap();
        // Two that Anki made, one from the web app, and one with everything that a stranger can leave out.
        let files: [(&str, &[u8]); 4] = [
            ("current.apkg", include_bytes!("../tests/files/current.apkg")),
            ("older.apkg", include_bytes!("../tests/files/older.apkg")),
            ("web.apkg", include_bytes!("../tests/files/web.apkg")),
            ("bare.apkg", include_bytes!("../tests/files/bare.apkg")),
        ];
        for (name, file) in files {
            assert_eq!(json!(read(file, NOW).unwrap()), expected[name], "{name}");
        }
    }

    #[test]
    fn a_written_package_keeps_every_card_and_its_dates() {
        // A package is read in the order of its numbers.
        let read = |file: &[u8]| {
            let mut decks = read(file, NOW).unwrap().decks;
            decks.sort_by(|one, other| one.id.cmp(&other.id));
            decks.iter_mut().for_each(|deck| deck.cards.sort_by(|one, other| one.id.cmp(&other.id)));
            decks
        };
        let first = read(include_bytes!("../tests/files/current.apkg"));
        let package = write(&first, NOW, WEST).unwrap();
        if let Some(folder) = std::env::var_os("KEATING_PICTURES") {
            // For a look at it with the web app's reader.
            std::fs::write(std::path::Path::new(&folder).join("from-rust.apkg"), &package).unwrap();
        }
        let second = read(&package);
        assert_eq!(second.len(), first.len());
        for (before, after) in first.iter().zip(&second) {
            assert_eq!((&before.id, &before.title), (&after.id, &after.title));
            for (before, after) in before.cards.iter().zip(&after.cards) {
                assert_eq!(
                    (&before.id, &before.front, &before.back, &before.tags),
                    (&after.id, &after.front, &after.back, &after.tags)
                );
                assert_eq!((before.srs.interval_days, before.srs.reps), (after.srs.interval_days, after.srs.reps));
                // Anki counts in days. A card that is suspended stays so.
                let is_near = (before.srs.due_at - after.srs.due_at).abs() <= 86_400_000;
                assert!(before.srs.reps == 0 || is_near, "{}: {} {}", before.id, before.srs.due_at, after.srs.due_at);
                assert_eq!(before.srs.due_at >= NEVER_DUE, after.srs.due_at >= NEVER_DUE);
            }
        }
    }

    #[test]
    fn a_template_that_is_cut_off_gives_what_it_has() {
        let read = |message: &[u8]| super::template_texts(message);
        assert_eq!(read(b""), (String::new(), String::new()));
        assert_eq!(read(b"\x0a\x02{F\x12\x01B\x1a\x01x"), ("{F".into(), "B".into()));
        assert_eq!(read(b"\x12"), (String::new(), String::new()));
        assert_eq!(read(b"\x0a\xff\xff\xff\xff\x7fshort"), ("short".into(), String::new()));
        let long = [&b"\x0a\x80\x01"[..], &[b'a'; 128], b"\x12\x01B"].concat();
        assert_eq!(read(&long), ("a".repeat(128), "B".into()));
    }

    #[test]
    fn what_is_no_package_says_so() {
        let said = |file: &[u8]| read(file, NOW).unwrap_err().to_string();
        assert_eq!(said(b""), "This Anki package is empty.");
        assert!(said(b"PK no archive").starts_with("This file is not an Anki package."));
        let mut cut = include_bytes!("../tests/files/older.apkg").to_vec();
        for byte in &mut cut[60..200] {
            *byte = 0x55;
        }
        assert!(said(&cut).starts_with("The Anki collection in this package is damaged."), "{}", said(&cut));
        assert_eq!(write(&[], NOW, WEST).unwrap_err().to_string(), "There are no flashcards to export.");
    }
}
