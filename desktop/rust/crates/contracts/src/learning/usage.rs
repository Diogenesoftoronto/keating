//! What the learning page says about a learner's days: lessons, messages and
//! cost over a chosen time, what each model had of it, what the lessons were
//! about, and what the learner said of the answers. The rules of
//! `web/src/keating/usage-summary.ts`, and of `usage-chart-data.ts` and
//! `usage-topic-groups.ts` in `web/src/components`.
//!
//! A lesson counts where it was last active.

use std::{
    collections::{BTreeSet, HashMap},
    sync::LazyLock,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{list, number, text as said};
use crate::{
    number::{round, write},
    session::SessionSummary,
    text::{compare_names, trim},
    time,
};

const DAY: i64 = 86_400_000;
/// A lesson that nobody ended is drawn no longer than this.
const OPEN_LESSON: f64 = 30.0 * 60_000.0;

/// The time that the page looks back on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Range {
    #[serde(rename = "7d")]
    Week,
    #[default]
    #[serde(rename = "30d")]
    Month,
    #[serde(rename = "90d")]
    Quarter,
    #[serde(rename = "all")]
    All,
}

impl Range {
    pub const EVERY: [Self; 4] = [Self::Week, Self::Month, Self::Quarter, Self::All];
    /// Where the choice is kept.
    pub const KEPT_AS: &str = "keating:usage-range:v1";

    /// As it is kept.
    pub fn name(self) -> &'static str {
        match self {
            Self::Week => "7d",
            Self::Month => "30d",
            Self::Quarter => "90d",
            Self::All => "all",
        }
    }

    /// The time with this name, or the one that the page begins with.
    pub fn named(name: &str) -> Self {
        Self::EVERY.into_iter().find(|range| range.name() == name).unwrap_or_default()
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Week => "7 days",
            Self::Month => "30 days",
            Self::Quarter => "90 days",
            Self::All => "All time",
        }
    }

    pub fn days(self) -> Option<i64> {
        match self {
            Self::Week => Some(7),
            Self::Month => Some(30),
            Self::Quarter => Some(90),
            Self::All => None,
        }
    }

    /// Whether a lesson was last active in this time.
    pub fn has(self, session: &SessionSummary, now: i64) -> bool {
        let Some(days) = self.days() else { return true };
        let at = active_at(session);
        at > now - days * DAY && at <= now
    }

    /// The same for the time of equal length before this one.
    fn had(self, session: &SessionSummary, now: i64) -> bool {
        self.days().is_some_and(|days| self.has(session, now - days * DAY))
    }
}

/// When a lesson was last active, in milliseconds. Zero when that cannot be read.
pub fn active_at(session: &SessionSummary) -> i64 {
    time::parse(session.last_modified()).unwrap_or_default()
}

/// A count or a cost as it was reported. What is not one counts nothing.
fn count(value: &Value) -> f64 {
    value.as_f64().filter(|number| number.is_finite() && *number > 0.0).unwrap_or_default()
}

/// Everything that went in and out. Some providers report no total.
pub fn tokens(session: &SessionSummary) -> f64 {
    let usage = session.get("usage");
    let total = count(&usage["totalTokens"]);
    if total > 0.0 { total } else { count(&usage["input"]) + count(&usage["output"]) }
}

fn cost(session: &SessionSummary) -> f64 {
    count(&session.get("usage")["cost"]["total"])
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub sessions: usize,
    #[serde(serialize_with = "write")]
    pub messages: f64,
    #[serde(serialize_with = "write")]
    pub input_tokens: f64,
    #[serde(serialize_with = "write")]
    pub output_tokens: f64,
    #[serde(serialize_with = "write")]
    pub cached_tokens: f64,
    #[serde(serialize_with = "write")]
    pub tokens: f64,
    #[serde(serialize_with = "write")]
    pub cost: f64,
    pub active_days: usize,
}

