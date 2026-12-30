//! What a file of the web app has and this app cannot show yet: the learner's
//! progress in papers, codebases and courses, and their bot. It is kept as it
//! came and goes into every file that this app writes. So a learner loses nothing
//! on the way from the web app to this one and back, and a later version can use it.
//!
//! When two files have a record in two states, both are kept, because nothing here
//! can join them. A new file has the older one first: the web app joins papers and
//! codebases one after the other, and of all else the last one counts there.
//!
//! When this app learns to show a part, its line in `PARTS` goes, and `portable`
//! puts the records where they belong.

use std::collections::BTreeSet;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use keating_contracts::json;
use keating_core::failure::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{
    join_all, now_millis,
    tasks::Entry,
    writer::{Writer, takes},
};

/// The records by their place in the section and a sum of what is in them.
const CARRIED: &str = "portable-learning";

/// Something in the section `learning` of a file.
struct Part {
    /// Where it is. A dash at the end stands for every record of a list.
    place: &'static str,
    /// How a sentence goes on that begins with "your progress". What only belongs to another part has none.
    name: Option<&'static str>,
    /// Where a record says when it was changed.
    changed: &'static str,
    /// What the web app needs to find in a record. It takes all of a file or nothing, so that one damaged record
    /// would keep out everything else that a learner has.
    needs: &'static str,
}

const PARTS: [Part; 7] = [
    Part {
        place: "/papers/-",
        name: Some("in papers"),
        changed: "/studiedAt",
        needs: r#"{"key":"","keys":[""],"startedAt":0,"studiedAt":0,"read":{},"marks":{},
            "passages":[{"quote":{}}],"notes":"","answers":{},"made":[{}]}"#,
    },
    Part {
        place: "/codebases/progress/-",
        name: Some("in codebases"),
        changed: "/studiedAt",
        needs: r#"{"key":"","startedAt":0,"studiedAt":0,"stops":{},"questions":{},"changed":[]}"#,
    },
    Part {
        place: "/codebases/films/-",
        name: None,
        changed: "/film/madeAt",
        needs: r#"{"key":"","film":{"id":"","madeAt":0}}"#,
    },
    Part {
        place: "/courses/courses/-",
        name: Some("in courses"),
        changed: "/updatedAt",
        needs: r#"{"id":"","updatedAt":0}"#,
    },
    Part { place: "/courses/evidence/-", name: None, changed: "/at", needs: r#"{"id":"","at":0}"# },
    Part { place: "/courses/materials/-", name: None, changed: "/preparedAt", needs: r#"{"id":"","preparedAt":0}"# },
    Part {
        place: "/bot",
        name: Some("with your bot"),
        changed: "/checkedAt",
        needs: r#"{"startedAt":0,"activityFloor":0,"checkedAt":0,"zone":"","condition":{},"actual":{},"rescued":[],
            "rest":[],"bridges":[{}],"inventory":{},"crates":[{}],"pity":{},"keepsakes":[{}],"quests":{},
            "blueprints":{},"ownedKit":[],"cosmetics":[]}"#,
    },
];

/// The section of a learner who did nothing of this. The web app refuses a file without one of these parts.
fn nothing() -> Value {
    json!({
        "papers": [],
        "codebases": { "progress": [], "films": [] },
        "courses": { "courses": [], "evidence": [], "materials": [] },
        "lessons": {},
        "bot": null,
    })
}

fn part_at(place: &str) -> Option<&'static Part> {
    PARTS.iter().find(|part| part.place == place)
}

/// What became of a section.
pub(crate) struct Kept {
    /// So many records are damaged.
    pub unreadable: usize,
    /// What this app cannot show yet, in words for the learner.
    pub told: Option<String>,
}

