//! What a learner is working on: a list of which at most one is current. The
//! Rust version of `packages/learner-contracts/src/pursuit.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::text::{collapse, compare, cut, trim};

/// Older ones are forgotten.
const MOST: usize = 24;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Current,
    /// Set aside, to come back to.
    #[default]
    Dormant,
    Achieved,
    Abandoned,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The learner wrote it.
    #[default]
    Declared,
    /// Keating read it in what the learner said.
    Observed,
}

/// Where the learner said it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
    pub session_id: String,
    pub message_id: String,
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pursuit {
    pub id: String,
    pub title: String,
    pub motivation: String,
    pub status: Status,
    pub source: Source,
    /// The learner's own words, when Keating observed it.
    pub evidence: Option<String>,
    pub evidence_quote_sha256: Option<String>,
    pub evidence_provenance: Option<Provenance>,
    pub started_in_session_id: Option<String>,
    pub last_seen_session_id: Option<String>,
    pub goal_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

fn text(value: &Value, limit: usize) -> String {
    cut(trim(value.as_str().unwrap_or_default()), limit).to_owned()
}

fn some_text(value: &Value, limit: usize) -> Option<String> {
    Some(text(value, limit)).filter(|text| !text.is_empty())
}

fn moment(value: &Value) -> Option<i64> {
    value.as_f64().filter(|moment| *moment >= 0.0).map(|moment| moment.floor() as i64)
}

fn one_of<T: serde::de::DeserializeOwned + Default>(value: &Value) -> T {
    T::deserialize(value).unwrap_or_default()
}

/// Two titles with the same key name one pursuit.
pub fn key(title: &str) -> String {
    collapse(trim(title)).to_lowercase()
}

fn id_for(now: i64, place: usize) -> String {
    format!("pursuit-{}-{}", base36(now), base36(place as i64))
}

fn base36(mut number: i64) -> String {
    let mut digits = Vec::new();
    while number > 0 || digits.is_empty() {
        digits.push(char::from_digit((number % 36) as u32, 36).expect("a digit below 36"));
        number /= 36;
    }
    digits.iter().rev().collect()
}

fn read(value: &Value, place: usize) -> Option<Pursuit> {
    value.as_object()?;
    let title = some_text(&value["title"], 200)?;
    let created_at = moment(&value["createdAt"]).unwrap_or(0);
    let provenance = &value["evidenceProvenance"];
    let provenance = || {
        let (start, end) = (moment(&provenance["start"])?, moment(&provenance["end"])?);
        let session_id = some_text(&provenance["sessionId"], 200)?;
        let message_id = some_text(&provenance["messageId"], 200)?;
        (end >= start).then_some(Provenance { session_id, message_id, start, end })
    };
    let hash = value["evidenceQuoteSha256"].as_str();
    let is_hash = |hash: &&str| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit());
    let pursuit = Pursuit {
        id: some_text(&value["id"], 100).unwrap_or_else(|| id_for(created_at, place)),
        title,
        motivation: text(&value["motivation"], 400),
        status: one_of(&value["status"]),
        source: one_of(&value["source"]),
        evidence: some_text(&value["evidence"], 500),
        evidence_quote_sha256: hash.filter(is_hash).map(str::to_lowercase),
        evidence_provenance: provenance(),
        started_in_session_id: some_text(&value["startedInSessionId"], 200),
        last_seen_session_id: some_text(&value["lastSeenSessionId"], 200),
        goal_id: some_text(&value["goalId"], 100),
        created_at,
        updated_at: moment(&value["updatedAt"]).unwrap_or(created_at),
    };
    // Without the learner's own words there is no observation.
    let is_grounded =
        pursuit.evidence.is_some() && pursuit.evidence_quote_sha256.is_some() && pursuit.evidence_provenance.is_some();
    (pursuit.source == Source::Declared || is_grounded).then_some(pursuit)
}

/// The list as it may be: every pursuit once, at most one of them current, and not endless.
pub fn normalized(stored: &Value) -> Vec<Pursuit> {
    let read = stored.as_array().into_iter().flatten().enumerate().filter_map(|(place, value)| read(value, place));
    settled(read)
}

