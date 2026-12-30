//! Holds each module to the calls recorded from its TypeScript version.

use keating_cases::{gives, hold, tries};
use keating_contracts::srs::{self, CardState, Rating, ReviewEvent};
use serde::Deserialize;
use serde_json::{Value, json};

#[test]
fn spaced_repetition() {
    let state = |value: Value| CardState::read(&value);
    hold("srs", |call, args, _| match call {
        "validateCardSrsState" => gives(state(args.get(0)).is_some()),
        "initialSrsState" => tries(CardState::new(&args.get::<String>(0))),
        "applyReview" => tries((|| {
            let state = state(args.get(0)).ok_or("Cannot schedule an invalid card SRS state.")?;
            state.review(Rating::try_from(args.get::<u8>(1))?, &args.get::<String>(2))
        })()),
        "dueAtAfterReview" => tries(srs::due_after_review(&args.get::<String>(0), args.get(1), args.get(2))),
        "isDue" => {
            let state = state(args.get(0)).ok_or("Cannot inspect an invalid card SRS state.");
            tries(state.and_then(|state| state.is_due(&args.get::<String>(1))))
        }
        "replaySrsEvents" => tries(args.get::<CardState>(0).replay(&args.get::<Vec<ReviewEvent>>(1))),
        "cardReviewEvidence" => {
            let review = args.get::<Value>(0);
            let rating = Rating::deserialize(&review["rating"]).unwrap();
            let (score, weight) = srs::evidence(rating, review["previousIntervalDays"].as_f64().unwrap_or_default());
            gives(json!({ "score": score, "weight": weight }))
        }
        "formatInterval" => tries(srs::format_interval(args.get(0))),
        "formatDueInMillis" => gives(srs::format_due(args.get(0), args.get(1))),
        _ => panic!("{call} is not written in Rust"),
    });
}
