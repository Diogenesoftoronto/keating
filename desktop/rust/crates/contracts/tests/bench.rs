//! Holds what the benchmark counts to the calls recorded from the web app.

use keating_cases::{gives, hold};
use keating_contracts::learning::bench::{
    self, ENOUGH, Interval, Lesson, Place, Reactions, Records, Score, answered_cards, models,
};
use serde_json::{Value, json};

#[test]
fn how_sure_an_average_is_and_who_can_be_told_apart() {
    hold("bench-stats", |call, args, _| match call {
        "meanInterval" => gives(Interval::of(&args.get::<Vec<f64>>(0), args.get::<Option<_>>(1).unwrap_or((0.0, 1.0)))),
        "intervalsOverlap" => gives(args.get::<Interval>(0).overlaps(&args.get(1))),
        "rankByEvidence" => gives(
            bench::rank(args.get::<Vec<Score>>(0), args.get(1))
                .into_iter()
                .map(|(score, place)| {
                    let mut row = json!(score);
                    row.as_object_mut().unwrap().extend(json!(place).as_object().unwrap().clone());
                    row
                })
                .collect::<Vec<_>>(),
        ),
        "describeRanking" => gives(bench::describe(&args.get::<Vec<Place>>(0), args.get(1))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn a_card_with_several_answers_counts_once() {
    hold("answered-cards", |_, args, _| gives(answered_cards(&args.get::<Vec<Value>>(0))));
}

fn lesson(id: &str, model: &str, other: &str, asked: &[&str]) -> Lesson {
    let messages: Vec<_> = asked
        .iter()
        .flat_map(|asked| {
            let usage = json!({ "input": 10, "output": 5, "totalTokens": 15, "cost": { "total": 0.5 } });
            [
                json!({ "role": "user", "content": asked, "timestamp": 7 }),
                json!({ "role": "assistant", "content": [], "provider": "p", "model": other, "usage": usage }),
            ]
        })
        .collect();
    let session = json!({ "id": id, "title": "A lesson", "createdAt": format!("2026-08-{id}T00:00:00.000Z"),
        "model": { "provider": "p", "id": model, "name": format!("Model {model}") }, "messages": messages });
    Lesson::read(&serde_json::from_value(session).unwrap())
}

#[test]
fn a_record_counts_for_the_model_of_its_lesson() {
    let mut lessons = vec![
        lesson("01", "a", "a", &["What is a tide?", "I'm lost, what do you mean by that?"]),
        lesson("02", "a", "b", &["Got it, that helps."]),
        lesson("03", "b", "b", &[]),
    ];
    assert!(!lessons[0].is_mixed);
    assert!(lessons[1].is_mixed);
    let nameless = json!({ "id": "04", "createdAt": "2026-08-04T00:00:00.000Z", "messages": [] });
    lessons.push(Lesson::read(&serde_json::from_value(nameless).unwrap()));

    let quiz = |id: &str, lesson: &str, right: u64| json!({ "id": id, "sessionId": lesson, "createdAt": 5, "score": right, "totalQuestions": 4 });
    let mut quizzes: Vec<_> = (0..ENOUGH - 1).map(|index| quiz(&format!("q{index}"), "01", 3)).collect();
    quizzes.extend([quiz("lost", "gone", 4), quiz("none", "03", 9), quiz("few", "03", 4)]);
    let checks = [
        json!({ "id": "c1", "sessionId": "02", "createdAt": 9, "score": 1, "assisted": true }),
        json!({ "id": "c2", "sessionId": "01", "createdAt": 9, "score": 0, "quiz": { "resultId": "q0" } }),
        json!({ "id": "c3", "sessionId": "02", "createdAt": 9, "grading": "pending" }),
        json!({ "id": "c4", "createdAt": 9, "score": 1 }),
    ];
    let feedback = [
        json!({ "signal": "thumbs-up", "sessionId": "01", "createdAt": 3 }),
        json!({ "signal": "confused", "sessionId": "01", "createdAt": 9, "source": "turn-analysis" }),
        json!({ "signal": "confused", "createdAt": 9 }),
    ];
    let models = models(&lessons, Records { quizzes: &quizzes, checks: &checks, feedback: &feedback });
    let keys: Vec<_> = models.iter().map(|model| &*model.key).collect();
    assert_eq!(keys, ["p:a", "p:b", "unknown:unlabeled-model"]);

    let [first, second, third] = &models[..] else { panic!("there are three") };
    assert_eq!((first.sessions, first.mixed_sessions, first.turns), (2, 1, 3));
    assert_eq!((first.tokens, first.cost, &*first.latest_at), (45, 1.5, "2026-08-02T00:00:00.000Z"));
    assert_eq!((first.checks.len(), first.with_help, first.place.rank), (ENOUGH, 1, Some(1)));
    assert_eq!(first.right, Some(76.25));
    assert!(first.interval.is_some_and(|range| range.low < 76.25 && range.high > 76.25));
    assert_eq!(first.ratings, Reactions { thumbs_up: 1, latest: Some(3.0), ..Reactions::default() });
    assert_eq!((first.remarks.confused, first.remarks.thumbs_up, first.remarks.latest), (1, 1, Some(7.0)));

    assert_eq!((second.right, second.interval), (Some(100.0), None), "one quiz gives no range");
    assert_eq!((second.place.rank, second.place.signals_needed), (None, ENOUGH - 1));
    assert_eq!((third.right, &*third.name), (None, "Unlabeled model"));
}
