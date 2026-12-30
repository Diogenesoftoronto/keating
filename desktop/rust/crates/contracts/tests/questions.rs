//! Holds answers and grades to what was recorded from the web app.

use std::collections::HashMap;

use keating_cases::{Args, gives, hold};
use keating_contracts::question::{
    Answer, Grade, Outcome, Question, Response, Row, Summary,
    math::{Problem, Verdict},
    result_id,
};
use serde_json::{Value, json};

fn question(args: &Args, index: usize) -> Question {
    let value: Value = args.get(index);
    Question::read(&value).unwrap_or_else(|| panic!("{value} is no question"))
}

/// An answer as a card holds it: a row may have no choice yet.
fn answer(value: &Value) -> Answer {
    let texts = |name: &str| serde_json::from_value::<Vec<String>>(value[name].clone()).unwrap();
    let words = |value: &Value| value.as_str().map(ToOwned::to_owned);
    match value["type"].as_str().unwrap() {
        "text" => Answer::Text { answer: words(&value["answer"]).unwrap() },
        "choice" => Answer::Choice { option_ids: texts("optionIds"), text: words(&value["text"]) },
        "blanks" => Answer::Blanks { answers: texts("answers") },
        "order" => Answer::Order { items: texts("items") },
        "rows" => {
            let row = |row: &Value| Row {
                item: words(&row["item"]).unwrap(),
                option_id: words(&row["optionId"]).unwrap(),
                reason: words(&row["reason"]),
            };
            Answer::Rows { rows: value["rows"].as_array().unwrap().iter().map(row).collect() }
        }
        kind => panic!("{kind} is no answer"),
    }
}

#[test]
fn answers_are_saved_and_read_like_on_the_web() {
    hold("question-response", |call, args, _| match call {
        "answerForQuizResponse" => gives(answer(&args.get(0)).saved()),
        "responseHasAnswer" => gives(answer(&args.get(0)).is_given()),
        "quizResponseForAnswer" => {
            let question = question(args, 0);
            gives(Response { answer: question.read_answer(&args.get::<String>(1)), question_id: question.id })
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn answers_are_worth_what_they_are_worth_on_the_web() {
    hold("objective-quiz", |call, args, _| {
        let question = question(args, 0);
        match call {
            "isOpenEndedQuestion" => gives(question.is_open()),
            "referenceAnswer" => gives(question.reference_answer()),
            "isSemanticAssessmentQuestion" => gives(question.is_judged_by_meaning()),
            "gradeQuestionResponse" => gives(question.credit(&answer(&args.get(1)))),
            "gradeSubmittedAnswer" => gives(match question.first_credit(&answer(&args.get(1))) {
                Some(score) => json!({"grading": "auto", "score": score}),
                None => json!({"grading": "pending"}),
            }),
            "objectiveCredit" => gives(question.saved_credit(&args.get::<String>(1))),
            _ => panic!("{call} is not written in Rust"),
        }
    });
}

#[test]
fn a_quiz_ends_like_on_the_web() {
    hold("quiz-progress", |call, args, _| match call {
        "summarizeQuiz" => {
            let questions: Vec<_> = args.get::<Vec<Value>>(0).iter().filter_map(Question::read).collect();
            let (answers, skipped): (HashMap<_, _>, Vec<_>) = (args.get(1), args.get(2));
            gives(Summary::of(&questions, &answers, &skipped, &args.get::<Vec<Grade>>(3)))
        }
        "quizOutcome" => {
            let options: Value = args.get(2);
            let grades: Vec<Grade> = serde_json::from_value(options["grades"].clone()).unwrap();
            let is_skipped = options["skipped"] == true;
            gives(
                match Outcome::of(&question(args, 0), args.get::<Option<String>>(1).as_deref(), is_skipped, &grades) {
                    Outcome::Unanswered => json!({"kind": "unanswered"}),
                    Outcome::Skipped => json!({"kind": "skipped"}),
                    Outcome::Pending => json!({"kind": "pending"}),
                    Outcome::Checked { is_correct } => json!({"kind": "objective", "correct": is_correct}),
                    Outcome::Graded { verdict, note: Some(note) } => {
                        json!({"kind": "graded", "verdict": verdict, "note": note})
                    }
                    Outcome::Graded { verdict, note: None } => json!({"kind": "graded", "verdict": verdict}),
                },
            )
        }
        "quizResultId" => gives(result_id(&args.get::<String>(0), &args.get::<String>(1))),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn sums_are_checked_like_on_the_web() {
    let problem = |args: &Args| Problem::read(&args.get(0));
    hold("math-verification", |call, args, _| match call {
        "validateMathProblem" => gives(problem(args).map(|problem| match problem {
            Problem::Arithmetic { expression } => json!({"kind": "arithmetic", "expression": expression}),
            Problem::LinearEquation { left, right } => {
                json!({"kind": "linear-equation", "left": left, "right": right, "variable": "x"})
            }
        })),
        "mathProblemPrompt" => gives(problem(args).unwrap().prompt()),
        "verifyMathAnswer" => {
            let Some(problem) = problem(args) else {
                let reason = "Invalid or out-of-bounds structured math problem.";
                return gives(json!({"status": "unsupported", "reason": reason, "prompt": ""}));
            };
            let found = problem.verify(&args.get::<String>(1));
            let status = match found.verdict {
                Verdict::Right => "verified",
                Verdict::Wrong => "rejected",
                Verdict::Unknown => "unsupported",
            };
            let mut answer = json!({"status": status, "reason": found.reason, "prompt": problem.prompt()});
            for (name, value) in [("expectedAnswer", found.expected), ("actualAnswer", found.actual)] {
                if let Some(value) = value {
                    answer[name] = value.into();
                }
            }
            gives(answer)
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn typed_answers_mean_the_same_choice_as_on_the_web() {
    hold("chat-answer", |_, args, _| gives(question(args, 0).typed_choice(&args.get::<String>(1))));
}
