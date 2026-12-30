//! What a learner has shown, and that it is never made more than it is.

use keating_contracts::learning::{
    forget::{self, Thing},
    shown::{How, Records, Tally, Topic, topics},
};
use serde_json::{Value, json};

const NOW: i64 = 1_787_572_800_000;

fn find<'a>(topics: &'a [Topic], name: &str) -> &'a Topic {
    topics.iter().find(|topic| topic.name == name).unwrap_or_else(|| panic!("{name} is not among {topics:#?}"))
}

#[test]
fn an_answer_says_how_it_came_about() {
    let check = |id: &str, more: Value| {
        let mut check = json!({ "id": id, "topic": "Tides", "question": "Why two?", "answer": "The Earth is pulled too.",
            "grading": "auto", "score": 1, "createdAt": 5 });
        check.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        check
    };
    let checks = [
        check("paper", json!({})),
        check("paper-2", json!({ "score": 0 })),
        check("hint", json!({ "assisted": true, "source": { "documentId": "d" } })),
        check("lesson", json!({ "source": { "documentId": "d" }, "sessionId": "s" })),
        check("old", json!({ "sessionId": "s", "score": 0.5 })),
        check("arcade:lesson:item:2026-08-24", json!({})),
        check("open", json!({ "grading": "pending", "score": 0.7, "source": { "documentId": "d" } })),
        check("marked", json!({ "grading": "model", "score": 7, "assisted": true })),
    ];
    let topics = topics(Records { checks: &checks, ..Records::default() });
    let [topic] = &topics[..] else { panic!("they are one topic") };
    assert_eq!(topic.tally(How::Alone), Tally { marked: 2, right: 0.5, waiting: 0 });
    assert_eq!(topic.tally(How::WithHelp), Tally { marked: 2, right: 1.0, waiting: 0 });
    // An estimate that nobody confirmed is no mark.
    assert_eq!(topic.tally(How::NotNoted), Tally { marked: 3, right: 2.5 / 3.0, waiting: 1 });
    assert_eq!(topic.shown.iter().filter(|shown| shown.by_model).count(), 1);
    assert_eq!(topic.tally(How::Card), Tally::default());
}

#[test]
fn a_quiz_and_its_answers_count_once() {
    let quizzes = [
        json!({ "id": "q", "topic": "bayes-theorem", "score": 3, "totalQuestions": 4, "createdAt": 9, "sessionId": "s",
            "openEndedGrades": [{ "questionId": "5", "verdict": "correct" }] }),
        json!({ "id": "none", "topic": "Bayes' theorem", "score": 9, "totalQuestions": 2, "createdAt": 10 }),
        json!({ "id": "waits", "topic": "Bayes' theorem", "score": 0, "totalQuestions": 0, "createdAt": 11, "pendingGradeQuestionIds": ["1"] }),
    ];
    let answer = |quiz: &str| {
        json!({ "id": quiz, "topic": "Bayes' theorem", "question": "?", "answer": "!", "grading": "auto", "score": 1, "createdAt": 9,
            "quiz": { "resultId": quiz, "questionId": "1" } })
    };
    let checks = [answer("q"), answer("not kept")];
    let topics = topics(Records { quizzes: &quizzes, checks: &checks, ..Records::default() });
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].name, "Bayes' Theorem");
    let tally = topics[0].tally(How::NotNoted);
    assert_eq!((tally.marked, tally.waiting), (2, 1));
    assert_eq!(tally.right, (0.8 + 1.0) / 2.0);
    let whole = topics[0].shown.iter().find(|shown| shown.questions == Some(5)).unwrap();
    assert_eq!((whole.credit, whole.lesson.as_deref()), (Some(0.8), Some("s")));
}

#[test]
fn a_card_is_what_the_learner_says_it_is() {
    let review = |rating: u8, gap: f64| json!({ "topic": "Knots", "rating": rating, "previousIntervalDays": gap, "createdAt": 3 });
    let reviews =
        [review(0, 40.0), review(1, 12.0), review(3, 4.0), json!({ "topic": "Knots", "rating": 9, "createdAt": 3 })];
    let topics = topics(Records { reviews: &reviews, ..Records::default() });
    assert_eq!(topics[0].tally(How::Card), Tally { marked: 3, right: 2.0 / 3.0, waiting: 0 });
    // Only what was recalled says how long it stayed.
    assert_eq!(topics[0].longest_gap(), Some(12.0));
}

#[test]
fn a_topic_that_was_only_met_shows_nothing() {
    let plan = json!({ "topic": "Slack water", "createdAt": 20 });
    let answered = [json!({ "id": "1", "topic": "Tides", "grading": "auto", "score": 1, "createdAt": 10 })];
    let learner = json!({ "topicsExplored": ["Sourdough", "tides", " "],
        "sessions": [{ "startedAt": 30, "topicsCovered": ["Vectors", "Tides"] }] });
    let topics = topics(Records { checks: &answered, materials: &[&plan], learner: &learner, ..Records::default() });
    let names: Vec<_> = topics.iter().map(|topic| (&*topic.name, topic.is_only_seen(), topic.last_at)).collect();
    // Answers first, then the newest.
    assert_eq!(
        names,
        [
            ("Tides", false, Some(30.0)),
            ("Vectors", true, Some(30.0)),
            ("Slack Water", true, Some(20.0)),
            ("Sourdough", true, None)
        ]
    );
    assert_eq!(find(&topics, "Vectors").tally(How::Alone), Tally::default());
}

#[test]
fn what_was_forgotten_stays_away() {
    let mut learner = json!({ "topicsExplored": ["Tides"], "sessions": [] });
    forget::forget(&mut learner, Thing::Topic("Tides"), NOW);
    let plans = [json!({ "topic": "Tides", "createdAt": NOW - 1 }), json!({ "topic": "Knots", "createdAt": NOW - 1 })];
    let plans: Vec<_> = plans.iter().collect();
    let again = [json!({ "id": "1", "topic": "Tides", "grading": "auto", "score": 1, "createdAt": NOW - 5 })];
    let topics_now = topics(Records { checks: &again, materials: &plans, learner: &learner, ..Records::default() });
    assert_eq!(topics_now.iter().map(|topic| &*topic.name).collect::<Vec<_>>(), ["Knots"]);
}
