//! A learner's work step by step. The same steps were done with the web app's
//! own storage (`desktop/test/support/learning.ts`), and the same records must
//! be there afterwards.

use std::sync::Arc;

use keating_cases::{Args, contract, gives, hold, list, tries};
use keating_contracts::{
    activity::{Deed, Work},
    document::Document,
    learning::{cards::Deck, forget::Thing, state::Belief, words::Signal},
    model::Model,
    question::Grade,
    srs::Rating,
    time,
};
use keating_core::failure::{Result, told};
use keating_store::{
    Store,
    fake::Memory,
    learning::{Learning, Quiz, Reaction},
};
use serde_json::{Value, json};

fn read<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
}

/// Names that contain chance get the time in its place.
fn named(value: Value) -> Value {
    match value {
        Value::String(text) => {
            let made = text.split_once('-').filter(|(time, chance)| {
                time.len() == 13 && (1..=9).contains(&chance.len()) && time.bytes().all(|digit| digit.is_ascii_digit())
            });
            made.map_or(text.clone(), |(time, _)| format!("made at {time}")).into()
        }
        Value::Array(items) => items.into_iter().map(named).collect(),
        // Only this app marks what was forgotten.
        Value::Object(fields) => {
            fields.into_iter().filter(|(name, _)| name != "forgotten").map(|(name, item)| (name, named(item))).collect()
        }
        other => other,
    }
}

async fn step(learning: &Learning, step: &Value) -> Result<Value> {
    let session = step[1].as_str();
    let text = |index: usize| step[index].as_str().unwrap_or_default();
    let done = |_: ()| Value::Null;
    Ok(match text(2) {
        "getLearnerState" => learning.learner_state().await?,
        "getGoals" => learning.goals().await?.into(),
        "saveGoal" => learning.save_goal(step[3].clone(), session).await?,
        "setGoalStep" => learning.set_goal_step(step[3]["id"].as_str().unwrap(), text(4), text(5)).await?,
        "deleteGoal" => done(learning.remove("goals", text(3)).await?),
        "saveDeck" => {
            let mut deck = json!({ "createdAt": step[0], "updatedAt": step[0] });
            deck.as_object_mut().unwrap().extend(step[3].as_object().unwrap().clone());
            let mut deck: Deck = read(&deck);
            deck.session_id = session.map(str::to_owned);
            json!(learning.save_deck(deck).await?)
        }
        "reviewDeckCard" => {
            let (deck, card) = (step[3]["id"].as_str().unwrap(), step[4]["id"].as_str().unwrap());
            json!(
                learning
                    .review_card(deck, card, Rating::try_from(step[5].as_u64().unwrap() as u8).unwrap(), session)
                    .await?
            )
        }
        "saveQuizResult" => {
            let mut details = step[7].as_object().cloned().unwrap_or_default();
            let quiz = Quiz {
                id: details.shift_remove("resultId").and_then(|id| id.as_str().map(str::to_owned)),
                topic: step[6].as_str().map(str::to_owned),
                score: step[3].as_f64().unwrap(),
                partial_credit: step[4].as_f64(),
                questions: step[5].as_u64().unwrap() as usize,
                details,
            };
            learning.save_quiz(quiz, session).await?
        }
        "gradeQuizSubmission" => json!(learning.grade_quiz(text(3), &read::<Vec<Grade>>(&step[4]), session).await?),
        "recordQuestionCheck" => learning.save_check(step[3].clone(), session).await?,
        "gradeQuestionCheck" => {
            let score = step[4]["score"].as_f64().unwrap();
            json!(learning.grade_check(text(3), score, step[4]["misconception"].as_str()).await?)
        }
        "recordFeedback" => {
            let options = &step[5];
            let reaction = Reaction {
                topic: text(3),
                is_named: options["topicSource"] != "session-title",
                comment: options["evidence"].as_str(),
                message: options["messageId"].as_str(),
                reply: options.get("referent").cloned(),
            };
            learning.save_feedback(read::<Signal>(&step[4]), reaction, session).await?;
            learning.all("feedback").await?.pop().unwrap()
        }
        "recordLearnerTurnFeedback" => {
            let chat = &step[4];
            json!(
                learning
                    .save_remarks(
                        &read::<Vec<_>>(&step[3]),
                        chat["sessionId"].as_str().unwrap(),
                        chat["title"].as_str()
                    )
                    .await?
            )
        }
        "setStudyPriority" => {
            let field = |name: &str| step[3][name].as_str().unwrap();
            learning.prioritize(field("targetType"), field("targetId"), field("priority")).await?;
            learning.get("learner-state", "learner-state").await?.map(without_id).unwrap()
        }
        "rememberLearnerProfileBelief" => {
            let belief = &step[3];
            let field = |name: &str| belief[name].as_str().unwrap();
            let kept = Belief {
                category: field("category"),
                value: field("value"),
                is_explicit: field("source") == "explicit",
                evidence: field("evidence"),
                confidence: belief["confidence"].as_f64(),
                conversation: &read::<Vec<_>>(&step[4]),
            };
            learning.remember(kept, session).await?
        }
        "forgetLearnerProfileBeliefs" => done(learning.forget_beliefs().await?),
        "recordSessionStart" => done(learning.begin_visit(session).await?),
        "recordSessionEnd" => done(learning.end_visit(step[3].as_str()).await?),
        "putTurnJudgement" => done(learning.put("turn-judgements", step[3].clone()).await?),
        "deleteSessionJudgements" => done(learning.remove_session(text(3)).await?),
        other => return Err(told(format!("{other} is not written in Rust"))),
    })
}

