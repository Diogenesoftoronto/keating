//! Flashcards as the web app keeps them. The Rust version of
//! `web/src/keating/srs.ts` and `flashcard-types.ts`. The schedule is that of
//! `crate::srs`, with moments in milliseconds.

use std::collections::HashSet;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    json,
    number::{self, round},
    srs::Rating,
    text::{length, trim},
};

/// A due date that no review can reach, for a card that is suspended in Anki. It has its place in the deck, and nothing
/// asks for it.
pub const NEVER_DUE: i64 = 32_503_680_000_000;
const MILLIS_PER_DAY: f64 = 86_400_000.0;
const AGAIN_MILLIS: i64 = 600_000;
const MIN_EASE: f64 = 1.3;
const MIN_SIDE: usize = 3;
const MAX_CARDS: usize = 200;

/// When a card comes back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Schedule {
    #[serde(serialize_with = "number::write")]
    pub ease: f64,
    #[serde(serialize_with = "number::write")]
    pub interval_days: f64,
    #[serde(deserialize_with = "whole")]
    pub reps: i64,
    #[serde(deserialize_with = "whole")]
    pub lapses: i64,
    #[serde(deserialize_with = "whole")]
    pub due_at: i64,
    /// Zero for a card that nobody has seen yet.
    #[serde(deserialize_with = "whole")]
    pub last_reviewed_at: i64,
    pub last_rating: Option<Rating>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

/// JavaScript has one kind of number, and a time can come with a fraction.
fn whole<'de, D: Deserializer<'de>>(reader: D) -> Result<i64, D::Error> {
    f64::deserialize(reader).map(|number| number as i64)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub next: Schedule,
    #[serde(serialize_with = "number::write")]
    pub applied_interval_days: f64,
    pub is_lapse: bool,
}

impl Default for Schedule {
    fn default() -> Self {
        Self::new(0)
    }
}

impl Schedule {
    /// A new card is due at once.
    pub fn new(now: i64) -> Self {
        Self {
            ease: 2.5,
            interval_days: 0.0,
            reps: 0,
            lapses: 0,
            due_at: now,
            last_reviewed_at: 0,
            last_rating: None,
            rest: Map::new(),
        }
    }

    pub fn is_due(&self, now: i64) -> bool {
        self.due_at <= now
    }

    /// The card is not asked for until the learner takes it up again.
    pub fn is_paused(&self) -> bool {
        self.due_at >= NEVER_DUE
    }

    pub fn review(&self, rating: Rating, now: i64) -> Outcome {
        let mut next = Self { last_reviewed_at: now, last_rating: Some(rating), ..self.clone() };
        if rating == Rating::Again {
            next.lapses += 1;
            next.reps = 0;
            next.interval_days = 0.0;
            next.ease = MIN_EASE.max(self.ease - 0.2);
            next.due_at = now + AGAIN_MILLIS;
            return Outcome { next, applied_interval_days: 0.0, is_lapse: true };
        }
        let change = match rating {
            Rating::Hard => -0.15,
            Rating::Easy => 0.15,
            _ => 0.0,
        };
        next.ease = MIN_EASE.max(self.ease + change);
        next.reps += 1;
        let grown = round(self.interval_days * next.ease).max(1.0);
        next.interval_days = match (next.reps, rating) {
            (1, _) => 1.0,
            (2, _) => 6.0,
            (_, Rating::Hard) => round(grown * 0.8).max(1.0),
            (_, Rating::Easy) => round(grown * 1.3).max(1.0),
            _ => grown,
        };
        next.due_at = in_days(now, next.interval_days);
        Outcome { applied_interval_days: next.interval_days, next, is_lapse: false }
    }

    /// A review for which a screen has given the card these days and this ease already.
    pub fn reported(&self, rating: Rating, days: f64, ease: f64, now: i64) -> Outcome {
        let Outcome { next, is_lapse, .. } = self.review(rating, now);
        let due_at = if is_lapse { next.due_at } else { in_days(now, days) };
        Outcome { next: Self { ease, interval_days: days, due_at, ..next }, applied_interval_days: days, is_lapse }
    }
}

fn in_days(now: i64, days: f64) -> i64 {
    now.saturating_add((days * MILLIS_PER_DAY) as i64)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub front: String,
    pub back: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    pub srs: Schedule,
    #[serde(deserialize_with = "whole")]
    pub created_at: i64,
    #[serde(deserialize_with = "whole")]
    pub updated_at: i64,
    #[serde(flatten)]
    pub(super) rest: Map<String, Value>,
}

impl Card {
    pub fn new(id: &str, side: Sides, now: i64) -> Self {
        Self {
            id: id.to_owned(),
            front: side.front,
            back: side.back,
            tags: side.tags,
            srs: Schedule::new(now),
            created_at: now,
            updated_at: now,
            rest: Map::new(),
        }
    }