impl Totals {
    /// `day` names the day of a moment where the learner is.
    pub fn of<'a>(sessions: impl IntoIterator<Item = &'a SessionSummary>, day: impl Fn(i64) -> i64) -> Self {
        let mut days = BTreeSet::new();
        let mut totals = Self::default();
        for session in sessions {
            let usage = session.get("usage");
            totals.sessions += 1;
            totals.messages += count(session.get("messageCount"));
            totals.input_tokens += count(&usage["input"]);
            totals.output_tokens += count(&usage["output"]);
            totals.cached_tokens += count(&usage["cacheRead"]);
            totals.tokens += tokens(session);
            totals.cost += cost(session);
            days.extend(Some(active_at(session)).filter(|at| *at != 0).map(&day));
        }
        totals.active_days = days.len();
        totals
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Window {
    pub range: Range,
    pub current: Totals,
    /// The time of equal length before it. All time has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous: Option<Totals>,
}

impl Window {
    pub fn new(sessions: &[SessionSummary], range: Range, now: i64, day: impl Fn(i64) -> i64) -> Self {
        let current = Totals::of(sessions.iter().filter(|session| range.has(session, now)), &day);
        let before = || Totals::of(sessions.iter().filter(|session| range.had(session, now)), &day);
        Self { range, current, previous: range.days().map(|_| before()) }
    }
}

/// The change against the time before, in words. Nothing when there is nothing to compare with.
pub fn change(current: f64, previous: Option<f64>, range: &str) -> Option<String> {
    let previous = previous?;
    if previous == 0.0 {
        return (current != 0.0).then(|| format!("None in the previous {range}"));
    }
    if current == previous {
        return Some(format!("Same as the previous {range}"));
    }
    let percent = round((current - previous).abs() / previous * 100.0);
    if percent == 0.0 {
        return Some(format!("About the same as the previous {range}"));
    }
    let share = if percent > 999.0 { "More than 10×".to_owned() } else { format!("{percent}%") };
    Some(format!("{share} {} than the previous {range}", if current > previous { "more" } else { "less" }))
}

/// What one model had of the time.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Spent {
    pub key: String,
    pub label: String,
    pub sessions: usize,
    #[serde(serialize_with = "write")]
    pub messages: f64,
    #[serde(serialize_with = "write")]
    pub tokens: f64,
    #[serde(serialize_with = "write")]
    pub cost: f64,
    /// Of the cost, or of the tokens when nothing had a price.
    #[serde(serialize_with = "write")]
    pub share: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Basis {
    Cost,
    Tokens,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Spending {
    pub rows: Vec<Spent>,
    pub basis: Basis,
}

impl Spending {
    pub fn of<'a>(sessions: impl IntoIterator<Item = &'a SessionSummary>) -> Self {
        let mut places = HashMap::new();
        let mut rows: Vec<Spent> = Vec::new();
        for session in sessions {
            let named = |field: &str| session.get(field).as_str();
            let id = named("modelId").or(named("modelName")).filter(|id| !id.is_empty());
            let provider = named("modelProvider").unwrap_or_default();
            let key = id.map_or_else(|| "unknown".to_owned(), |id| format!("{provider}:{id}"));
            let place = *places.entry(key.clone()).or_insert(rows.len());
            if place == rows.len() {
                let label = named("modelName").or(named("modelId")).unwrap_or("Model not recorded").to_owned();
                rows.push(Spent { key, label, sessions: 0, messages: 0.0, tokens: 0.0, cost: 0.0, share: 0.0 });
            }
            let row = &mut rows[place];
            row.sessions += 1;
            row.messages += count(session.get("messageCount"));
            row.tokens += tokens(session);
            row.cost += cost(session);
        }
        let (all_cost, all_tokens) =
            rows.iter().fold((0.0, 0.0), |(cost, tokens), row| (cost + row.cost, tokens + row.tokens));
        let basis = if all_cost > 0.0 { Basis::Cost } else { Basis::Tokens };
        for row in &mut rows {
            row.share = match basis {
                Basis::Cost => row.cost / all_cost,
                Basis::Tokens if all_tokens > 0.0 => row.tokens / all_tokens,
                Basis::Tokens => 0.0,
            };
        }
        rows.sort_by(|left, right| {
            let by_share = right.share.total_cmp(&left.share).then(right.sessions.cmp(&left.sessions));
            by_share.then_with(|| compare_names(&left.label, &right.label))
        });
        Self { rows, basis }
    }
}

/// The part of the page that a topic belongs to. The web app's own list is recorded in `desktop/contract`.
#[derive(Debug, Deserialize)]
pub struct Category {
    pub key: String,
    pub label: String,
    pub domain: Domain,
    keywords: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct Domain {
    pub key: String,
    pub label: String,
}

static CATEGORIES: LazyLock<Vec<Category>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../../contract/topic-categories.json"))
        .expect("the subjects are a list")
});

