//! Decks from a file, and decks into a file, in the formats of the web app.

use std::{
    fs::File,
    io::Read as _,
    path::{Path, PathBuf},
};

use gpui::{App, Entity};
use jiff::{Timestamp, tz::TimeZone};
use keating_contracts::learning::{
    anki::{self, Import, thousands},
    cards::Deck,
};
use keating_core::failure::{Failure, Result, told};
use keating_frame::{ActiveKeating as _, files, sentence, work};
use keating_store::learning::DECKS;
use serde::Deserialize as _;
use serde_json::json;

use crate::{desk::Desk, package, parts::count};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Package,
    Text,
}

impl Format {
    fn ending(self) -> &'static str {
        match self {
            Self::Package => "apkg",
            Self::Text => "tsv",
        }
    }
}

/// Asks for a file and takes its decks.
pub fn choose_and_import(desk: &Entity<Desk>, cx: &mut App) {
    let (asking, desk) = (files::choose_file("Import", cx), desk.clone());
    cx.spawn(async move |cx| match asking.await {
        Ok(Some(path)) => cx.update(|cx| import(&desk, path, cx)),
        Ok(None) => {}
        Err(failure) => desk.update(cx, |desk, cx| desk.complain(sentence(failure, NOT_READ), cx)),
    })
    .detach();
}

const NOT_READ: &str = "This file could not be imported. Export it from Anki again, then try the new file.";

/// Takes the decks of a file. A deck that is here already gets what is newer.
pub fn import(desk: &Entity<Desk>, path: PathBuf, cx: &mut App) {
    if desk.read(cx).is_busy {
        return;
    }
    let store = cx.keating().store.clone();
    let now = store.learning().now();
    let reading = cx.background_executor().spawn(async move { read(&path, now) });
    let desk = desk.clone();
    desk.update(cx, |desk, cx| desk.work_on("Importing your file", cx));
    cx.spawn(async move |cx| {
        let result = match reading.await {
            Ok(import) => {
                let taking = cx.update(|cx| work(async move { take(&store.learning().at_once(), import).await }, cx));
                taking.await
            }
            Err(failure) => Err(failure),
        };
        desk.update(cx, |desk, cx| desk.finish(result, NOT_READ, cx));
    })
    .detach();
}

fn read(path: &Path, now: i64) -> Result<Import> {
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let is_package = name.to_lowercase().ends_with(".apkg");
    let file = File::open(path).map_err(|error| Failure::file(&error))?;
    let facts = file.metadata().map_err(|error| Failure::file(&error))?;
    if !facts.is_file() {
        return Err(told("This is not a file with cards. Choose an .apkg, .csv, .tsv or .txt file."));
    }
    let mut bytes = Vec::new();
    file.take(package::MAX_PACKAGE_BYTES + 1).read_to_end(&mut bytes).map_err(|error| Failure::file(&error))?;
    if is_package {
        return package::read(&bytes, now);
    }
    if bytes.len() as u64 > package::MAX_PACKAGE_BYTES {
        return Err(told("This file is larger than the 128 MB import limit."));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| told("This file is not text. Choose an .apkg file from Anki, or a .csv, .tsv or .txt file."))?;
    anki::parse_text(&text, &name, now).map_err(told)
}

async fn take(learning: &keating_store::learning::Learning, import: Import) -> Result<String> {
    let Import { decks, card_count, warnings, .. } = import;
    let deck_count = decks.len();
    let [added, updated, kept] = learning
        .change(&[DECKS], |desk| {
            let mut counts = [0; 3];
            for incoming in decks {
                let known = desk.get(DECKS, &incoming.id).and_then(|deck| Deck::deserialize(deck).ok());
                let mut merge = anki::merge(known, incoming);
                merge.deck.updated_at = desk.now;
                desk.put(DECKS, json!(merge.deck));
                for (count, more) in counts.iter_mut().zip([merge.added, merge.updated, merge.unchanged]) {
                    *count += more;
                }
            }
            Ok(counts)
        })
        .await?;
    let mut parts = vec![
        format!("Imported {} across {}", count(card_count, "card"), count(deck_count, "deck")),
        format!("{} added", thousands(added)),
        format!("{} updated", thousands(updated)),
        format!("{} kept", thousands(kept)),
    ];
    parts.extend((!warnings.is_empty()).then(|| warnings.join(" ")));
    Ok(parts.join(" · "))
}

/// Asks for a place and writes the decks there. Without an id it is all of them.
pub fn export(desk: &Entity<Desk>, only: Option<&str>, format: Format, cx: &mut App) {
    let read = desk.read(cx);
    let decks: Vec<Deck> = read.decks.iter().filter(|deck| only.is_none_or(|only| deck.id == only)).cloned().collect();
    let name = match only.and(decks.first()) {
        Some(deck) if !keating_contracts::topic::slug(&deck.title).is_empty() => {
            keating_contracts::topic::slug(&deck.title)
        }
        _ => "keating-review-decks".to_owned(),
    };
    let now = read.now;
    let asking = files::choose_new_file(&format!("{name}.{}", format.ending()), cx);
    let desk = desk.clone();
    const NOT_WRITTEN: &str = "The decks could not be exported. Choose another place for the file, then try again.";
    cx.spawn(async move |cx| {
        let path = match asking.await {
            Ok(Some(path)) => path,
            Ok(None) => return,
            Err(failure) => {
                return desk.update(cx, |desk, cx| desk.complain(sentence(failure, NOT_WRITTEN), cx));
            }
        };
        desk.update(cx, |desk, cx| desk.work_on("Exporting your decks", cx));
        let writing = cx.background_executor().spawn(async move { write(&path, &decks, format, now) });
        let result = writing.await;
        desk.update(cx, |desk, cx| desk.finish(result, NOT_WRITTEN, cx));
    })
    .detach();
}

/// How far the learner's clock is behind UTC, as JavaScript says it. Anki needs it to know where a day begins.
fn minutes_west(now: i64) -> i64 {
    let moment = Timestamp::from_millisecond(now).unwrap_or_default();
    i64::from(-TimeZone::system().to_offset(moment).seconds()).div_euclid(60)
}

fn write(path: &Path, decks: &[Deck], format: Format, now: i64) -> Result<String> {
    let bytes = match format {
        Format::Package => package::write(decks, now, minutes_west(now))?,
        Format::Text => anki::to_text(decks).into_bytes(),
    };
    std::fs::write(path, bytes).map_err(|error| Failure::file(&error))?;
    let cards = count(decks.iter().map(|deck| deck.cards.len()).sum(), "card");
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    Ok(match format {
        Format::Package => format!("Exported {cards} as a native Anki package, {name}."),
        Format::Text => format!("Exported {cards} as tab-separated text for Anki or spreadsheets, {name}."),
    })
}
