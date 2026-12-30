//! An exam: one time limit for all questions, in any order, and it goes on while the app is closed.

mod bench;

use std::{sync::Arc, time::Duration};

use bench::{Bench, document};
use gpui::px;
use keating_contracts::{
    activity::{
        Deed, QuizResult,
        quiz::{ExamRun, exam_key},
    },
    document::{Node, Quiz},
    json,
};
use keating_frame::{ActiveKeating as _, stage::Theatre};
use serde_json::{Value, json};

/// Twenty questions: one to choose, one to write, one to put in order, and the rest to choose.
fn exam() -> Value {
    let choices = json!([{ "id": "moon", "label": "The Moon" }, { "id": "sun", "label": "The Sun" }]);
    let mut questions = vec![
        json!({ "id": "pull", "prompt": "What pulls the water most?", "kind": "multiple_choice", "choices": choices,
                "correctAnswer": "moon", "explanation": "It is so much nearer." }),
        json!({ "id": "why", "prompt": "Why is there a tide on the far side?", "kind": "short_answer" }),
        json!({ "id": "order", "prompt": "Put these in order, the nearest first.", "kind": "ordering",
                "items": ["The Sun", "The Moon"], "correctAnswers": ["The Moon", "The Sun"] }),
    ];
    questions.extend((4..=20).map(|number| {
        json!({ "id": format!("tide-{number}"), "prompt": format!("Which one makes tide {number} higher?"),
                "kind": "multiple_choice", "choices": choices, "correctAnswer": "moon" })
    }));
    json!([{ "type": "quiz", "id": "exam", "title": "The tides", "mode": "exam", "examTimeLimit": 1800,
             "questions": questions }])
}

/// The exam as the app reads it.
fn quiz() -> Arc<Quiz> {
    let document = document(exam());
    let Node::Quiz(quiz) = &document.nodes[0] else { panic!("it is an exam") };
    Arc::new(quiz.clone())
}

fn now() -> u64 {
    keating_frame::now() as u64
}

/// The learner began so many milliseconds ago, wrote something, and closed the app.
fn begun(ago: u64, theatre: &mut Theatre) {
    let start = now() - ago;
    let mut run = ExamRun::new(quiz(), start);
    run.edit(start, |question, draft| draft.choose(question, "moon"));
    run.go_to(Some(1), start);
    run.edit(start, |_, draft| draft.text = "It is pulled less than the Earth.".to_owned());
    run.flag();
    let node = document(exam()).json()["nodes"][0].clone();
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let keeping = store.activities().set(&exam_key("tides", "exam"), &json::text(&run.json(&node)));
    theatre.runtime.block_on(keeping).expect("the exam is kept");
}

/// What is kept of an exam that is not handed in.
fn read(theatre: &mut Theatre) -> Option<String> {
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let key = exam_key("tides", "exam");
    let texts = theatre.runtime.block_on(store.activities().texts([key.clone()])).expect("the store answers");
    texts.into_iter().find(|(name, _)| *name == key).map(|(_, text)| text)
}

fn kept(bench: &mut Bench) -> Option<String> {
    read(&mut bench.theatre)
}

fn result(bench: &mut Bench) -> Option<QuizResult> {
    let deed = bench.table(|table| table.work.receipts().last().map(|receipt| receipt.action.deed.clone()))?;
    match deed {
        Deed::CompleteQuiz(result) => Some(result),
        other => panic!("not an exam: {other:?}"),
    }
}

