//! Holds the rules about the learner's work to the calls recorded from their TypeScript versions.

use keating_cases::{gives, hold};
use keating_contracts::{
    activity::{Work, keep},
    document::Document,
    learning::{
        anki,
        cards::{self, Card, Deck, Outcome, Schedule},
        goals, homework,
        materials::{Saved, SavedKind},
        merge::{self, Merged},
        plans, profile,
        queue::{Priority, Queue},
        round::{self, Round},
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

#[test]
fn what_is_coming() {
    hold("coming-up", |_, args, _| {
        let source = args.get::<Value>(0);
        let checks: Vec<_> = source["verifications"].as_array().unwrap().clone();
        let decks: Vec<Deck> = serde_json::from_value(source["decks"].clone()).unwrap();
        let queue = Queue::new(&decks, &checks, &source["learnerState"], source["now"].as_i64().unwrap());
        let lanes =
            Priority::ALL.map(|priority| (priority.key().to_owned(), json!(queue.lane(priority).collect::<Vec<_>>())));
        let mut queue = json!(queue);
        queue["lanes"] = Value::Object(lanes.into_iter().collect());
        gives(queue)
    });
}

/// A round over these cards that has come to this place.
fn round_at(cards: Vec<Card>, dealt: usize, at: usize) -> Round {
    let mut round = Round::new(cards[..dealt].to_vec());
    if cards.len() > dealt {
        let next = cards[0].srs.clone();
        round.grade(Rating::Again, &Outcome { next, applied_interval_days: 0.0, is_lapse: true }, cards[0].updated_at);
    }
    while round.at() > at {
        round.go_back();
    }
    while round.at() < at {
        round.skip();
    }
    round
}

#[test]
fn a_round_through_cards() {
    hold("flashcard-round", |call, args, _| match call {
        "reviewPoints" => gives(round::points(Rating::try_from(args.get::<u8>(0)).unwrap(), args.get(1))),
        "cardsAfterGrade" => {
            let (cards, at) = (args.get::<Vec<Card>>(0), args.get::<usize>(1));
            let (rating, next) = (Rating::try_from(args.get::<u8>(2)).unwrap(), args.get::<Schedule>(3));
            let now = cards[at].updated_at;
            let mut round = round_at(cards, args.get(4), at);
            round.grade(rating, &Outcome { next, applied_interval_days: 0.0, is_lapse: false }, now);
            gives(round.cards())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn every_grade_can_be_taken_back() {
    let side = |front: &str| cards::Sides { front: front.into(), back: "back".into(), tags: None };
    let cards: Vec<_> = ["one", "two"].map(|id| Card::new(id, side(id), 5)).into();
    let mut round = Round::new(cards.clone());
    let mut states = Vec::new();
    // The first is missed, the second known, and then the first comes back.
    for (now, rating) in [(10, Rating::Again), (20, Rating::Easy), (30, Rating::Good)] {
        states.push((round.at(), round.tally(), round.cards().to_vec()));
        let outcome = round.card().unwrap().srs.review(rating, now);
        round.grade(rating, &outcome, now);
    }
    assert!(round.card().is_none());
    let tally = round.tally();
    assert_eq!((tally.reviewed, tally.missed, tally.best_streak, tally.points), (2, 1, 2, 140 + 112));
    for state in states.into_iter().rev() {
        round.take_back();
        assert_eq!((round.at(), round.tally(), round.cards().to_vec()), state);
    }
    assert!(round.last().is_none());
    assert_eq!(round.cards(), cards);
}

#[test]
fn decks_from_anki_and_for_anki() {
    hold("anki", |call, args, _| match call {
        "ankiHtmlToText" => gives(anki::html_to_text(&args.get::<String>(0))),
        "parseAnkiText" => Ok(json!(anki::parse_text(&args.get::<String>(0), &args.get::<String>(1), args.get(2))?)),
        "buildAnkiTsv" => gives(anki::to_text(&args.get::<Vec<Deck>>(0))),
        "mergeAnkiDeck" => gives(anki::merge(args.get(0), args.get(1))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn both_sides_of_a_card_from_anki() {
    let of = |fields: &[String], sides: &dyn Fn(&[&str]) -> Option<cards::Sides>| {
        gives(sides(&fields.iter().map(String::as_str).collect::<Vec<_>>()))
    };
    hold("anki-card", |call, args, _| match call {
        "gapNumbers" => gives(anki::gap_numbers(&args.get::<String>(0))),
        "plainSides" => {
            of(&args.get::<Vec<_>>(0), &|fields| anki::plain_sides(fields, args.get(1), anki::html_to_text))
        }
        "templateSides" => {
            let templates = args.get::<Vec<Value>>(1).into_iter().map(|template| {
                let side = |name: &str| template[name].as_str().unwrap().to_owned();
                (side("question"), side("answer"))
            });
            let kind = anki::NoteType::new(args.get(0), &templates.collect::<Vec<_>>());
            of(&args.get::<Vec<_>>(2), &|fields| kind.sides(fields, args.get(3)))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn what_the_first_run_says_of_decks_from_anki() {
    hold("anki-first-run", |call, args, _| match call {
        "ankiInterestProposals" => {
            let found = anki::interests(&args.get::<Vec<Deck>>(0));
            // In the web app they share a type with what a model reads out of the learner's words.
            let proposal = |anki::Interest { value, evidence }| json!({ "field": "interests", "value": value, "evidence": evidence, "confidence": null, "source": "anki-import" });
            gives(found.into_iter().map(proposal).collect::<Vec<_>>())
        }
        "describeAnkiImport" => {
            let result = args.get::<Value>(0);
            let count = |name: &str| result[name].as_u64().unwrap() as usize;
            let joined = anki::Joined {
                decks: count("deckCount"),
                added: count("cardsAdded"),
                updated: count("cardsUpdated"),
                unchanged: count("cardsUnchanged"),
                ..Default::default()
            };
            gives(joined.told())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

/// What the web app gives for one document of a lesson.
fn evidence(from: &Value) -> homework::Evidence {
    let work = json!({ "version": 1, "document": from["document"], "deliveries": [], "journal": {
        "kind": "keating-ui-action-journal", "schemaVersion": 1, "documentId": from["documentId"], "receipts": from["receipts"],
    } });
    let kept = |field: &str| from[field].as_object().into_iter().flatten();
    homework::Evidence {
        session: from["sessionId"].as_str().unwrap().to_owned(),
        session_title: from["sessionTitle"].as_str().map(str::to_owned),
        presented_at: from["presentedAt"].as_i64().unwrap(),
        work: Work::read(&work.to_string()).unwrap(),
        // Work under the name of another task is not this one's.
        handed_in: kept("submissions")
            .filter(|(task, saved)| saved["intent"]["nodeId"] == task.as_str())
            .map(|(task, saved)| (task.clone(), keep::read_handed_in(saved).unwrap()))
            .collect(),
        drafts: kept("drafts")
            .map(|(task, draft)| (task.clone(), serde_json::from_value(draft.clone()).unwrap()))
            .collect(),
    }
}

#[test]
fn work_that_lessons_gave() {
    hold("homework", |call, args, _| match call {
        "plainAsk" => gives(homework::plain_ask(&args.get::<String>(0))),
        "projectAssignments" => {
            let shown: Vec<_> = args.get::<Vec<Value>>(0).iter().map(evidence).collect();
            let said = args.get::<Value>(1);
            let said = said.as_object().unwrap().iter().map(|(session, said)| {
                let said = said.as_array().unwrap().iter().map(|said| homework::Said {
                    text: said["text"].as_str().unwrap().to_owned(),
                    at: said["at"].as_i64().unwrap(),
                });
                (session.clone(), said.collect())
            });
            gives(homework::assignments(&shown, &said.collect(), args.get(2)))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn activities_that_were_recorded_twice() {
    hold("presentation-twins", |_, args, _| gives(homework::without_twins(args.get(0))));
}

/// By reading `artifactDownload` in `web/src/components/ArtifactViewer.tsx`, which nothing outside can call.
#[test]
fn a_saved_material_as_a_file() {
    let file = |kind, record| {
        let file = Saved { kind, record }.file();
        (file.name, file.content)
    };
    let is = |found: (String, String), name: &str, content: &str| {
        assert_eq!((found.0.as_str(), found.1.as_str()), (name, content));
    };
    let plan = |topic: &str| file(SavedKind::Plan, json!({ "topic": topic, "content": "# Tides\n" }));
    is(plan(" Ebbe & Flut: 2. Teil "), "keating-plan-ebbe-flut-2-teil.md", "# Tides\n");
    is(plan("Überflutung"), "keating-plan-berflutung.md", "# Tides\n");
    is(plan("../../潮汐"), "keating-plan-artifact.md", "# Tides\n");
    is(plan(&"ab ".repeat(40)), &format!("keating-plan-{}a.md", "ab-".repeat(21)), "# Tides\n");
    let checks = json!({ "topic": "Proof", "checklist": "- [ ] a" });
    is(file(SavedKind::Checklist, checks), "keating-verification-proof.md", "- [ ] a");
    let map = |svg: Value| file(SavedKind::Map, json!({ "topic": "Sea", "mmdContent": "graph TD", "svgContent": svg }));
    is(map(Value::Null), "keating-map-sea.mmd", "graph TD");
    is(map("<svg/>".into()), "keating-map-sea.svg", "<svg/>");
    let deck = json!({ "title": "Sea words", "topic": "Tides", "cards": [], "later": { "ease": 2.5 } });
    let content = "{\n  \"title\": \"Sea words\",\n  \"topic\": \"Tides\",\n  \"cards\": [],\n  \"later\": {\n    \"ease\": 2.5\n  }\n}\n";
    is(file(SavedKind::Deck, deck), "keating-deck-sea-words.json", content);
    let film = |manifest: &str| {
        file(
            SavedKind::Animation,
            json!({ "id": "a", "topic": "Waves", "scene": "[1]", "manifest": manifest, "createdAt": 5 }),
        )
    };
    is(film(r#"{"kind":"code-explainer"}"#), "keating-film-waves.json", "[1]");
    let whole = |manifest: &str| {
        format!(
            "{{\n  \"topic\": \"Waves\",\n  \"scene\": \"[1]\",\n  \"manifest\": {manifest},\n  \"createdAt\": 5\n}}\n"
        )
    };
    is(film(r#"{"width":3}"#), "keating-animation-waves.json", &whole("{\n    \"width\": 3\n  }"));
    is(film("no JSON"), "keating-animation-waves.json", &whole("\"no JSON\""));
}

#[test]
fn what_changed_in_a_study_plan() {
    hold("plan-history", |call, args, _| {
        let plan = |index| Document::read(args.get(index)).unwrap();
        match call {
            "comparePlanRevisions" => gives(plans::compare(&plan(0), &plan(1))),
            "planStatusLabel" => gives(plans::status_label(Some(args.get(0)))),
            _ => panic!("{call} is not written in Rust"),
        }
    });
}