fn without_id(mut record: Value) -> Value {
    record.as_object_mut().unwrap().shift_remove("id");
    record
}

const KINDS: [&str; 9] = [
    "goals",
    "quiz-results",
    "question-checks",
    "decks",
    "card-reviews",
    "feedback",
    "learner-state",
    "turn-judgements",
    "lesson-plans",
];

async fn saved(store: &Store, kinds: &[&str]) -> Value {
    let mut saved = json!({});
    for kind in kinds {
        let mut records: Vec<_> = store.learning().all(kind).await.unwrap().into_iter().map(named).collect();
        records.sort_by_key(|record| ["createdAt", "id", "evidence"].map(|field| record[field].to_string()));
        saved[kind] = records.into();
    }
    saved
}

async fn run(steps: Vec<Value>) -> Value {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let mut results = Vec::new();
    for item in &steps {
        memory.set_time(item[0].as_i64().unwrap());
        let result = step(store.learning(), item).await;
        results.push(result.map(named).unwrap_or_else(|failure| json!({ "error": failure.to_string() })));
    }
    let saved = saved(&store, &KINDS[..8]).await;
    store.close().await.unwrap();
    // Everything is on the disk as it was in memory.
    let store = memory.store(folder.path());
    let goals: Vec<_> = store.learning().all("goals").await.unwrap().into_iter().map(named).collect();
    assert_eq!(json!(goals), saved["goals"]);
    json!({ "results": results, "saved": saved })
}

/// Work in one activity. Every deed is taken twice.
async fn lesson(document: Document, steps: Vec<Value>) -> Value {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let mut work = Work::new(document.into());
    let mut done = Vec::new();
    for (index, item) in steps.iter().enumerate() {
        let now = item[0].as_i64().unwrap();
        memory.set_time(now);
        if item[2].is_string() {
            step(store.learning(), item).await.unwrap();
            continue;
        }
        let Some((node, deed)) = Deed::read_intent(&item[2]) else { continue };
        let Ok(after) = work.after(&node, &deed, &time::format(now).unwrap(), None) else { continue };
        for _ in 0..2 {
            let receipt = after.receipts().last().unwrap();
            store.learning().take(&work.document, receipt, Some(&after), item[1].as_str()).await.unwrap();
        }
        (work, done) = (after, [done, vec![index]].concat());
    }
    let result = json!({ "done": done, "saved": saved(&store, &KINDS).await });
    store.close().await.unwrap();
    result
}

/// What is there after an empty app took in a file.
async fn carried(file: &Value) -> Result<Value> {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    memory.set_time(0);
    let store = memory.store(folder.path());
    let path = folder.path().join("file.json");
    std::fs::write(&path, file.to_string()).unwrap();
    let models =
        read::<Vec<Model>>(&json!([file["sessions"][0]["data"]["model"].as_object().cloned().unwrap_or_default()]));
    store.bring_in(&path, &models).await?;
    let ids = list(&file["sessions"]).iter().map(|session| session["data"]["id"].as_str().unwrap());
    let sessions: Vec<_> = ids.map(|id| memory.get("sessions-metadata", id).unwrap()).collect();
    let saved = saved(&store, &KINDS).await;
    store.close().await.unwrap();
    Ok(json!({ "sessions": sessions, "saved": saved }))
}

