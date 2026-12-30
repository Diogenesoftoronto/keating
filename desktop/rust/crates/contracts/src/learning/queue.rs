//! What comes back to the learner, and what matters most to them: decks, open
//! checks, and topics that need another look. The Rust version of
//! `web/src/keating/coming-up.ts`.

use std::{cmp::Ordering, collections::HashMap};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{cards::Deck, list, number, text};
use crate::{
    text::{is_space, trim},
    topic,
};

const MILLIS_PER_DAY: i64 = 86_400_000;

/// How much a thing matters to the learner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Focus,
    Maintain,
    Low,
}

impl Priority {
    pub const ALL: [Self; 3] = [Self::Focus, Self::Maintain, Self::Low];

    /// Its name in the learner's record.
    pub fn key(self) -> &'static str {
        match self {
            Self::Focus => "focus",
            Self::Maintain => "maintain",
            Self::Low => "low",
        }
    }

    fn read(key: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|priority| priority.key() == key)
    }
}

/// What an entry stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Deck,
    /// An open check.
    Verification,
    Topic,
}

impl Target {
    /// Its name in the learner's record.
    pub fn key(self) -> &'static str {
        match self {
            Self::Deck => "deck",
            Self::Verification => "verification",
            Self::Topic => "topic",
        }
    }
}

/// Who put an entry where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Learner,
    Recommended,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub target_id: String,
    pub target_type: Target,
    pub priority: Priority,
    pub priority_source: Source,
    pub title: String,
    pub topic: String,
    pub description: String,
    pub due_count: usize,
    pub overdue_count: usize,
    pub next_due_at: Option<i64>,
    pub estimated_minutes: usize,
    pub weak_concepts: Vec<String>,
    pub card_count: usize,
    pub created_at: i64,
}

/// Everything that is coming, the most urgent first.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Queue {
    pub items: Vec<Item>,
    pub due_card_count: usize,
    pub overdue_card_count: usize,
    pub estimated_minutes: usize,
    /// The decks to go through now, in the order in which to do it.
    pub due_deck_ids: Vec<String>,
}

/// Where the learner put things, and what they find hard.
struct Known<'a> {
    priorities: HashMap<String, Priority>,
    topics: HashMap<String, &'a Value>,
}

impl Known<'_> {
    fn priority(&self, target: Target, id: &str, recommended: Priority) -> (Priority, Source) {
        let saved = self.priorities.get(&priority_key(target.key(), id));
        saved.map_or((recommended, Source::Recommended), |saved| (*saved, Source::Learner))
    }

    fn challenges(&self, topic: &str) -> Vec<String> {
        self.topics.get(&topic::key(topic)).copied().map(challenges).unwrap_or_default()
    }
}

fn challenges(profile: &Value) -> Vec<String> {
    list(profile, "reportedChallenges").iter().filter_map(Value::as_str).map(str::to_owned).collect()
}

/// A topic keeps its priority however its name is written.
fn priority_key(target: &str, id: &str) -> String {
    format!("{target}:{}", if target == "topic" { topic::key(id) } else { id.to_owned() })
}

fn urgency(left: &Item, right: &Item) -> Ordering {
    let next = |item: &Item| item.next_due_at.unwrap_or(i64::MAX);
    right
        .overdue_count
        .cmp(&left.overdue_count)
        .then_with(|| right.due_count.cmp(&left.due_count))
        .then_with(|| next(left).cmp(&next(right)))
        .then_with(|| by_name(&left.title, &right.title))
}

/// As in a book's index: capitals make no difference, unless nothing else does.
pub fn by_name(left: &str, right: &str) -> Ordering {
    left.to_lowercase().cmp(&right.to_lowercase()).then_with(|| right.cmp(left))
}

/// The first thing that a check asks, without the sign in front of it.
fn first_line(checklist: &str) -> &str {
    let line = trim(checklist).split('\n').find(|line| !line.is_empty()).unwrap_or_default();
    line.trim_start_matches(|letter: char| {
        is_space(letter) || letter.is_ascii_digit() || matches!(letter, '-' | '*' | '.' | ')')
    })
}

