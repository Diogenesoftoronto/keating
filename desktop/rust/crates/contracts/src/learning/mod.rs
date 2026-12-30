//! What Keating keeps about a learner's work: decks, goals, answers, feedback,
//! and the profile that follows from them. The rules of
//! `web/src/keating/storage.ts` and of the modules it uses.
//!
//! Records stay the JSON they were read from. A field that this version does
//! not know is saved again as it was.

pub mod cards;
pub mod goals;
pub mod merge;
pub mod profile;
pub mod state;
pub mod words;

use std::collections::HashMap;

use serde_json::Value;

fn text<'a>(record: &'a Value, field: &str) -> &'a str {
    record[field].as_str().unwrap_or_default()
}

fn number(record: &Value, field: &str) -> f64 {
    record[field].as_f64().unwrap_or_default()
}

fn list<'a>(record: &'a Value, field: &str) -> &'a [Value] {
    record[field].as_array().map_or(&[], Vec::as_slice)
}

/// Each key once, where it came first, with the entry that `is_better` leaves there.
fn once<T>(
    items: impl IntoIterator<Item = T>,
    key: impl Fn(&T) -> String,
    is_better: impl Fn(&T, &T) -> bool,
) -> Vec<T> {
    let mut places = HashMap::new();
    let mut kept: Vec<T> = Vec::new();
    for item in items {
        let place = *places.entry(key(&item)).or_insert(kept.len());
        match kept.get_mut(place) {
            None => kept.push(item),
            Some(known) if is_better(&item, known) => *known = item,
            Some(_) => {}
        }
    }
    kept
}

fn sort_by_time(records: &mut [Value], field: &str) {
    records.sort_by(|left, right| number(left, field).total_cmp(&number(right, field)));
}
