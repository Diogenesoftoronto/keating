//! What the learner does not want Keating to remember any more. The web app can only forget all that it noted about a
//! learner. This app also forgets a single thing, a topic, or everything, and keeps a mark of it: what was forgotten,
//! as a sum and not in words, and when. Without the mark, a copy of the record in another app would bring it back.

use serde_json::{Value, json};

use super::{list, number, once, state::belief_key, text};
use crate::{text::hash, topic};

/// The field of the learner's record with the marks. The web app leaves it as it is.
const MARKS: &str = "forgotten";
const EVERYTHING: &str = "everything";
const ALL_NOTES: &str = "notes";

#[derive(Debug, Clone, Copy)]
pub enum Thing<'a> {
    /// Notes, topics, remarks, visits and priorities.
    Everything,
    /// All that Keating noted about the learner.
    Notes,
    /// One of them, as it is kept.
    Note(&'a Value),
    Topic(&'a str),
}

impl Thing<'_> {
    fn name(self) -> String {
        match self {
            Self::Everything => EVERYTHING.to_owned(),
            Self::Notes => ALL_NOTES.to_owned(),
            Self::Note(note) => hash(&format!("note:{}", belief_key(note))),
            Self::Topic(name) => hash(&format!("topic:{}", topic::key(name))),
        }
    }
}

struct Marks(Vec<Value>);

impl Marks {
    fn of(record: &Value) -> Self {
        Self(list(record, MARKS).to_vec())
    }

    fn has(&self, thing: Thing, at: f64) -> bool {
        let name = thing.name();
        self.0.iter().any(|mark| mark["of"] == name.as_str() && at <= number(mark, "at"))
    }

    fn has_topic(&self, name: &str, at: f64) -> bool {
        self.has(Thing::Everything, at) || self.has(Thing::Topic(name), at)
    }
}

/// Takes something out of the learner's record. The work that says something about a topic lies in other records.
pub fn forget(record: &mut Value, thing: Thing, now: i64) {
    let mut marks = Marks::of(record).0;
    let name = thing.name();
    marks.retain(|mark| mark["of"] != name.as_str() && !matches!(thing, Thing::Everything));
    marks.push(json!({ "of": name, "at": now }));
    record[MARKS] = marks.into();
    clean(record);
}

/// Whether what somebody said about a topic at this time was forgotten since.
pub fn is_forgotten(record: &Value, topic: &str, said_at: f64) -> bool {
    Marks::of(record).has_topic(topic, said_at)
}

/// Lets everything come back that was forgotten, for a learner who brings a file with it.
pub fn allow_again(record: &mut Value) {
    if let Some(record) = record.as_object_mut() {
        record.shift_remove(MARKS);
    }
}

/// The marks of two copies count for both.
pub(super) fn join(merged: &mut Value, theirs: &Value) {
    let marks = [&*merged, theirs].into_iter().flat_map(|record| list(record, MARKS)).cloned();
    let marks = once(marks, |mark| text(mark, "of").to_owned(), |mark, known| number(mark, "at") > number(known, "at"));
    if !marks.is_empty() {
        merged[MARKS] = marks.into();
        clean(merged);
    }
}

fn clean(record: &mut Value) {
    let marks = Marks::of(record);
    let mut keep = |field: &str, is_kept: &dyn Fn(&Value) -> bool| {
        if let Some(entries) = record[field].as_array_mut() {
            entries.retain(is_kept);
        }
    };
    keep("profileBeliefs", &|note| {
        let at = number(note, "updatedAt");
        ![Thing::Everything, Thing::Notes, Thing::Note(note)].into_iter().any(|thing| marks.has(thing, at))
    });
    keep("feedbackHistory", &|entry| !marks.has_topic(text(entry, "topic"), number(entry, "createdAt")));
    keep("studyPriorities", &|entry| {
        let at = number(entry, "updatedAt");
        let is_topic = entry["targetType"] == "topic";
        !marks.has(Thing::Everything, at) && !(is_topic && marks.has(Thing::Topic(text(entry, "targetId")), at))
    });
    keep("sessions", &|visit| !marks.has(Thing::Everything, number(visit, "startedAt")));
    // These have no time. What there is work for comes back when the record is made anew.
    keep("topicsExplored", &|name| !marks.has_topic(name.as_str().unwrap_or_default(), 0.0));
    for visit in record["sessions"].as_array_mut().into_iter().flatten() {
        let at = number(visit, "startedAt");
        if let Some(topics) = visit["topicsCovered"].as_array_mut() {
            topics.retain(|name| !marks.has_topic(name.as_str().unwrap_or_default(), at));
        }
    }
}