fn settled(pursuits: impl IntoIterator<Item = Pursuit>) -> Vec<Pursuit> {
    let mut known: Vec<(String, Pursuit)> = Vec::new();
    for pursuit in pursuits {
        let key = key(&pursuit.title);
        let Some((_, known)) = known.iter_mut().find(|(other, _)| *other == key) else {
            known.push((key, pursuit));
            continue;
        };
        let (was, is) = (known.status == Status::Current, pursuit.status == Status::Current);
        let is_newer = pursuit.updated_at >= known.updated_at;
        // A newer copy must not push aside the one the learner is working on.
        if (is && !was) || (is_newer && (!was || is)) {
            *known = pursuit;
        }
    }
    let mut pursuits: Vec<_> = known.into_iter().map(|(_, pursuit)| pursuit).collect();
    pursuits.sort_by(|left, right| {
        let time = |pursuit: &Pursuit| (pursuit.updated_at, pursuit.created_at);
        time(left).cmp(&time(right)).then_with(|| compare(&left.id, &right.id))
    });
    pursuits.drain(..pursuits.len().saturating_sub(MOST));
    // They are in order of time, so the last current one is the one that holds.
    let winner = pursuits.iter().rposition(|pursuit| pursuit.status == Status::Current);
    for (place, pursuit) in pursuits.iter_mut().enumerate() {
        if pursuit.status == Status::Current && Some(place) != winner {
            pursuit.status = Status::Dormant;
        }
    }
    pursuits
}

pub fn current(pursuits: &[Pursuit]) -> Option<&Pursuit> {
    pursuits.iter().find(|pursuit| pursuit.status == Status::Current)
}

/// Makes this what the learner works on now, new or taken up again.
pub fn start(pursuits: &[Pursuit], title: &str, motivation: &str, now: i64) -> Vec<Pursuit> {
    let title = cut(trim(title), 200).to_owned();
    if title.is_empty() {
        return pursuits.to_vec();
    }
    let (wanted, motivation) = (key(&title), cut(trim(motivation), 400).to_owned());
    let mut next = pursuits.to_vec();
    match next.iter_mut().find(|pursuit| key(&pursuit.title) == wanted) {
        Some(known) => {
            if !motivation.is_empty() {
                known.motivation = motivation;
            }
            known.updated_at = now;
        }
        None => next.push(Pursuit {
            id: id_for(now, pursuits.len() + 1),
            title,
            motivation,
            status: Status::Dormant,
            source: Source::Declared,
            evidence: None,
            evidence_quote_sha256: None,
            evidence_provenance: None,
            started_in_session_id: None,
            last_seen_session_id: None,
            goal_id: None,
            created_at: now,
            updated_at: now,
        }),
    }
    let next = settled(next);
    let id = next.iter().find(|pursuit| key(&pursuit.title) == wanted).map(|pursuit| pursuit.id.clone());
    id.map_or(next.clone(), |id| take_up(&next, &id, now))
}

/// Goes on with one of the list. What was current is set aside.
pub fn take_up(pursuits: &[Pursuit], id: &str, now: i64) -> Vec<Pursuit> {
    let mut next = settled(pursuits.iter().cloned());
    if next.iter().any(|pursuit| pursuit.id == id) {
        for pursuit in &mut next {
            match pursuit.status {
                _ if pursuit.id == id => (pursuit.status, pursuit.updated_at) = (Status::Current, now),
                Status::Current => (pursuit.status, pursuit.updated_at) = (Status::Dormant, now),
                _ => {}
            }
        }
    }
    next
}

/// Ends the current one: set aside, achieved or dropped. Nothing takes its place by itself.
pub fn end(pursuits: &[Pursuit], id: &str, status: Status, now: i64) -> Vec<Pursuit> {
    let mut next = settled(pursuits.iter().cloned());
    if let Some(pursuit) = next.iter_mut().find(|pursuit| pursuit.id == id) {
        (pursuit.status, pursuit.updated_at) = (status, now);
    }
    next
}
