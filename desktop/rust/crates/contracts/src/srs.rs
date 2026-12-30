//! Spaced repetition: when a card comes back after a rating. The Rust version of
//! `packages/learner-contracts/src/srs.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{number::round, time};

const MILLIS_PER_DAY: f64 = 86_400_000.0;
const AGAIN_MILLIS: f64 = 600_000.0;
const MIN_EASE: f64 = 1.3;

/// How well the learner knew a card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

impl TryFrom<u8> for Rating {
    type Error = &'static str;

    fn try_from(rating: u8) -> Result<Self, Self::Error> {
        Ok(match rating {
            0 => Self::Again,
            1 => Self::Hard,
            2 => Self::Good,
            3 => Self::Easy,
            _ => return Err("SRS rating must be 0, 1, 2, or 3."),
        })
    }
}

impl From<Rating> for u8 {
    fn from(rating: Rating) -> Self {
        rating as Self
    }
}

/// The schedule of one card, as the learner's apps exchange it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CardState {
    pub ease: f64,
    pub interval_days: f64,
    pub repetitions: u64,
    pub lapses: u64,
    pub due_at: String,
    pub last_reviewed_at: Option<String>,
    pub last_rating: Option<Rating>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub next: CardState,
    pub applied_interval_days: f64,
    pub is_lapse: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewEvent {
    pub rating: Rating,
    pub created_at: String,
}

fn millis(moment: &str) -> Result<i64, &'static str> {
    time::parse(moment).ok_or("SRS timestamps must be canonical UTC timestamps.")
}

fn after(moment: &str, millis_later: f64) -> Result<String, &'static str> {
    time::format(millis(moment)?.saturating_add(millis_later as i64)).ok_or("Invalid Date")
}

impl CardState {
    /// A new card is due at once.
    pub fn new(now: &str) -> Result<Self, &'static str> {
        millis(now)?;
        Ok(Self {
            ease: 2.5,
            interval_days: 0.0,
            repetitions: 0,
            lapses: 0,
            due_at: now.to_owned(),
            last_reviewed_at: None,
            last_rating: None,
        })
    }

    /// Reads a stored schedule. Nothing when a field is missing, unknown or impossible.
    pub fn read(value: &Value) -> Option<Self> {
        let has_every_field = value.as_object()?.len() == 7;
        let state = Self::deserialize(value).ok()?;
        (has_every_field && state.is_valid()).then_some(state)
    }

    pub fn is_valid(&self) -> bool {
        let is_moment = |moment: &str| time::parse(moment).is_some();
        let agrees = match (&self.last_reviewed_at, self.last_rating) {
            (None, None) => self.repetitions == 0 && self.interval_days == 0.0,
            (Some(moment), Some(_)) => is_moment(moment),
            _ => false,
        };
        self.ease.is_finite()
            && self.ease >= MIN_EASE
            && self.interval_days.is_finite()
            && self.interval_days >= 0.0
            && is_moment(&self.due_at)
            && agrees
    }

    /// Keating's variant of SM-2.
    pub fn review(&self, rating: Rating, now: &str) -> Result<Review, &'static str> {
        if !self.is_valid() {
            return Err("Cannot schedule an invalid card SRS state.");
        }
        millis(now)?;
        let mut next = Self { last_reviewed_at: Some(now.to_owned()), last_rating: Some(rating), ..self.clone() };
        if rating == Rating::Again {
            next.lapses += 1;
            next.repetitions = 0;
            next.interval_days = 0.0;
            next.ease = MIN_EASE.max(self.ease - 0.2);
            next.due_at = after(now, AGAIN_MILLIS)?;
            return Ok(Review { next, applied_interval_days: 0.0, is_lapse: true });
        }
        next.ease = MIN_EASE.max(
            self.ease
                + match rating {
                    Rating::Hard => -0.15,
                    Rating::Easy => 0.15,
                    _ => 0.0,
                },
        );
        next.repetitions += 1;
        let grown = |factor: f64, days: f64| round(days * factor).max(1.0);
        next.interval_days = match (next.repetitions, rating) {
            (1, _) => 1.0,
            (2, _) => 6.0,
            (_, Rating::Hard) => grown(0.8, grown(next.ease, self.interval_days)),
            (_, Rating::Easy) => grown(1.3, grown(next.ease, self.interval_days)),
            _ => grown(next.ease, self.interval_days),
        };
        next.due_at = after(now, next.interval_days * MILLIS_PER_DAY)?;
        Ok(Review { applied_interval_days: next.interval_days, next, is_lapse: false })
    }

    pub fn is_due(&self, now: &str) -> Result<bool, &'static str> {
        if !self.is_valid() {
            return Err("Cannot inspect an invalid card SRS state.");
        }
        Ok(millis(&self.due_at)? <= millis(now)?)
    }

    /// Goes through a history of reviews again.
    pub fn replay(&self, events: &[ReviewEvent]) -> Result<Self, &'static str> {
        let mut current = self.clone();
        for event in events {
            let moment = time::parse(&event.created_at).ok_or("Cannot replay an invalid SRS event.")?;
            if current.last_reviewed_at.as_deref().and_then(time::parse).is_some_and(|previous| moment < previous) {
                return Err("SRS replay events must be chronological.");
            }
            current = current.review(event.rating, &event.created_at)?.next;
        }
        Ok(current)
    }
}

