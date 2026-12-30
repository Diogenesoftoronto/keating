//! The tutor's judgement of answers that only a reader can judge. The Rust
//! version of the tools in `web/src/keating/browser-tools/assessment.ts`.

use keating_contracts::{
    learning::{QUESTION_CHECKS, words::Signal},
    question::{Grade, Verdict},
    text::trim,
};
use keating_core::failure::{Result, told};
use keating_store::{Store, learning::Reaction};
use serde::Deserialize;
use serde_json::{Value, json};

use super::marked;
use crate::tool::Call;

pub async fn feedback(store: Store, call: Call) -> Result<String> {
    let (name, signal) = match call.text("signal") {
        "up" => ("thumbs-up", Signal::ThumbsUp),
        "down" => ("thumbs-down", Signal::ThumbsDown),
        "confused" => ("confused", Signal::Confused),
        _ => return Err(told("signal must be 'up', 'down', or 'confused'.")),
    };
    let topic = call.arguments["topic"].as_str().filter(|topic| !trim(topic).is_empty()).unwrap_or("general");
    let reaction = Reaction { topic, is_named: true, ..Reaction::default() };
    store.learning().save_feedback(signal, reaction, Some(&call.session)).await?;
    Ok(format!("Recorded {name} feedback for \"{topic}\"."))
}

pub async fn grade_quiz(store: Store, call: Call) -> Result<String> {
    let quiz = call.arguments["result_id"].as_str().filter(|id| !id.is_empty()).ok_or_else(|| {
        told(
            "result_id is required — pass the `id` from the <keating-quiz-result> payload of the submission you are \
             grading.",
        )
    })?;
    let mut grades: Vec<Grade> = Vec::new();
    for entry in call.list("grades") {
        let grade = Grade {
            question_id: entry["question_id"].as_str().unwrap_or_default().to_owned(),
            verdict: Verdict::deserialize(&entry["verdict"]).unwrap_or(Verdict::Partial),
            note: entry["note"].as_str().map(str::to_owned),
        };
        // The last word on a question counts.
        match grades.iter_mut().find(|known| known.question_id == grade.question_id) {
            Some(known) => *known = grade,
            None if grade.question_id.is_empty() => {}
            None => grades.push(grade),
        }
    }
    if grades.is_empty() {
        return Err(told(
            "Pass a non-empty `grades` array — one entry per open-ended question, each with question_id and verdict \
             (correct|partial|incorrect).",
        ));
    }
    let saved = store.learning().grade_quiz(quiz, &grades, Some(&call.session)).await?;
    if saved.is_empty() {
        return Ok(format!(
            "No submitted quiz has result_id \"{quiz}\" with an open-ended answer to these questions, so no grade was \
             saved. Give the learner your feedback in your reply."
        ));
    }
    let missed: Vec<_> =
        grades.iter().filter(|grade| !saved.contains(grade)).map(|grade| grade.question_id.as_str()).collect();
    let missed = if missed.is_empty() {
        String::new()
    } else {
        format!(" Not recorded, because they are already scored or not in this quiz: {}.", missed.join(", "))
    };
    let card = marked("keating-quiz-grade", &json!({ "resultId": quiz, "grades": saved }));
    Ok(format!("Recorded {} open-ended grade(s).{missed}\n\n{card}", saved.len()))
}

pub async fn grade_question_checks(store: Store, call: Call) -> Result<String> {
    let topic = call.text("topic");
    let results = call.list("results");
    if topic.is_empty() || results.is_empty() {
        return Err(told("Error: topic and at least one result are required."));
    }
    let mut pending = store.learning().all(QUESTION_CHECKS).await?;
    pending.retain(|check| check["topic"] == topic && check["grading"] == "pending");
    let time = |check: &Value| check["createdAt"].as_f64().unwrap_or_default();
    pending.sort_by(|left, right| time(right).total_cmp(&time(left)));
    let mut graded = 0;
    for result in results {
        let question = trim(result["question"].as_str().unwrap_or_default());
        let Ok(verdict) = Verdict::deserialize(&result["verdict"]) else { continue };
        let check = pending.iter().find(|check| !question.is_empty() && check["question"] == question);
        let Some(id) = check.and_then(|check| check["id"].as_str()) else { continue };
        store.learning().grade_check(id, verdict.credit(), result["misconception"].as_str()).await?;
        graded += 1;
    }
    let s = if graded == 1 { "" } else { "s" };
    Ok(match graded {
        0 => format!("No pending diagnostic checks matched the supplied questions for \"{topic}\"."),
        _ => format!("Recorded {graded} graded diagnostic check{s} for \"{topic}\"."),
    })
}