    /// A card from an Anki deck is plain text. Any other card is Markdown, and
    /// so is one of Keating's own that came back from Anki.
    pub fn is_plain_text(&self) -> bool {
        let note = self.rest.get("anki").map(|anki| anki["noteGuid"].as_str().unwrap_or_default());
        note.is_some_and(|note| !note.starts_with("keating-"))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deck {
    pub id: String,
    pub topic: String,
    #[serde(default)]
    pub slug: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub cards: Vec<Card>,
    #[serde(deserialize_with = "whole")]
    pub created_at: i64,
    #[serde(deserialize_with = "whole")]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(flatten)]
    pub(super) rest: Map<String, Value>,
}

/// How far the cards of a deck are.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total: usize,
    pub due_now: usize,
    /// Never recalled yet.
    pub fresh: usize,
    pub learning: usize,
    pub review: usize,
    pub mature: usize,
}

impl Deck {
    pub fn new(id: &str, topic: &str, slug: &str, title: &str, cards: Vec<Card>, now: i64) -> Self {
        Self {
            id: id.to_owned(),
            topic: topic.to_owned(),
            slug: slug.to_owned(),
            title: title.to_owned(),
            description: None,
            cards,
            created_at: now,
            updated_at: now,
            session_id: None,
            rest: Map::new(),
        }
    }

    pub fn stats(&self, now: i64) -> Stats {
        let mut stats = Stats { total: self.cards.len(), ..Stats::default() };
        for card in &self.cards {
            stats.due_now += usize::from(card.srs.is_due(now));
            *match card.srs.interval_days {
                _ if card.srs.reps == 0 => &mut stats.fresh,
                days if days < 21.0 => &mut stats.learning,
                days if days < 90.0 => &mut stats.review,
                _ => &mut stats.mature,
            } += 1;
        }
        stats
    }

    /// When the first of its cards comes back. Nothing when none is scheduled: a paused card is not.
    pub fn next_due(&self) -> Option<i64> {
        self.cards.iter().filter(|card| !card.srs.is_paused()).map(|card| card.srs.due_at).min()
    }

    /// Gives a card its new schedule, and makes the record of the review.
    pub fn take_review(
        &mut self,
        card: &str,
        id: &str,
        rating: Rating,
        outcome: &Outcome,
        now: i64,
        session: Option<&str>,
    ) -> Value {
        let Outcome { next, applied_interval_days, is_lapse } = outcome;
        let mut review = json!({
            "id": id,
            "deckId": self.id,
            "cardId": card,
            "topic": self.topic,
            "slug": self.slug,
            "rating": rating,
            "appliedIntervalDays": json::number(*applied_interval_days),
            "easeAfter": json::number(next.ease),
            "previousIntervalDays": 0,
            "nextDueAt": next.due_at,
            "repetitionsAfter": next.reps,
            "lapsesAfter": next.lapses,
            "isLapse": is_lapse,
            "createdAt": now,
        });
        if let Some(session) = session {
            review["sessionId"] = session.into();
        }
        if let Some(card) = self.cards.iter_mut().find(|known| known.id == card) {
            review["previousIntervalDays"] = json::number(card.srs.interval_days);
            (card.srs, card.updated_at) = (next.clone(), now);
        }
        self.updated_at = now;
        review
    }

    /// The cards to go through now. Those that were forgotten before come first, then those that wait longest.
    pub fn due(&self, now: i64) -> Vec<&Card> {
        let mut due: Vec<_> = self.cards.iter().filter(|card| card.srs.is_due(now)).collect();
        due.sort_by_key(|card| (card.srs.lapses == 0, card.srs.due_at));
        due
    }
}

/// What the tutor wrote on a card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Sides {
    pub front: String,
    pub back: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

/// Checks the cards that the tutor wants to make. The sentence of a refusal is for the tutor.
pub fn check_draft(cards: &Value) -> Result<Vec<Sides>, String> {
    let Some(cards) = cards.as_array() else {
        return Err("Pass `cards` as an array of {front, back} objects you author yourself.".into());
    };
    if cards.len() < 2 {
        return Err("Author at least 2 cards. Reuse specific facts/concepts from the lesson.".into());
    }
    if cards.len() > MAX_CARDS {
        return Err(format!("Too many cards ({}). Cap is {MAX_CARDS} per deck.", cards.len()));
    }
    let mut fronts = HashSet::new();
    let check = |(index, card): (usize, &Value)| {
        let number = index + 1;
        if !card.is_object() && !card.is_array() {
            return Err(format!("Card #{number} is not an object."));
        }
        let side = |name: &str| trim(card[name].as_str().unwrap_or_default()).to_owned();
        let (front, back) = (side("front"), side("back"));
        for (name, text) in [("front", &front), ("back", &back)] {
            if length(text) < MIN_SIDE {
                return Err(format!("Card #{number} {name} is too short (min {MIN_SIDE} chars)."));
            }
        }
        if !fronts.insert(front.to_lowercase()) {
            return Err(format!("Duplicate front text on card #{number}. Author distinct cards."));
        }
        let tags = card["tags"].as_array().into_iter().flatten().filter_map(Value::as_str).map(trim);
        let tags: Vec<_> = tags.filter(|tag| !tag.is_empty()).map(str::to_owned).collect();
        Ok(Sides { front, back, tags: Some(tags).filter(|tags| !tags.is_empty()) })
    };
    cards.iter().enumerate().map(check).collect()
}
