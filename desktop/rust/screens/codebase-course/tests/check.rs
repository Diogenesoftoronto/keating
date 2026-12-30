//! Checkpoints: nothing that helps is in view, what was looked up counts, and the result says what comes back when.

mod common;

use common::*;
use gpui::{Role, test::TestQueryExt as _};
use keating_frame::{Shell, stage::Theatre};
use keating_kit::studio::Stage;
use serde_json::Value;

/// Opens the checkpoint of a unit from the first page of the course and begins it.
fn begin(theatre: &mut Theatre, stage: &Stage<Shell>, unit: &str) {
    reach(theatre, stage, Role::Link, &format!("Take its checkpoint now: {unit}"));
    wait_for(theatre, stage, "Can you do it without the lessons?");
    press(theatre, stage, Role::Button, "Begin");
    wait_for(theatre, stage, "Question 1 of 5");
}

fn answer(theatre: &mut Theatre, stage: &Stage<Shell>, number: usize, role: Role, name: &str) {
    wait_for(theatre, stage, &format!("Question {number} of 5"));
    reach(theatre, stage, role, name);
    let on = if number == 5 { "Answer and finish" } else { "Answer and go on" };
    reach(theatre, stage, Role::Button, on);
}

fn sitting(theatre: &mut Theatre, unit: &str) -> Value {
    record(theatre)["course"]["sittings"][unit][0].clone()
}

#[test]
fn a_checkpoint_shows_a_unit_when_enough_of_it_was_right() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    reach(&mut theatre, &stage, Role::Link, "Take its checkpoint now: Find your way around");
    wait_for(&mut theatre, &stage, "Can you do it without the lessons?");
    picture(&mut theatre, &stage, "code-checkpoint-before");
    press(&mut theatre, &stage, Role::Button, "Begin");
    wait_for(&mut theatre, &stage, "Question 1 of 5");
    println!("{}", all(&mut theatre, &stage));
    picture(&mut theatre, &stage, "code-checkpoint");
    // Titles of lessons can say what it asks about, and a hint would help.
    for helps in ["The whole course", "Contents", "Hint", "Give me a hint"] {
        assert!(!says(&stage, &mut theatre, helps), "“{helps}” is in view");
    }
    press(&mut theatre, &stage, Role::Button, "I don't know");
    answer(&mut theatre, &stage, 2, Role::CheckBox, "src/notebook.ts. Defines Notebook and tagsOf.");
    // Nothing is said about an answer until the last one.
    assert!(!says(&stage, &mut theatre, "Right."));
    answer(&mut theatre, &stage, 3, Role::RadioButton, "src/search/words.ts");
    // With the keyboard: the letter of the choice, and Enter.
    wait_for(&mut theatre, &stage, "Question 4 of 5");
    theatre.studio.press(&stage, "a");
    theatre.studio.press(&stage, "enter");
    answer(&mut theatre, &stage, 5, Role::RadioButton, "src/search/words.ts");

    wait_for(&mut theatre, &stage, "Shown: 4 of 5 right");
    picture(&mut theatre, &stage, "code-checkpoint-result");
    println!("{}", all(&mut theatre, &stage));
    // The one that was missed is open, with what the learner said and the lines that settle it.
    assert!(says(&stage, &mut theatre, "1 of 4 units shown"));
    let sitting = sitting(&mut theatre, "orientation");
    assert!(sitting["endedAt"].is_number() && sitting["helped"] != true);
    let credits: Vec<_> = sitting["credits"].as_object().unwrap().values().map(|one| one.as_f64().unwrap()).collect();
    assert_eq!(credits.iter().sum::<f64>(), 4.0);
    // The rest of Keating knows of it: the result of the checkpoint, as the web app writes it.
    let results = history(&mut theatre, "quiz-results", 1);
    assert_eq!((&results[0]["topic"], &results[0]["score"], &results[0]["totalQuestions"]), (
        &"local/jotter".into(),
        &4.into(),
        &5.into(),
    ));

    // It is not asked again on the same day.
    reach(&mut theatre, &stage, Role::Button, "Find your way around");
    wait_for(&mut theatre, &stage, "It is asked again");
    picture(&mut theatre, &stage, "code-course-unit-shown");
    assert!(says(&stage, &mut theatre, "Shown"));
}

#[test]
fn looking_something_up_turns_a_checkpoint_into_practice() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, narrow());
    begin(&mut theatre, &stage, "Find your way around");
    press(&mut theatre, &stage, Role::Button, "I don't know");
    wait_for(&mut theatre, &stage, "Question 2 of 5");
    assert!(!says(&stage, &mut theatre, "so this one is practice now"));
    view(&mut theatre, &stage, "Files");
    wait_for(&mut theatre, &stage, "Pick a file");
    view(&mut theatre, &stage, "Course");
    // It goes on at the question where it was left.
    wait_for(&mut theatre, &stage, "so this one is practice now");
    assert!(says(&stage, &mut theatre, "Question 2 of 5"));
    theatre.studio.photograph(&stage, "code-checkpoint-looked-up-narrow");
    assert_eq!(sitting(&mut theatre, "orientation")["helped"], true);
}

#[test]
fn a_checkpoint_goes_on_where_it_was_left_when_the_app_was_closed() {
    let mut theatre = theatre();
    let folder = jotter(&theatre);
    let link = format!("folder:{}", folder.display());
    let stage = theatre.open(at(&link), wide());
    to_course(&mut theatre, &stage);
    begin(&mut theatre, &stage, "Find your way around");
    press(&mut theatre, &stage, Role::Button, "I don't know");
    wait_for(&mut theatre, &stage, "Question 2 of 5");
    let mut theatre = theatre.restart(keating_frame::stage::Script(Vec::new()), &SCREENS);
    let stage = theatre.open(at(&link), wide());
    view(&mut theatre, &stage, "Course");
    wait_for(&mut theatre, &stage, "What to do next");
    press(&mut theatre, &stage, Role::Button, "Go on with it");
    wait_for(&mut theatre, &stage, "Question 2 of 5");
}