/// Where topics are kept that the web app had filed by a model: their names to the keys of categories.
pub const ASSIGNMENTS: &str = "keating:topic-category-assignments";

/// The category of a topic: as it was filed before, else by the words in it. The last category takes the rest.
pub fn category(topic: &str, assignments: &Value) -> &'static Category {
    let spaced = topic.to_lowercase().replace(['-', '_'], " ");
    let name = spaced.split(crate::text::is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    let (rest, known) = CATEGORIES.split_last().expect("there are categories");
    if name.is_empty() {
        return rest;
    }
    let filed = assignments[&*name].as_str().and_then(|key| CATEGORIES.iter().find(|category| category.key == key));
    let has_word = |category: &&Category| category.keywords.iter().any(|word| name.contains(&**word));
    filed.or_else(|| known.iter().find(has_word)).unwrap_or(rest)
}

/// The topics of one category, with how much was made for each.
#[derive(Debug, Clone)]
pub struct Group {
    pub category: &'static Category,
    pub count: usize,
    pub topics: Vec<(String, usize)>,
}

/// Counts what was made, one topic for each thing.
pub fn groups<'a>(topics: impl IntoIterator<Item = &'a str>, assignments: &Value) -> Vec<Group> {
    let mut groups: Vec<Group> = Vec::new();
    for topic in topics.into_iter().map(trim).filter(|topic| !topic.is_empty()) {
        let category = category(topic, assignments);
        let place = groups.iter().position(|group| group.category.key == category.key).unwrap_or(groups.len());
        if place == groups.len() {
            groups.push(Group { category, count: 0, topics: Vec::new() });
        }
        let group = &mut groups[place];
        group.count += 1;
        match group.topics.iter_mut().find(|(known, _)| known.to_lowercase() == topic.to_lowercase()) {
            Some((_, count)) => *count += 1,
            None => group.topics.push((topic.to_owned(), 1)),
        }
    }
    for group in &mut groups {
        group.topics.sort_by(|left, right| right.1.cmp(&left.1).then_with(|| compare_names(&left.0, &right.0)));
    }
    let by_label = |left: &Group, right: &Group| compare_names(&left.category.label, &right.category.label);
    groups.sort_by(|left, right| right.count.cmp(&left.count).then_with(|| by_label(left, right)));
    groups
}

/// A subject with its parts: domains, their categories, and the topics in those.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Branch {
    pub key: String,
    pub label: String,
    pub count: usize,
    pub children: Vec<Self>,
}

