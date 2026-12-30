//! The learner's own record: what they told about themselves, which topics
//! matter to them, when they were here, and what follows from their work. The
//! rules around `learner-state` in `web/src/keating/storage.ts`.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use super::{forget, list, number, once, profile, sort_by_time, text, words};
use crate::{
    message::Message,
    text::{cut, is_blank, length, trim},
    topic,
};

/// The record has this name in its store.
pub const ID: &str = "learner-state";
const VERSION: u32 = 3;
const CATEGORIES: [&str; 4] = ["motivation", "communication-preference", "learning-preference", "interest"];

/// The learner's work, as the lists of saved records.
#[derive(Debug, Clone, Copy, Default)]
pub struct Work<'a> {
    pub feedback: &'a [Value],
    pub quizzes: &'a [Value],
    pub checks: &'a [Value],
    pub reviews: &'a [Value],
}

/// The record in the shape of this version. What cannot be used is left out,
/// and fields of other versions stay.
pub fn normalize(saved: &Value) -> Value {
    let mut state = saved.as_object().cloned().unwrap_or_default();
    let texts = |field: &str| list(saved, field).iter().filter(|item| item.is_string()).cloned().collect::<Value>();
    let objects = |field: &str| list(saved, field).iter().filter(|item| item.is_object() || item.is_array()).cloned();
    let is_belief = |belief: &Value| {
        ["id", "value", "evidence"].iter().all(|field| belief[*field].is_string())
            && CATEGORIES.contains(&text(belief, "category"))
    };
    for (field, value) in [
        ("schemaVersion", VERSION.into()),
        ("topicsExplored", texts("topicsExplored")),
        ("feedbackHistory", objects("feedbackHistory").collect()),
        ("strengths", texts("strengths")),
        ("weaknesses", texts("weaknesses")),
        ("topicProfiles", objects("topicProfiles").filter(|topic| topic["topic"].is_string()).collect()),
        ("sessionsCount", saved["sessionsCount"].as_f64().map_or(0.into(), crate::json::number)),
        ("sessions", objects("sessions").collect()),
        ("profileBeliefs", objects("profileBeliefs").filter(is_belief).collect()),
        ("studyPriorities", priorities(list(saved, "studyPriorities")).into()),
    ] {
        state.insert(field.to_owned(), value);
    }
    if !saved["lastSessionAt"].is_number() {
        state.shift_remove("lastSessionAt");
    }
    Value::Object(state)
}

/// The record with everything that follows from the work made anew.
pub fn refresh(state: &Value, work: Work) -> Value {
    let feedback = standing(work.feedback);
    let summary = profile::derive(profile::evidence(&feedback, work.quizzes, work.checks, work.reviews));
    let history = merge_feedback([feedback, list(state, "feedbackHistory").to_vec()]);
    let topics = list(state, "topicsExplored").iter().filter_map(Value::as_str);
    let topics = topics.chain(history.iter().map(|entry| text(entry, "topic")).filter(|topic| !topic.is_empty()));
    let topics = topics.chain(summary.topics.iter().map(|topic| topic.topic.as_str()));
    let topics: Vec<_> = topic::labels(topics).into_iter().map(|(_, name)| name.to_owned()).collect();
    let all_work = [work.quizzes, work.checks, work.reviews];
    let visits: Vec<_> = visits_with_topics(list(state, "sessions"), all_work.into_iter().flatten());
    let mut next = state.clone();
    for (field, value) in [
        ("topicsExplored", json!(topics)),
        ("topicProfiles", json!(summary.topics)),
        ("strengths", json!(summary.strengths)),
        ("weaknesses", json!(summary.weaknesses)),
        ("sessionsCount", visits.len().into()),
        ("sessions", visits.into()),
        ("feedbackHistory", history.into()),
    ] {
        next[field] = value;
    }
    next
}

