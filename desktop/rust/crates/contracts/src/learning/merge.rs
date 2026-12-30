//! The same record from two places: this app and the Electron app. What was
//! done last counts, work is never undone, and when nothing decides, both stay.

use serde_json::{Value, json};

use super::{PAPERS, list, number, state, text};
use crate::paper::Progress;

/// What becomes of a record that comes from elsewhere.
#[derive(Debug, Clone, PartialEq)]
pub enum Merged {
    /// Ours stays as it is.
    Ours,
    /// This takes the place of ours.
    One(Value),
    /// Ours stays, and theirs comes beside it.
    Both,
}

/// Joins two versions of a record with the same name. `kind` is the name of
/// its store in the page's database.
pub fn records(kind: &str, ours: &Value, theirs: &Value) -> Merged {
    if ours == theirs {
        return Merged::Ours;
    }
    match kind {
        "learner-state" => Merged::One(state::merge(ours, theirs)),
        "decks" => decks(ours, theirs),
        PAPERS => match (Progress::read(ours.clone()), Progress::read(theirs.clone())) {
            (Some(mine), Some(theirs)) => {
                let both = Progress::merged(mine, theirs).value().clone();
                if both == *ours { Merged::Ours } else { Merged::One(both) }
            }
            _ => Merged::Ours,
        },
        // The first time that something was shown counts.
        "openui-presentations" => by(number(theirs, "createdAt"), number(ours, "createdAt"), theirs),
        "quiz-results" => {
            // A graded answer is more than one that waits, and a later attempt more than an earlier one.
            let rank = |quiz: &Value| (number(quiz, "createdAt"), list(quiz, "openEndedGrades").len());
            by(rank(ours), rank(theirs), theirs)
        }
        "question-checks" => {
            let rank = |check: &Value| u8::from(check["score"].is_number()) + u8::from(check["grading"] == "model");
            by(rank(ours), rank(theirs), theirs)
        }
        "verifications" => by(ours["completed"] == true, theirs["completed"] == true, theirs),
        "_meta" => {
            let receipts = |record: &Value| list(&record["journal"], "receipts").len();
            by(receipts(ours), receipts(theirs), theirs)
        }
        _ => match (ours["updatedAt"].as_f64(), theirs["updatedAt"].as_f64()) {
            (Some(ours), Some(later)) if ours != later => by(ours, later, theirs),
            _ => Merged::Both,
        },
    }
}

fn by<T: PartialOrd>(ours: T, theirs: T, record: &Value) -> Merged {
    if theirs > ours { Merged::One(record.clone()) } else { Merged::Ours }
}

/// Every card keeps the review that came last, wherever it was done.
fn decks(ours: &Value, theirs: &Value) -> Merged {
    let is_newer = |card: &Value, known: &Value| {
        let time = |card: &Value| number(card, "updatedAt").max(number(&card["srs"], "lastReviewedAt"));
        time(card) > time(known)
    };
    let is_later = number(theirs, "updatedAt") > number(ours, "updatedAt");
    let (first, second) = if is_later { (theirs, ours) } else { (ours, theirs) };
    let mut cards = list(first, "cards").to_vec();
    for card in list(second, "cards") {
        match cards.iter_mut().find(|known| text(known, "id") == text(card, "id")) {
            Some(known) if is_newer(card, known) => *known = card.clone(),
            Some(_) => {}
            None => cards.push(card.clone()),
        }
    }
    let mut merged = first.clone();
    merged["cards"] = json!(cards);
    if merged == *ours { Merged::Ours } else { Merged::One(merged) }
}