pub fn tree(groups: &[Group]) -> Branch {
    let mut root = Branch { key: "root".into(), label: "All Topics".into(), count: 0, children: Vec::new() };
    for group in groups {
        let Domain { key, label } = &group.category.domain;
        let place = root.children.iter().position(|domain| domain.key == *key).unwrap_or(root.children.len());
        if place == root.children.len() {
            root.children.push(Branch { key: key.clone(), label: label.clone(), count: 0, children: Vec::new() });
        }
        let topic = |(name, count): &(String, usize)| Branch {
            key: format!("topic-{name}"),
            label: name.clone(),
            count: *count,
            children: Vec::new(),
        };
        let domain = &mut root.children[place];
        domain.children.push(Branch {
            key: group.category.key.clone(),
            label: group.category.label.clone(),
            count: group.count,
            children: group.topics.iter().map(topic).collect(),
        });
        domain.count += group.count;
        root.count += group.count;
    }
    let most_first = |branches: &mut Vec<Branch>| {
        branches
            .sort_by(|left, right| right.count.cmp(&left.count).then_with(|| compare_names(&left.label, &right.label)));
    };
    most_first(&mut root.children);
    root.children.iter_mut().for_each(|domain| most_first(&mut domain.children));
    root
}

/// What learners can say of an answer, in the order of the page.
pub const SAID: [(&str, &str); 3] =
    [("thumbs-up", "Helped"), ("thumbs-down", "Did not help"), ("confused", "Confusing")];

/// The remarks with this signal, the newest first.
pub fn remarks<'a>(feedback: &'a [Value], signal: &str) -> Vec<&'a Value> {
    let mut remarks: Vec<_> = feedback.iter().filter(|entry| entry["signal"] == *signal).collect();
    remarks.sort_by(|left, right| number(right, "createdAt").total_cmp(&number(left, "createdAt")));
    remarks
}

/// The topic that a lesson began with, as `learner-state` has it.
pub fn first_topic(lesson: &Value) -> Option<&str> {
    list(lesson, "topicsCovered").iter().filter_map(Value::as_str).map(trim).find(|topic| !topic.is_empty())
}

/// The lessons that a timeline can show: those with a beginning and a topic, the oldest first.
pub fn timeline(lessons: &[Value]) -> Vec<&Value> {
    let mut lessons: Vec<_> =
        lessons.iter().filter(|lesson| lesson["startedAt"].is_number() && first_topic(lesson).is_some()).collect();
    lessons.sort_by(|left, right| number(left, "startedAt").total_cmp(&number(right, "startedAt")));
    lessons
}

/// Where a lesson ends on the timeline.
pub fn shown_end(lesson: &Value, now: f64) -> f64 {
    let start = number(lesson, "startedAt");
    lesson["endedAt"].as_f64().filter(|end| *end >= start).unwrap_or_else(|| now.min(start + OPEN_LESSON))
}

/// Dollars, with more digits while they are few.
pub fn dollars(cost: f64) -> String {
    match cost {
        cost if cost <= 0.0 || cost.is_nan() => "$0".to_owned(),
        cost => format!("${}", crate::number::fixed(cost, if cost < 1.0 { 4 } else { 2 })),
    }
}

/// The first sentence of a lesson, without what an app wrote into it.
pub fn first_sentence(preview: &str) -> String {
    let lower = preview.to_ascii_lowercase();
    let end = ["learner profile:", "feedback:"].iter().filter_map(|mark| lower.find(mark)).min();
    let is_picture = |letter: &char| matches!(letter, '\u{1f300}'..='\u{1faff}' | '\u{2600}'..='\u{27bf}');
    let shown: String = preview[..end.unwrap_or(preview.len())].chars().filter(|letter| !is_picture(letter)).collect();
    let clean = crate::text::collapse(&shown);
    let clean = trim(&clean);
    let stop = clean.char_indices().zip(clean.chars().skip(1));
    let stop = stop.filter(|((_, sign), next)| matches!(sign, '.' | '!' | '?') && *next == ' ').map(|((at, _), _)| at);
    let first = crate::text::cut(&clean[..stop.min().unwrap_or(clean.len())], 220);
    if first.is_empty() { "No preview saved" } else { first }.to_owned()
}

/// The lesson that a remark was made in.
pub fn lesson_of(entry: &Value) -> Option<&str> {
    let own = Some(said(entry, "sessionId")).filter(|id| !id.is_empty());
    own.or_else(|| Some(said(&entry["referent"], "sessionId")).filter(|id| !id.is_empty()))
}