/// The last rating of a reply stands: a learner who changes their mind does not count twice.
pub fn standing(feedback: &[Value]) -> Vec<Value> {
    let rated = |entry: &Value| {
        let is_rating = !text(entry, "messageId").is_empty() && entry["source"] != "turn-analysis";
        is_rating.then(|| (entry["sessionId"].clone().to_string(), text(entry, "messageId").to_owned()))
    };
    let mut last: HashMap<_, (f64, usize)> = HashMap::new();
    for (index, entry) in feedback.iter().enumerate() {
        if let Some(reply) = rated(entry) {
            let time = number(entry, "createdAt");
            let known = last.entry(reply).or_insert((time, index));
            if known.0 <= time {
                *known = (time, index);
            }
        }
    }
    let stands = |(index, entry): &(usize, &Value)| rated(entry).is_none_or(|reply| last[&reply].1 == *index);
    feedback.iter().enumerate().filter(stands).map(|(_, entry)| entry.clone()).collect()
}

pub fn merge_feedback(lists: impl IntoIterator<Item = Vec<Value>>) -> Vec<Value> {
    let mut merged = once(lists.into_iter().flatten(), |entry| entry["id"].to_string(), |_, _| true);
    sort_by_time(&mut merged, "createdAt");
    merged
}

/// A conversation that was visited twice has two visits. One that is open in
/// one copy can be closed in the other.
pub fn merge_visits(lists: impl IntoIterator<Item = Vec<Value>>) -> Vec<Value> {
    let key = |visit: &Value| format!("{}:{}", text(visit, "id"), visit["startedAt"]);
    let mut merged =
        once(lists.into_iter().flatten(), key, |visit, known| number(visit, "endedAt") > number(known, "endedAt"));
    sort_by_time(&mut merged, "startedAt");
    merged
}

/// A visit covered what the learner answered or reviewed in that conversation while it was open.
fn visits_with_topics<'a>(visits: &[Value], work: impl Iterator<Item = &'a Value>) -> Vec<Value> {
    let mut by_session: HashMap<&str, Vec<&Value>> = HashMap::new();
    for entry in work.filter(|entry| !text(entry, "sessionId").is_empty() && !text(entry, "topic").is_empty()) {
        by_session.entry(text(entry, "sessionId")).or_default().push(entry);
    }
    let with_topics = |visit: &Value| {
        let end = visit["endedAt"].as_f64().unwrap_or(f64::INFINITY);
        let span = number(visit, "startedAt")..=end;
        let work = by_session.get(text(visit, "id")).into_iter().flatten().copied();
        let mut during: Vec<_> = work.filter(|entry| span.contains(&number(entry, "createdAt"))).collect();
        during.sort_by(|left, right| number(left, "createdAt").total_cmp(&number(right, "createdAt")));
        let covered = list(visit, "topicsCovered").iter().cloned();
        let mut seen = HashSet::new();
        let topics = covered.chain(during.iter().map(|entry| entry["topic"].clone()));
        let topics: Vec<_> = topics.filter(|topic| seen.insert(topic.to_string())).collect();
        let mut visit = visit.clone();
        visit["topicsCovered"] = topics.into();
        visit
    };
    visits.iter().map(with_topics).collect()
}

/// What the learner wants to see more or less of. The last word on each thing counts.
pub fn priorities(saved: &[Value]) -> Vec<Value> {
    let read = |entry: &Value| {
        let (target, kind, priority) = (text(entry, "targetId"), text(entry, "targetType"), text(entry, "priority"));
        let is_right = !is_blank(target)
            && ["deck", "verification", "topic"].contains(&kind)
            && ["focus", "maintain", "low"].contains(&priority)
            && entry["updatedAt"].is_number();
        is_right.then(
            || json!({ "targetId": target, "targetType": kind, "priority": priority, "updatedAt": entry["updatedAt"] }),
        )
    };
    let is_later = |entry: &Value, known: &Value| number(entry, "updatedAt") >= number(known, "updatedAt");
    let mut merged = once(saved.iter().filter_map(read), priority_key, is_later);
    sort_by_time(&mut merged, "updatedAt");
    merged
}