impl Queue {
    /// `checks` are the saved verifications, and `learner` is the learner's record.
    pub fn new(decks: &[Deck], checks: &[Value], learner: &Value, now: i64) -> Self {
        let priorities = list(learner, "studyPriorities").iter().filter_map(|record| {
            let key = priority_key(text(record, "targetType"), text(record, "targetId"));
            Some((key, Priority::read(text(record, "priority"))?))
        });
        let profiles = list(learner, "topicProfiles");
        let known = Known {
            priorities: priorities.collect(),
            topics: profiles.iter().map(|profile| (topic::key(text(profile, "topic")), profile)).collect(),
        };
        let mut items: Vec<_> = decks.iter().map(|deck| of_deck(deck, &known, now)).collect();
        items
            .extend(checks.iter().filter(|check| check["completed"] != true).map(|check| of_check(check, &known, now)));
        let has_work = |topic: &str| items.iter().any(|item| topic::key(&item.topic) == topic::key(topic));
        let waiting = profiles.iter().filter(|profile| profile["status"] == "needs-review");
        let topics: Vec<_> = waiting.filter(|profile| !has_work(text(profile, "topic"))).collect();
        items.extend(topics.into_iter().map(|profile| of_topic(profile, &known)));
        items.sort_by(urgency);
        let mut due: Vec<_> =
            items.iter().filter(|item| item.target_type == Target::Deck && item.due_count > 0).collect();
        due.sort_by_key(|item| item.priority);
        let sum = |count: fn(&Item) -> usize| items.iter().map(count).sum();
        Self {
            due_deck_ids: due.into_iter().map(|item| item.target_id.clone()).collect(),
            due_card_count: sum(|item| item.due_count),
            overdue_card_count: sum(|item| item.overdue_count),
            estimated_minutes: sum(|item| if item.due_count > 0 { item.estimated_minutes } else { 0 }),
            items,
        }
    }

    /// What the learner put into one lane, or what Keating suggests for it.
    pub fn lane(&self, priority: Priority) -> impl Iterator<Item = &Item> {
        self.items.iter().filter(move |item| item.priority == priority)
    }
}

fn of_deck(deck: &Deck, known: &Known, now: i64) -> Item {
    let due = || deck.cards.iter().filter(|card| card.srs.is_due(now));
    let due_count = due().count();
    let recommended = if due_count > 0 { Priority::Focus } else { Priority::Maintain };
    let (priority, priority_source) = known.priority(Target::Deck, &deck.id, recommended);
    let description = deck.description.as_deref().map(trim).filter(|description| !description.is_empty());
    Item {
        id: format!("deck:{}", deck.id),
        target_id: deck.id.clone(),
        target_type: Target::Deck,
        priority,
        priority_source,
        title: deck.title.clone(),
        topic: deck.topic.clone(),
        description: description.unwrap_or("Spaced-repetition deck").to_owned(),
        due_count,
        overdue_count: due().filter(|card| card.srs.due_at < now - MILLIS_PER_DAY).count(),
        next_due_at: deck.cards.iter().map(|card| card.srs.due_at).min(),
        estimated_minutes: minutes(due_count).max(1),
        weak_concepts: known.challenges(&deck.topic),
        card_count: deck.cards.len(),
        created_at: deck.created_at,
    }
}

/// So long it takes to go through some cards: five minutes for four of them.
fn minutes(cards: usize) -> usize {
    (cards * 5).div_ceil(4)
}

fn of_check(check: &Value, known: &Known, now: i64) -> Item {
    let (id, topic, created_at) = (text(check, "id"), text(check, "topic"), number(check, "createdAt") as i64);
    let recommended = if now - created_at >= 7 * MILLIS_PER_DAY { Priority::Focus } else { Priority::Maintain };
    let (priority, priority_source) = known.priority(Target::Verification, id, recommended);
    let first = first_line(text(check, "checklist"));
    Item {
        id: format!("verification:{id}"),
        target_id: id.to_owned(),
        target_type: Target::Verification,
        priority,
        priority_source,
        title: format!("{topic} check"),
        topic: topic.to_owned(),
        description: if first.is_empty() { "Open knowledge check" } else { first }.to_owned(),
        due_count: 0,
        overdue_count: 0,
        next_due_at: None,
        estimated_minutes: 5,
        weak_concepts: known.challenges(topic),
        card_count: 0,
        created_at,
    }
}

fn of_topic(profile: &Value, known: &Known) -> Item {
    let topic = text(profile, "topic");
    let (priority, priority_source) = known.priority(Target::Topic, topic, Priority::Focus);
    Item {
        id: format!("topic:{topic}"),
        target_id: topic.to_owned(),
        target_type: Target::Topic,
        priority,
        priority_source,
        title: topic.to_owned(),
        topic: topic.to_owned(),
        description: "Needs a fresh retrieval check".to_owned(),
        due_count: 0,
        overdue_count: 0,
        next_due_at: None,
        estimated_minutes: 8,
        weak_concepts: challenges(profile),
        card_count: 0,
        created_at: number(profile, "lastEvidenceAt") as i64,
    }
}