#[test]
fn both_apps_find_the_same_in_a_file() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    hold("portable-data", |_, args: &Args, _| {
        // This app says it in a sentence for the learner.
        let refused = |_| "Unsupported Keating portable data bundle.".to_owned();
        tries(runtime.block_on(carried(&args.get(0))).map_err(refused))
    });
}

#[test]
fn deeds_in_a_lesson_leave_the_same_records() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    hold("learning-deeds", |_, args: &Args, _| {
        let document = Document::read(args.get(0)).expect("a document");
        gives(runtime.block_on(lesson(document, args.get(1))))
    });
}

#[test]
fn the_same_work_leaves_the_same_records() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let first = &contract("rules/learning-store.json")["cases"][0];
    // Step by step, because a difference is easier to see there.
    let Value::Object(found) = runtime.block_on(run(list(&first["args"][0]).to_vec())) else { unreachable!() };
    for ((index, step), found) in list(&first["args"][0]).iter().enumerate().zip(list(&found["results"])) {
        assert_eq!(tidy(found), tidy(&first["result"]["results"][index]), "step {index}: {step}");
    }
    for (kind, records) in first["result"]["saved"].as_object().unwrap() {
        assert_eq!(tidy(&found["saved"][kind]), tidy(records), "{kind}");
    }
    hold("learning-store", |_, args: &Args, _| gives(runtime.block_on(run(args.get(0)))));
}

#[tokio::test]
async fn what_is_forgotten_stays_forgotten() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let learning = store.learning();
    let messages = |text: &str, at: i64| vec![keating_contracts::message::Message::typed(text, at)];
    let conversation = messages("I asked about boats and birds", 900);
    let note = |value| {
        let conversation = &conversation;
        Belief { category: "interest", value, is_explicit: false, evidence: "asked", confidence: None, conversation }
    };
    let work = async |at, topic: &str| {
        memory.set_time(at);
        let quiz = Quiz { topic: Some(topic.to_owned()), score: 0.5, questions: 2, ..Quiz::default() };
        learning.save_quiz(quiz, Some("a")).await.unwrap();
    };
    let topics = async || {
        let state = learning.learner_state().await.unwrap();
        list(&state["topicsExplored"]).iter().map(|topic| topic.as_str().unwrap().to_owned()).collect::<Vec<_>>()
    };
    work(1_000, "Tides").await;
    work(1_001, "Ropes").await;
    learning.save_remarks(&messages("I'm lost", 1_500), "b", Some("Tides")).await.unwrap();
    let sails = learning.remember(note("Sailing"), Some("a")).await.unwrap();
    learning.remember(note("Birds"), Some("a")).await.unwrap();
    let before = learning.learner_state().await.unwrap();

    memory.set_time(2_000);
    learning.forget(Thing::Note(&sails)).await.unwrap();
    learning.forget(Thing::Topic("tides ")).await.unwrap();
    let state = learning.learner_state().await.unwrap();
    assert_eq!(state["profileBeliefs"].as_array().unwrap().len(), 1);
    assert_eq!(topics().await, ["Ropes"]);
    assert!(!state.to_string().to_lowercase().contains("sail"), "a mark says nothing about it: {state}");

    // Neither the lesson nor a copy of the record in another app brings it back.
    learning.save_remarks(&messages("I'm lost", 1_500), "b", Some("Tides")).await.unwrap();
    assert_eq!(topics().await, ["Ropes"]);
    let joined = keating_contracts::learning::state::merge(&state, &before);
    assert!(!joined["topicsExplored"].to_string().contains("Tides"));
    assert_eq!(joined["profileBeliefs"], state["profileBeliefs"]);

    // What comes later is new.
    memory.set_time(3_000);
    learning.remember(note("Sailing"), Some("a")).await.unwrap();
    learning.save_remarks(&messages("I'm lost again", 2_500), "b", Some("Tides")).await.unwrap();
    assert_eq!(topics().await, ["Ropes", "Tides"]);

    memory.set_time(4_000);
    learning.forget(Thing::Everything).await.unwrap();
    let state = learning.learner_state().await.unwrap();
    for field in ["profileBeliefs", "topicsExplored", "topicProfiles", "feedbackHistory", "sessions"] {
        assert_eq!(state[field], json!([]), "{field}");
    }
    assert!(learning.all("quiz-results").await.unwrap().is_empty());
    store.close().await.unwrap();
}

/// Numbers as one kind, and the fields in the order of their names.
fn tidy(value: &Value) -> Value {
    keating_contracts::json::parse(&keating_contracts::json::canonical(value)).unwrap()
}