/// A topic keeps its priority however its name is written.
fn priority_key(entry: &Value) -> String {
    let (kind, target) = (text(entry, "targetType"), text(entry, "targetId"));
    format!("{kind}:{}", if kind == "topic" { topic::key(target) } else { target.to_owned() })
}

/// Sets what the learner wants to see more or less of.
pub fn prioritize(state: &mut Value, kind: &str, target: &str, priority: &str, now: i64) {
    let entry = json!({ "targetId": target, "targetType": kind, "priority": priority, "updatedAt": now });
    let mut kept = list(state, "studyPriorities").to_vec();
    kept.retain(|known| priority_key(known) != priority_key(&entry));
    kept.push(entry);
    state["studyPriorities"] = kept.into();
}

pub(super) fn belief_key(belief: &Value) -> String {
    format!("{}:{}", text(belief, "category"), text(belief, "value").to_lowercase())
}

/// Whether it quotes the learner. Older versions kept what the tutor claimed without a check.
pub fn is_quoted(belief: &Value) -> bool {
    belief["quotedFrom"].is_object()
}

/// What quotes the learner outranks what does not, then what they said outranks
/// what was only observed; between equals, the later one.
pub fn merge_beliefs(lists: impl IntoIterator<Item = Vec<Value>>) -> Vec<Value> {
    let replaces = |belief: &Value, known: &Value| {
        if is_quoted(belief) != is_quoted(known) {
            is_quoted(belief)
        } else if known["source"] == belief["source"] {
            number(belief, "updatedAt") > number(known, "updatedAt")
        } else {
            belief["source"] == "explicit"
        }
    };
    once(lists.into_iter().flatten(), belief_key, replaces)
}

/// Something about the learner that Keating should remember.
#[derive(Debug, Clone, Copy)]
pub struct Belief<'a> {
    pub category: &'a str,
    pub value: &'a str,
    /// The learner said it. Otherwise it was only observed.
    pub is_explicit: bool,
    /// Their exact words, from the conversation.
    pub evidence: &'a str,
    pub confidence: Option<f64>,
    pub conversation: &'a [Message],
}

/// Remembers something about the learner and gives it back as it is kept now.
/// Only what quotes a message of theirs is kept. `id` is for a new entry.
pub fn remember(
    state: &mut Value,
    belief: Belief,
    session: Option<&str>,
    id: &str,
    now: i64,
) -> Result<Value, &'static str> {
    let value = cut(trim(belief.value), 240);
    let evidence = trim(belief.evidence);
    if value.is_empty() || evidence.is_empty() {
        return Err("A profile belief needs both a value and supporting evidence.");
    }
    if length(evidence) > 500 {
        return Err("Quote at most 500 characters of what the learner wrote.");
    }
    let Some(quoted) = belief.conversation.iter().rfind(|message| words::is_quoted(message, evidence)) else {
        return Err(
            "Nothing was saved. The evidence must be an exact quote from a message the learner wrote in this chat, \
                    not a summary, a file, a quiz report or your own words.",
        );
    };
    let mut quoted_from = Map::new();
    quoted_from.extend(session.map(|session| ("sessionId".to_owned(), session.into())));
    quoted_from.extend(quoted.timestamp().map(|written| ("messageAt".to_owned(), written.into())));
    if !state["profileBeliefs"].is_array() {
        state["profileBeliefs"] = json!([]);
    }
    let beliefs = state["profileBeliefs"].as_array_mut().expect("the beliefs are a list");
    let source = if belief.is_explicit { "explicit" } else { "observed" };
    let asked =
        belief.confidence.filter(|confidence| confidence.is_finite()).map(|confidence| confidence.clamp(0.0, 1.0));
    let confidence = if belief.is_explicit { 1.0 } else { asked.unwrap_or(0.45).min(0.65) };
    let key = belief_key(&json!({ "category": belief.category, "value": value }));
    if let Some(known) = beliefs.iter_mut().find(|known| belief_key(known) == key) {
        // The learner's own words stay the evidence for what they said.
        if known["source"] != "explicit" || !is_quoted(known) || belief.is_explicit {
            known["source"] = source.into();
            // What was never checked lends the new note no confidence.
            let before = if is_quoted(known) { number(known, "confidence") } else { 0.0 };
            known["confidence"] = crate::json::number(before.max(confidence));
            known["evidence"] = evidence.into();
            known["quotedFrom"] = quoted_from.into();
            known["updatedAt"] = now.into();
        }
        return Ok(known.clone());
    }
    beliefs.push(json!({
        "id": id,
        "category": belief.category,
        "value": value,
        "source": source,
        "confidence": crate::json::number(confidence),
        "evidence": evidence,
        "createdAt": now,
        "updatedAt": now,
        "quotedFrom": quoted_from,
    }));
    Ok(beliefs.last().cloned().unwrap_or_default())
}

