//! What Keating keeps about a learner's work: decks, goals, answers, feedback,
//! and the profile that follows from them. The rules of
//! `web/src/keating/storage.ts` and of the modules it uses.
//!
//! Records stay the JSON they were read from. A field that this version does
//! not know is saved again as it was.

pub mod anki;
pub mod bench;
pub mod cards;
pub mod deeds;
pub mod evolution;
pub mod forget;
pub mod goals;
pub mod homework;
pub mod materials;
pub mod merge;
pub mod plans;
pub mod policy;
pub mod profile;
pub mod queue;
pub mod round;
pub mod shown;
pub mod state;
pub mod usage;
pub mod words;

use std::collections::HashMap;

use serde_json::Value;

/// The kinds of records, under the names that their stores have in the web app.
pub const GOALS: &str = "goals";
pub const LESSON_PLANS: &str = "lesson-plans";
pub const QUIZ_RESULTS: &str = "quiz-results";
pub const QUESTION_CHECKS: &str = "question-checks";
pub const DECKS: &str = "decks";
pub const CARD_REVIEWS: &str = "card-reviews";
pub const FEEDBACK: &str = "feedback";
pub const LEARNER_STATE: &str = "learner-state";
/// What a learner has done with each paper: `crate::paper`.
pub const PAPERS: &str = "papers";
/// Which deeds have left their records already.
pub const META: &str = "_meta";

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