#[test]
fn an_exam_is_answered_in_any_order_and_handed_in_once() {
    let mut bench = Bench::new(exam(), px(1500.0));
    bench.expect("30 minutes. The time starts when you begin, and goes on if you close Keating.");
    bench.photograph("exam-1-before");
    bench.until_open("Start exam");
    bench.click("Start exam");
    bench.expect("1 of 20");

    // A letter answers, Enter goes on.
    bench.press("a");
    bench.expect("1 answered");
    bench.press("enter");
    bench.expect("2 of 20");
    bench.write("The Earth is pulled away from under it.");
    bench.click("Flag for review");
    bench.expect("1 flagged");
    bench.click("Questions");
    bench.expect("Go to question 1, answered");
    bench.expect("Go to question 2, answered, flagged");
    bench.expect("Go to question 3, unanswered");
    bench.photograph("exam-2-questions");
    bench.click("Go to question 20, unanswered");
    bench.expect("20 of 20");
    bench.press("b");
    assert!(kept(&mut bench).is_some(), "it is there if the app is closed now");

    bench.click("Review exam");
    bench.expect("17 answers are incomplete.");
    bench.photograph("exam-3-review");
    bench.click("Question 3, unanswered: Put these in order, the nearest first.");
    bench.expect("3 of 20");
    // Rows to put in order are an answer as they stand.
    bench.expect("4 answered");
    bench.click("Review all answers");

    bench.table(|table| table.is_full = true);
    bench.click("Submit exam");
    bench.expect("The disk is full.");
    assert_eq!(result(&mut bench), None);
    bench.click("Submit exam");
    let result = result(&mut bench).expect("it is handed in");
    let named: Vec<_> = result.answers.iter().map(|answer| answer.question_id.as_str()).collect();
    assert_eq!(named, ["pull", "why", "order", "tide-20"]);
    assert_eq!((result.score, result.exam_timed_out), (1.0, Some(false)));
    assert_eq!(result.flagged_question_ids, ["why"]);
    assert_eq!(result.skipped_question_ids.len(), 16);

    bench.expect("4 of 20 answered");
    bench.expect("Question 1: Correct. What pulls the water most?");
    bench.expect("Question 4: skipped. Which one makes tide 4 higher?");
    bench.photograph("exam-4-result");
    // The answers are a part of the result now.
    bench.theatre.studio.wait(&bench.stage, Duration::from_millis(50));
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(kept(&mut bench), None);
}

#[test]
fn an_exam_goes_on_the_next_time() {
    let mut bench = Bench::after(|theatre| begun(5 * 60_000, theatre), exam(), px(1200.0));
    bench.until("2 of 20");
    bench.expect("2 answered");
    bench.expect("Unflag");
    let left = bench.theatre.studio.names(&bench.stage);
    let left = left.iter().find(|name| name.starts_with("Timer")).expect("there is a clock");
    assert!(left.contains("24:5") || left.contains("25:00"), "five of thirty minutes are over: {left}");
    bench.click("Review all answers");
    bench.expect("18 answers are incomplete.");
    bench.click("Back to questions");
    bench.expect("20 of 20");
}

#[test]
fn the_answers_are_locked_when_the_time_is_over() {
    // Five seconds are left when the lesson is opened, so that a busy computer has it on the page before they are over.
    let mut bench = Bench::after(|theatre| begun(1_795_000, theatre), exam(), px(1500.0));
    bench.until("2 of 20");
    bench.until("Your answers are locked. You can still read them.");
    assert!(!bench.has("Back to questions"));
    bench.click("All answers");
    bench.photograph("exam-5-time-is-up");
    // Nothing can be changed any more.
    bench.click("Your answer");
    bench.write(" And then?");
    bench.expect("2 answered");
    let kept = kept(&mut bench).expect("it is kept until it is handed in");
    assert!(kept.contains("It is pulled less than the Earth.") && !kept.contains("And then?"));
}

#[test]
fn an_answer_is_kept_when_the_learner_leaves_in_the_middle_of_it() {
    let mut bench = Bench::after(|theatre| begun(60_000, theatre), exam(), px(1200.0));
    bench.until("2 of 20");
    bench.click("Your answer");
    bench.press("ctrl-end");
    bench.write(" Both fall towards the Moon.");
    let kept = read(&mut bench.leave()).expect("it is kept until it is handed in");
    assert!(kept.contains("It is pulled less than the Earth. Both fall towards the Moon."), "{kept}");
}

#[test]
fn an_exam_that_ended_while_the_app_was_closed_can_be_handed_in() {
    let mut bench = Bench::after(|theatre| begun(3 * 3_600_000, theatre), exam(), px(1200.0));
    bench.until("Your answers are locked. You can still read them.");
    bench.click("Submit exam");
    let result = result(&mut bench).expect("it is handed in");
    let words: Vec<_> = result.answers.iter().map(|answer| answer.answer.as_str()).collect();
    assert_eq!(words, ["moon", "It is pulled less than the Earth."]);
    // The three hours after it count for nothing.
    assert_eq!((result.exam_timed_out, result.timing.total_ms), (Some(true), 1_800_000));
    bench.expect("Time limit reached.");
}
