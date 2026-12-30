//! The tutor's judgement of answers that only a reader can judge. The Rust
//! version of the tools in `web/src/keating/browser-tools/assessment.ts`.

use std::sync::Arc;

use keating_contracts::{
    question::{Grade, Verdict},
    text::trim,
};
use keating_core::failure::told;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{marked, written};
use crate::{
    notebook::{Notebook, Signal},
    tool::{Risk, Tool},
};

pub fn tools(notebook: &Arc<dyn Notebook>) -> Vec<Arc<dyn Tool>> {
    vec![feedback(notebook.clone()), grade_quiz(notebook.clone()), grade_question_checks(notebook.clone())]
}

fn feedback(notebook: Arc<dyn Notebook>) -> Arc<dyn Tool> {
    written("feedback", Risk::StateChange, move |call| {
        let notebook = notebook.clone();
        async move {
            let (name, signal) = match call.text("signal") {
                "up" => ("thumbs-up", Signal::Up),
                "down" => ("thumbs-down", Signal::Down),
                "confused" => ("confused", Signal::Confused),
                _ => return Err(told("signal must be 'up', 'down', or 'confused'.")),
            };
            let topic = Some(call.text("topic")).filter(|topic| !topic.is_empty()).unwrap_or("general");
            notebook.record_feedback(&call.session, topic, signal).await?;
            Ok(format!("Recorded {name} feedback for \"{topic}\"."))
        }
    })
}

fn grade_quiz(notebook: Arc<dyn Notebook>) -> Arc<dyn Tool> {
    written("grade_quiz", Risk::StateChange, move |call| {
        let notebook = notebook.clone();
        async move {
            let quiz = call.arguments["result_id"].as_str().filter(|id| !id.is_empty()).ok_or_else(|| {
                told(
                    "result_id is required — pass the `id` from the <keating-quiz-result> payload of the submission \
                     you are grading.",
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
                    "Pass a non-empty `grades` array — one entry per open-ended question, each with question_id and \
                     verdict (correct|partial|incorrect).",
                ));
            }
            let saved = notebook.grade_quiz(&call.session, quiz, &grades).await?;
            if saved.is_empty() {
                return Ok(format!(
                    "No submitted quiz has result_id \"{quiz}\" with an open-ended answer to these questions, so no \
                     grade was saved. Give the learner your feedback in your reply."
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
    })
}

fn grade_question_checks(notebook: Arc<dyn Notebook>) -> Arc<dyn Tool> {
    written("grade_question_checks", Risk::StateChange, move |call| {
        let notebook = notebook.clone();
        async move {
            let topic = call.text("topic");
            let results = call.list("results");
            if topic.is_empty() || results.is_empty() {
                return Err(told("Error: topic and at least one result are required."));
            }
            let mut pending = notebook.question_checks(topic).await?;
            pending.retain(|check| check["grading"] == "pending");
            let time = |check: &Value| check["createdAt"].as_f64().unwrap_or_default();
            pending.sort_by(|left, right| time(right).total_cmp(&time(left)));
            let mut graded = 0;
            for result in results {
                let question = trim(result["question"].as_str().unwrap_or_default());
                let Ok(verdict) = Verdict::deserialize(&result["verdict"]) else { continue };
                let check = pending.iter().find(|check| !question.is_empty() && check["question"] == question);
                let Some(id) = check.and_then(|check| check["id"].as_str()) else { continue };
                notebook.grade_question_check(id, verdict.credit(), result["misconception"].as_str()).await?;
                graded += 1;
            }
            let s = if graded == 1 { "" } else { "s" };
            Ok(match graded {
                0 => format!("No pending diagnostic checks matched the supplied questions for \"{topic}\"."),
                _ => format!("Recorded {graded} graded diagnostic check{s} for \"{topic}\"."),
            })
        }
    })
}
