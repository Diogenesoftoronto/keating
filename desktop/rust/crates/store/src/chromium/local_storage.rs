//! The local storage of pages: one LevelDB for all of them.

use std::{collections::BTreeMap, path::Path};

use super::{
    Result, Sense,
    bytes::{Bytes, latin1, utf16},
    leveldb,
};

/// What one origin has. An app that takes another port on every start has many.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Page {
    pub texts: BTreeMap<String, String>,
    /// When the page last changed something, in milliseconds since 1970.
    pub changed_at: i64,
}

/// The local storage of every origin that is wanted, for example `http://127.0.0.1:43117`.
pub fn read(profile: &Path, is_wanted: impl Fn(&str) -> bool) -> Result<BTreeMap<String, Page>> {
    let folder = profile.join("Local Storage/leveldb");
    let mut pages = BTreeMap::<String, Page>::new();
    for (key, value) in leveldb::read(&folder, |key| key.starts_with(b"_") || key.starts_with(b"META:"))? {
        if let Some(origin) = key.strip_prefix(b"META:") {
            let origin = String::from_utf8_lossy(origin);
            if is_wanted(&origin) {
                pages.entry(origin.into_owned()).or_default().changed_at = last_change(Bytes(&value)).unwrap_or(0);
            }
            continue;
        }
        let mut parts = key[1..].splitn(2, |byte| *byte == 0);
        let (origin, name) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        let origin = String::from_utf8_lossy(origin);
        if is_wanted(&origin) {
            let (name, value) = (text(name).or_damaged("a name")?, text(&value).or_damaged("a text")?);
            pages.entry(origin.into_owned()).or_default().texts.insert(name, value);
        }
    }
    Ok(pages)
}

/// The first byte tells how the letters are written.
fn text(bytes: &[u8]) -> Option<String> {
    match bytes.split_first()? {
        (0, text) => Some(utf16(text, u16::from_le_bytes)),
        (1, text) => Some(latin1(text)),
        _ => None,
    }
}

/// Field 1 of a small message: microseconds since the year 1601.
fn last_change(mut message: Bytes) -> Option<i64> {
    while !message.is_empty() {
        match message.varint()? {
            8 => return Some(from_1601(message.varint()?)),
            field if field & 7 == 0 => drop(message.varint()?),
            field if field & 7 == 2 => drop(message.sized()?),
            _ => return None,
        }
    }
    None
}

/// Chromium's microseconds since 1601 as milliseconds since 1970.
pub fn from_1601(micros: u64) -> i64 {
    (micros / 1_000) as i64 - 11_644_473_600_000
}
