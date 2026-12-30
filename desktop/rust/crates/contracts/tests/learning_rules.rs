//! Holds the rules about the learner's work to the calls recorded from their TypeScript versions.

use keating_cases::{gives, hold};
use keating_contracts::{
    learning::{
        cards::{self, Card, Deck, Schedule},
        goals,
        merge::{self, Merged},
        profile,
        state::{self, Belief},
        words,
    },
    message::Message,
    srs::Rating,
};
use serde_json::{Value, json};

#[test]
fn flashcards() {
    hold("flashcards", |call, args, _| match call {
        "initialSrsState" => gives(Schedule::new(args.get(0))),
        "applyReview" => {
            gives(args.get::<Schedule>(0).review(Rating::try_from(args.get::<u8>(1)).unwrap(), args.get(2)))
        }
        "getDeckStats" => gives(args.get::<Deck>(0).stats(args.get(1))),
        "getDueCards" => {
            let deck = args.get::<Deck>(0);
            let is_due = |card: &&Card| card.srs.is_due(args.get(1));
            gives(deck.cards.iter().filter(is_due).collect::<Vec<_>>())
        }
        // The order of the queue. Every card is due when the time is far away.
        "scheduleDueCards" => gives(Deck::new("d", "", "", "", args.get(0), 0).due(i64::MAX)),
        "validateDeckDraft" => gives(match cards::check_draft(&args.get(0)) {
            Ok(cards) => json!({ "ok": true, "cards": cards }),
            Err(error) => json!({ "ok": false, "error": error }),
        }),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn goals_and_their_steps() {
    hold("goals", |call, args, now| {
        let mut goal = args.get::<Value>(0);
        match call {
            "computeGoalProgress" => gives(goals::progress(&goal)),
            "goalToMarkdown" => gives(goals::to_markdown(&goal)),
            "advanceGoalStep" => {
                goals::advance(&mut goal, &args.get::<String>(1), &args.get::<String>(2), now.unwrap());
                gives(goal)
            }
            _ => panic!("{call} is not written in Rust"),
        }
    });
    let input = json!({ "title": " Sail ", "motivation": "", "targetDate": " 2027 ", "steps": [
        { "title": "  " }, { "title": "Knots", "kind": "practice", "topic": " Ropes ", "successCriteria": ["Tie one", " ", 5] }, { "title": "Go", "kind": "party" }
    ] });
    let step = |id: &str, order: u32, title: &str, kind: &str, criteria: Value| json!({ "id": id, "order": order, "title": title, "description": "", "kind": kind, "successCriteria": criteria, "status": "not_started" });
    let mut knots = step("step1!", 0, "Knots", "practice", json!(["Tie one"]));
    knots["topic"] = "Ropes".into();
    let expected = json!({
        "id": "goal!", "title": "Sail", "description": "", "status": "active", "createdAt": 5, "updatedAt": 5, "targetDate": "2027",
        "steps": [knots, step("step2!", 1, "Go", "concept", json!([]))],
    });
    assert_eq!(goals::build(&input, |name| format!("{name}!"), 5), expected);
}

#[test]
fn what_the_work_says_about_a_topic() {
    hold("learner-profile", |_, args, _| gives(profile::derive(args.get(0))));
    hold("quiz-evidence", |_, args, _| gives(profile::quiz_score(&args.get(0))));
}

#[test]
fn two_copies_of_the_learners_record() {
    let lists = |args: &keating_cases::Args| {
        (0..3).map(|index| args.get::<Option<Vec<Value>>>(index).unwrap_or_default()).collect::<Vec<_>>()
    };
    hold("learner-state", |call, args, _| match call {
        "normalizeStudyPriorities" => {
            gives(state::priorities(args.get::<Value>(0).as_array().map_or(&[], Vec::as_slice)))
        }
        "mergeStudyPriorities" => gives(state::priorities(&lists(args).concat())),
        "mergeProfileBeliefs" => gives(state::merge_beliefs(lists(args))),
        "mergeLearnerVisits" => gives(state::merge_visits(lists(args))),
        "mergeFeedbackById" => gives(state::merge_feedback(lists(args))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn what_the_learner_wrote_themselves() {
    hold("learner-words", |_, args, _| gives(words::of_message(&args.get::<Message>(0))));
    hold("learner-turn-signal", |_, args, _| gives(words::signal(&args.get::<String>(0))));
}

#[test]
fn a_belief_about_the_learner() {
    let mut record = state::normalize(&json!({ "later": 1, "sessionsCount": "x", "topicsExplored": ["a", 5] }));
    assert_eq!(
        (&record["later"], &record["sessionsCount"], &record["topicsExplored"]),
        (&json!(1), &json!(0), &json!(["a"]))
    );
    let said = |text: &str| Message::typed(text, 1);
    let tutor: Message = serde_json::from_value(
        json!({ "role": "assistant", "content": [{ "type": "text", "text": "I am the tutor" }] }),
    )
    .unwrap();
    let conversation = [said("I asked twice"), said("A guess, yes. I sail"), tutor];
    let belief = |value, is_explicit, evidence, confidence| Belief {
        category: "interest",
        value,
        is_explicit,
        evidence,
        confidence,
        conversation: &conversation,
    };
    let from = |now| json!({ "sessionId": "s", "messageAt": now });
    let mut remember = |belief, now| state::remember(&mut record, belief, Some("s"), &format!("id{now}"), now);
    assert!(remember(belief("  ", true, "I sail", None), 1).is_err());
    assert!(remember(belief("Sailing", true, "They sail", None), 1).is_err(), "only what the learner wrote counts");
    assert!(remember(belief("Sailing", true, "I am the tutor", None), 1).is_err());
    assert_eq!(remember(belief("Sailing", false, "asked twice", Some(0.9)), 2).unwrap()["confidence"], 0.65);
    assert_eq!(remember(belief("Birds", false, "A guess", None), 3).unwrap()["confidence"], 0.45);
    let said = remember(belief(" sailing ", true, " I sail ", Some(0.1)), 4).unwrap();
    assert_eq!(
        said,
        json!({ "id": "id2", "category": "interest", "value": "Sailing", "source": "explicit", "confidence": 1, "evidence": "I sail", "createdAt": 2, "updatedAt": 4, "quotedFrom": from(1) })
    );
    // What was only observed does not take the place of what the learner said.
    assert_eq!(remember(belief("SAILING", false, "asked twice", None), 5).unwrap(), said);
    assert_eq!(record["profileBeliefs"].as_array().unwrap().len(), 2);
    // A note of an older version, whose evidence nobody checked, gives way to one that quotes the learner.
    record["profileBeliefs"] = json!([{ "id": "old", "category": "interest", "value": "Sailing", "source": "explicit", "confidence": 1, "evidence": "they said so", "createdAt": 1, "updatedAt": 1 }]);
    let quoted =
        state::remember(&mut record, belief("Sailing", false, "asked twice", None), Some("s"), "new", 6).unwrap();
    assert_eq!(
        (&quoted["id"], &quoted["source"], &quoted["confidence"]),
        (&json!("old"), &json!("observed"), &json!(0.45))
    );
}

#[test]
fn visits_open_and_close_once() {
    let mut record = state::normalize(&Value::Null);
    state::begin_visit(&mut record, Some("a"), 1);
    state::begin_visit(&mut record, Some("a"), 2);
    state::begin_visit(&mut record, Some("b"), 3);
    assert!(state::end_visit(&mut record, Some("a"), 4));
    assert!(!state::end_visit(&mut record, Some("a"), 5));
    state::begin_visit(&mut record, Some("a"), 6);
    let visits = json!([
        { "id": "a", "startedAt": 1, "topicsCovered": [], "endedAt": 4 },
        { "id": "b", "startedAt": 3, "topicsCovered": [] },
        { "id": "a", "startedAt": 6, "topicsCovered": [] },
    ]);
    assert_eq!((&record["sessions"], &record["lastSessionAt"]), (&visits, &json!(6)));
}

#[test]
fn the_same_record_from_two_places() {
    let card =
        |id: &str, reviewed: u32| json!({ "id": id, "srs": { "lastReviewedAt": reviewed }, "updatedAt": reviewed });
    let deck = |updated: u32, cards: &[Value]| json!({ "id": "d", "title": format!("at {updated}"), "updatedAt": updated, "cards": cards });
    let ours = deck(5, &[card("a", 5), card("b", 1)]);
    let theirs = deck(9, &[card("b", 9), card("a", 2), card("c", 0)]);
    let both = Merged::One(deck(9, &[card("b", 9), card("a", 5), card("c", 0)]));
    assert_eq!(merge::records("decks", &ours, &theirs), both, "no review is lost");
    assert_eq!(merge::records("decks", &ours, &deck(1, &[card("a", 1)])), Merged::Ours);

    let taken = |kind: &str, ours: Value, theirs: Value| match merge::records(kind, &ours, &theirs) {
        Merged::Ours => "ours",
        Merged::One(record) if record == theirs => "theirs",
        Merged::One(_) => "joined",
        Merged::Both => "both",
    };
    for (kind, ours, theirs, expected) in [
        ("goals", json!({ "updatedAt": 1 }), json!({ "updatedAt": 2 }), "theirs"),
        ("goals", json!({ "updatedAt": 2 }), json!({ "updatedAt": 1 }), "ours"),
        ("goals", json!({ "updatedAt": 2, "title": "a" }), json!({ "updatedAt": 2, "title": "b" }), "both"),
        ("lesson-maps", json!({ "createdAt": 2, "a": 1 }), json!({ "createdAt": 3 }), "both"),
        ("lesson-maps", json!({ "createdAt": 2 }), json!({ "createdAt": 2 }), "ours"),
        ("question-checks", json!({ "grading": "pending" }), json!({ "grading": "model", "score": 1 }), "theirs"),
        (
            "question-checks",
            json!({ "grading": "model", "score": 0 }),
            json!({ "grading": "model", "score": 1 }),
            "ours",
        ),
        ("quiz-results", json!({ "createdAt": 1 }), json!({ "createdAt": 1, "openEndedGrades": [{}] }), "theirs"),
        ("quiz-results", json!({ "createdAt": 2 }), json!({ "createdAt": 1, "openEndedGrades": [{}] }), "ours"),
        ("verifications", json!({ "completed": false }), json!({ "completed": true }), "theirs"),
        ("verifications", json!({ "completed": true }), json!({ "completed": false }), "ours"),
        ("openui-presentations", json!({ "createdAt": 5 }), json!({ "createdAt": 3 }), "theirs"),
        ("_meta", json!({ "journal": { "receipts": [1] } }), json!({ "journal": { "receipts": [1, 2] } }), "theirs"),
        ("learner-state", json!({}), json!({ "lastSessionAt": 5 }), "joined"),
    ] {
        assert_eq!(taken(kind, ours.clone(), theirs.clone()), expected, "{kind}: {ours} and {theirs}");
    }
    let ours =
        json!({ "topicsExplored": ["a"], "lastSessionAt": 9, "sessions": [{ "id": "s", "startedAt": 1 }], "ours": 1 });
    let theirs = json!({ "topicsExplored": ["b"], "lastSessionAt": 7, "sessions": [{ "id": "s", "startedAt": 1, "endedAt": 2 }], "theirs": 1 });
    let record = state::merge(&ours, &theirs);
    assert_eq!((&record["topicsExplored"], &record["lastSessionAt"]), (&json!(["a", "b"]), &json!(9)));
    assert_eq!(
        (&record["sessions"][0]["endedAt"], &record["ours"], &record["theirs"]),
        (&json!(2), &json!(1), &json!(1))
    );
}