/// The learner opened a conversation. A visit that is still open goes on.
pub fn begin_visit(state: &mut Value, session: Option<&str>, now: i64) {
    let mut visits = list(state, "sessions").to_vec();
    let is_open = |visit: &Value| number(visit, "endedAt") == 0.0;
    let current = match session {
        Some(session) => visits.iter().find(|visit| visit["id"] == session && is_open(visit)),
        None => visits.last(),
    };
    if !current.is_some_and(is_open) {
        let mut visit = Map::new();
        visit.extend(session.map(|session| ("id".to_owned(), session.into())));
        visit.insert("startedAt".into(), now.into());
        visit.insert("topicsCovered".into(), json!([]));
        visits.push(visit.into());
    }
    state["sessions"] = visits.into();
    state["lastSessionAt"] = now.into();
}

/// The learner left a conversation. Whether there was an open visit.
pub fn end_visit(state: &mut Value, session: Option<&str>, now: i64) -> bool {
    let visits = state["sessions"].as_array_mut().map_or(&mut [][..], Vec::as_mut_slice);
    let is_open = |visit: &&mut Value| number(visit, "endedAt") == 0.0;
    let current = match session {
        Some(session) => visits.iter_mut().rev().find(|visit| visit["id"] == session && is_open(visit)),
        None => visits.last_mut().filter(is_open),
    };
    current.map(|visit| visit["endedAt"] = now.into()).is_some()
}

/// Two copies of the record, from this app and from another, as one. What
/// follows from the work must be made anew afterwards.
pub fn merge(ours: &Value, theirs: &Value) -> Value {
    let (ours, theirs) = (normalize(ours), normalize(theirs));
    let both = |field: &str| [list(&ours, field).to_vec(), list(&theirs, field).to_vec()];
    let last = number(&ours, "lastSessionAt").max(number(&theirs, "lastSessionAt"));
    let mut merged = ours.clone();
    let theirs_only = theirs.as_object().into_iter().flatten().filter(|(name, _)| ours.get(name.as_str()).is_none());
    for (name, value) in theirs_only {
        merged[name.as_str()] = value.clone();
    }
    merged["topicsExplored"] = both("topicsExplored").concat().into();
    merged["feedbackHistory"] = merge_feedback(both("feedbackHistory")).into();
    merged["sessions"] = merge_visits(both("sessions")).into();
    merged["profileBeliefs"] = merge_beliefs(both("profileBeliefs")).into();
    merged["studyPriorities"] = priorities(&both("studyPriorities").concat()).into();
    if last > 0.0 {
        merged["lastSessionAt"] = crate::json::number(last);
    }
    forget::join(&mut merged, &theirs);
    merged
}