/// What a review says about how well the learner remembers: a score, and how
/// much it counts. That is more after a longer pause, which is the one before
/// this review; reviews that were saved without it count least.
pub fn evidence(rating: Rating, previous_interval_days: f64) -> (f64, f64) {
    let score = match rating {
        Rating::Again => 0.05,
        // Remembered with difficulty, and not forgotten.
        Rating::Hard => 0.45,
        Rating::Good => 0.75,
        Rating::Easy => 0.9,
    };
    (score, 0.3 + (previous_interval_days.max(0.0) / 21.0).min(0.7))
}

/// When a card comes back, from a stored review.
pub fn due_after_review(created_at: &str, rating: Rating, interval_days: f64) -> Result<String, &'static str> {
    millis(created_at)?;
    if interval_days.fract() != 0.0 || !(0.0..=9_007_199_254_740_991.0).contains(&interval_days) {
        return Err("Cannot calculate due time for an invalid SRS review outcome.");
    }
    match (rating, interval_days) {
        (Rating::Again, 0.0) => after(created_at, AGAIN_MILLIS),
        (Rating::Again, _) => Err("Again reviews must have a zero-day interval."),
        (_, 0.0) => Err("Successful reviews must have a positive whole-day interval."),
        _ => after(created_at, interval_days * MILLIS_PER_DAY),
    }
}

/// A pause between two reviews, short enough for a button.
pub fn format_interval(days: f64) -> Result<String, &'static str> {
    if !days.is_finite() || days < 0.0 {
        return Err("SRS interval must be a non-negative finite number.");
    }
    Ok(match days {
        _ if days < 1.0 / 24.0 / 6.0 => "10m".to_owned(),
        _ if days < 1.0 => format!("{}m", round(days * 24.0 * 60.0)),
        _ if days < 30.0 => format!("{}d", round(days)),
        _ if days < 365.0 => format!("{}mo", round(days / 30.0)),
        _ => format!("{:.1}y", days / 365.0),
    })
}

/// When a card is due, for the learner. Both moments are in milliseconds.
pub fn format_due(due_at: i64, now: i64) -> String {
    let distance = (due_at - now) as f64;
    let days = distance / MILLIS_PER_DAY;
    let minutes = round(days.abs() * 24.0 * 60.0);
    match days {
        _ if days.abs() < 0.001 => "now".to_owned(),
        _ if days <= -1.0 => format!("{}d overdue", round(-days)),
        _ if days < 0.0 && minutes <= 60.0 => format!("{minutes}m overdue"),
        _ if days < 0.0 => "<1d overdue".to_owned(),
        _ if days < 1.0 && minutes <= 60.0 => format!("in {minutes}m"),
        _ if days < 1.0 => "in <1d".to_owned(),
        _ => format!("in {}d", round(days)),
    }
}