/// Keeps what is in the section of a file, apart from the answers in lessons, which have their own place.
pub(crate) async fn keep(writer: &Writer, section: Value) -> Result<Kept> {
    let nothing = nothing();
    let known: Vec<Entry> = writer.read_all(CARRIED).await?;
    let mut known: BTreeSet<String> = known.into_iter().map(|entry| entry.id).collect();
    let (mut writing, mut unreadable) = (Vec::new(), 0);
    let mut found = BTreeSet::new();
    for (place, value) in pieces(section, &nothing) {
        let part = part_at(&place);
        let is_usable = match part {
            Some(part) => json::parse(part.needs).is_ok_and(|needs| is_like(&value, &needs)),
            // A newer web app may have more than this one knows.
            None => split(&place).is_some_and(|(around, name, _)| {
                let fields = nothing.pointer(around).and_then(Value::as_object);
                fields.is_some_and(|fields| !fields.contains_key(name))
            }),
        };
        let sum = URL_SAFE_NO_PAD.encode(Sha256::digest(json::canonical(&value)));
        let entry = Entry { id: format!("{place}/{sum}"), value, changed_at: now_millis() };
        if !is_usable || !takes(&entry.id, &json!(entry)) {
            unreadable += 1;
            continue;
        }
        found.insert(part.map(|part| part.place));
        if known.insert(entry.id.clone()) {
            writing.push(writer.write(vec![entry.put(CARRIED)?]));
        }
    }
    join_all(writing).await.into_iter().collect::<Result<Vec<_>>>()?;
    let names = PARTS.iter().filter(|part| found.contains(&Some(part.place))).filter_map(|part| part.name);
    let names = names.chain(found.contains(&None).then_some("in something that only a newer Keating knows"));
    Ok(Kept { unreadable, told: told(&names.collect::<Vec<_>>()) })
}

/// The section for a new file with all that was kept, and how many records that is. It has no answers in lessons yet.
pub(crate) async fn section(writer: &Writer) -> Result<(Value, usize)> {
    let mut section = nothing();
    let mut entries: Vec<Entry> = writer.read_all(CARRIED).await?;
    entries.sort_by_cached_key(|entry| {
        let part = entry.id.rsplit_once('/').and_then(|(place, _)| part_at(place));
        let changed = part.and_then(|part| entry.value.pointer(part.changed)?.as_f64()).unwrap_or_default();
        // Of two states of the same moment, the one with more in it is the later one: an answer that was judged since.
        (changed as i64, entry.value.to_string().len(), entry.id.clone())
    });
    let count = entries.len();
    for Entry { id, value, .. } in entries {
        let Some((around, name, is_record)) = id.rsplit_once('/').and_then(|(place, _)| split(place)) else { continue };
        let Some(fields) = section.pointer_mut(around).and_then(Value::as_object_mut) else { continue };
        let there = fields.entry(name).or_insert(Value::Null);
        match there {
            Value::Array(records) if is_record => records.push(value),
            _ => *there = if is_record { json!([value]) } else { value },
        }
    }
    Ok((section, count))
}

/// The records of a section with their places. Of what this version does not know, a list has records too.
fn pieces(section: Value, nothing: &Value) -> Vec<(String, Value)> {
    // Nothing can be kept there. It is the place of what is damaged, and of a name that would lead elsewhere.
    let nowhere = || "/lessons".to_owned();
    let place = |around: &str, name: &str| {
        if name.contains('/') { nowhere() } else { format!("{around}/{name}") }
    };
    let mut parts = Vec::new();
    match section {
        Value::Object(section) => {
            for (name, part) in section {
                let around = place("", &name);
                match part {
                    Value::Object(inner) if nothing[&name].is_object() => {
                        parts.extend(inner.into_iter().map(|(name, part)| (place(&around, &name), part)));
                    }
                    part => parts.push((around, part)),
                }
            }
        }
        section => parts.push((nowhere(), section)),
    }
    let records = parts.into_iter().filter(|(_, part)| !part.is_null()).flat_map(|(place, part)| match part {
        Value::Array(records) => records.into_iter().map(|record| (format!("{place}/-"), record)).collect(),
        part => vec![(place, part)],
    });
    records.collect()
}

/// Takes a place apart: what is around it, its name there, and whether it is that of a record in a list.
fn split(place: &str) -> Option<(&str, &str, bool)> {
    let (place, is_record) = place.strip_suffix("/-").map_or((place, false), |list| (list, true));
    place.rsplit_once('/').map(|(around, name)| (around, name, is_record))
}

/// Whether a value has at least the fields of an example, each of the same kind.
fn is_like(value: &Value, example: &Value) -> bool {
    match (example, value) {
        (Value::Object(fields), Value::Object(_)) => {
            fields.iter().all(|(name, example)| is_like(&value[name], example))
        }
        (Value::Array(one), Value::Array(all)) => one.iter().all(|one| all.iter().all(|entry| is_like(entry, one))),
        _ => std::mem::discriminant(example) == std::mem::discriminant(value),
    }
}

fn told(names: &[&str]) -> Option<String> {
    let (last, others) = names.split_last()?;
    let names = if others.is_empty() { (*last).to_owned() } else { format!("{} and {last}", others.join(", ")) };
    Some(format!(
        "The file also has your progress {names}. This app cannot show it yet, but it keeps it and puts it into every \
         file that you export."
    ))
}
