//! Lessons: every kind of step, what is said about an answer, and the place that is kept.

mod common;

use std::collections::HashSet;

use common::*;
use gpui::{Role, Window, test::TestQueryExt as _};
use keating_frame::{Shell, stage::Theatre};
use keating_kit::studio::Stage;

/// Where in its lesson the page says that the learner is.
fn step(window: &Window) -> Option<String> {
    let place = |name: &str| name.starts_with("Step ") || name == "The end of this lesson";
    window
        .find_all_by_role(Role::Status)
        .into_iter()
        .find_map(|one| one.label().filter(|name| place(name)).map(str::to_owned))
}

fn has_button(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) -> bool {
    theatre
        .studio
        .act(stage, |window, _| window.find_all_by_role(Role::Button).iter().any(|button| button.label() == Some(name)))
}

fn go_on(theatre: &mut Theatre, stage: &Stage<Shell>) {
    let next = if has_button(theatre, stage, "Next") { "Next" } else { "Finish the lesson" };
    reach(theatre, stage, Role::Button, next);
}

/// The units of the small project.
const UNITS: [&str; 4] = ["Find your way around", "Follow one run from start to end", "Inside src", "Make a change"];

#[test]
fn every_step_of_the_course_can_be_seen_answered_and_left() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    press(&mut theatre, &stage, Role::Button, "Start with unit 1");
    wait_for(&mut theatre, &stage, "Step 1 of");
    let (mut seen, mut lessons, mut units) = (HashSet::new(), 0, 0);
    loop {
        let here = theatre.studio.act(&stage, |window, _| step(window)).expect("a step");
        let kind = here.split(" · ").nth(1).unwrap_or("End").to_lowercase().replace(' ', "-").replace('?', "");
        let is_first = seen.insert(kind.clone());
        let show = |theatre: &mut Theatre, more: &str| {
            if is_first {
                picture(theatre, &stage, &format!("code-step-{kind}{more}"));
            }
        };
        show(&mut theatre, "");
        if has_button(&mut theatre, &stage, "I don't know") {
            reach(&mut theatre, &stage, Role::Button, "I don't know");
            loop {
                wait_for(&mut theatre, &stage, "Here is the answer.");
                show(&mut theatre, "-told");
                let on = ["Go there", "See where it ends"].into_iter().find(|on| has_button(&mut theatre, &stage, on));
                let Some(on) = on else { break };
                reach(&mut theatre, &stage, Role::Button, on);
                if on == "See where it ends" {
                    wait_for(&mut theatre, &stage, "The calls, one after the other");
                    show(&mut theatre, "-end");
                    break;
                }
                reach(&mut theatre, &stage, Role::Button, "I don't know");
            }
            wait(&mut theatre, &stage, "a way on", |window, _| {
                window
                    .find_all_by_role(Role::Button)
                    .iter()
                    .any(|one| matches!(one.label(), Some("Next" | "Finish the lesson")))
            });
        } else if has_button(&mut theatre, &stage, "I can't say it yet") {
            reach(&mut theatre, &stage, Role::Button, "I can't say it yet");
            show(&mut theatre, "-told");
        } else if has_button(&mut theatre, &stage, "Go on without them") {
            loop {
                let card = theatre.studio.act(&stage, |window, _| {
                    let cards = window.find_all_by_role(Role::Button);
                    cards
                        .iter()
                        .filter_map(|one| one.label())
                        .find(|name| name.ends_with("Turn over"))
                        .map(str::to_owned)
                });
                let Some(card) = card else { break };
                reach(&mut theatre, &stage, Role::Button, &card);
            }
            show(&mut theatre, "-turned");
            reach(&mut theatre, &stage, Role::Button, "Go on without them");
        }
        if theatre.studio.act(&stage, |window, _| step(window)).as_ref() == Some(&here)
            && (has_button(&mut theatre, &stage, "Next") || has_button(&mut theatre, &stage, "Finish the lesson"))
        {
            go_on(&mut theatre, &stage);
        }
        wait(&mut theatre, &stage, "the next step", |window, _| step(window).is_some_and(|now| now != here));
        if says(&stage, &mut theatre, "The end of this lesson") {
            lessons += 1;
            // The last unit offers an earlier lesson again because code edits are still open on desktop.
            if lessons == 9 {
                assert!(says(&stage, &mut theatre, "Plan a change to rankNotes"));
                break;
            }
            if seen.insert("end".to_owned()) {
                picture(&mut theatre, &stage, "code-lesson-end");
            }
            let on = theatre.studio.act(&stage, |window, _| {
                let page = window.find_all_by_role(Role::Button);
                let names = page.iter().filter_map(|one| one.label());
                names.map(str::to_owned).find(|name| ["Next lesson", "Go to the checkpoint"].contains(&name.as_str()))
            });
            let Some(on) = on else { break };
            if on == "Go to the checkpoint" {
                // The first lesson of the unit after this one.
                units += 1;
                let Some(unit) = UNITS.get(units) else { break };
                let row = theatre.studio.act(&stage, |window, _| {
                    let rows = window.find_all_by_role(Role::Button);
                    let mut names = rows.iter().filter_map(|row| row.label());
                    names.find(|name| name.starts_with(unit)).expect("the unit is in the rail").to_owned()
                });
                press(&mut theatre, &stage, Role::Button, &row);
                wait_for(&mut theatre, &stage, "Lessons");
                let first = theatre.studio.act(&stage, |window, _| {
                    let list = window
                        .find_all_by_role(Role::List)
                        .into_iter()
                        .find(|list| list.label() == Some("Lessons"))
                        .expect("lessons")
                        .bounds();
                    let row = window
                        .find_all_by_role(Role::Button)
                        .into_iter()
                        .find(|row| list.contains(&row.bounds().center()))
                        .expect("a lesson");
                    row.label().unwrap().to_owned()
                });
                reach(&mut theatre, &stage, Role::Button, &first);
                wait_for(&mut theatre, &stage, "Step 1 of");
                continue;
            }
            reach(&mut theatre, &stage, Role::Button, &on);
            wait(&mut theatre, &stage, "the next lesson", |window, _| {
                step(window).is_some_and(|now| now != "The end of this lesson")
            });
        }
    }
    assert_eq!(lessons, 9, "all lessons in the four units of Jotter");
}

/// Goes to a step by the contents.
fn to_step(theatre: &mut Theatre, stage: &Stage<Shell>, unit: &str, lesson: &str, step: &str) {
    for (part, then) in [(unit, "Lessons"), (lesson, "Step 1 of"), (step, step)] {
        let row = theatre.studio.act(stage, |window, _| {
            let rail = window.find_all_by_role(Role::Navigation).into_iter().next().expect("the contents").bounds();
            let rows = window.find_all_by_role(Role::Button).into_iter();
            let mut rows = rows.filter(|row| rail.contains(&row.bounds().center()));
            let row = rows.find(|row| row.label().is_some_and(|label| label.starts_with(part)));
            row.unwrap_or_else(|| panic!("{part} is in the contents")).label().unwrap().to_owned()
        });
        press(theatre, stage, Role::Button, &row);
        wait_for(theatre, stage, then);
    }
}

fn done(theatre: &mut Theatre, step: &str) -> serde_json::Value {
    record(theatre)["course"]["activities"][step].clone()
}

#[test]
fn a_right_answer_counts_for_what_it_was_given_with() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    let unit = "Find your way around";
    to_step(&mut theatre, &stage, unit, "Which file would you open?", "What would this touch?");
    // The hint is there to be taken, and it is said what it costs.
    wait_for(&mut theatre, &stage, "Give me a hint");
    picture(&mut theatre, &stage, "code-step-impact");
    press(&mut theatre, &stage, Role::Button, "Give me a hint");
    picture(&mut theatre, &stage, "code-step-impact-hint");
    let file = |theatre: &mut Theatre, stage: &Stage<Shell>, name: &str| {
        press(theatre, stage, Role::CheckBox, name);
    };
    file(&mut theatre, &stage, "src/cli.ts. Defines main.");
    reach(&mut theatre, &stage, Role::Button, "Check");
    wait_for(&mut theatre, &stage, "Right.");
    wait_for(&mut theatre, &stage, "counts as answered with help");
    picture(&mut theatre, &stage, "code-step-impact-right");
    let impact = done(&mut theatre, "impact-7126f2951052");
    assert_eq!(impact["kind"], "assisted");
    assert_eq!(impact["credit"], 1);

    // Without a hint it is the learner's own.
    to_step(&mut theatre, &stage, unit, "Which file would you open?", "Where is it?");
    wait_for(&mut theatre, &stage, "Every note that holds at least one of the words");
    theatre.studio.press(&stage, "c");
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "Right.");
    assert_eq!(done(&mut theatre, "locate-which-does-d45af02214")["kind"], "independent");
    assert_eq!(history(&mut theatre, "question-checks", 2).len(), 2);
    // Enter goes on.
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "Step 2 of 5");
    // It stands there with its answer when the learner comes back, and can be done again.
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "You had this right.");
    press(&mut theatre, &stage, Role::Button, "Answer it again");
    wait_for(&mut theatre, &stage, "I don't know");
    assert!(!says(&stage, &mut theatre, "You had this right."));
}

#[test]
fn arrows_are_drawn_and_statements_are_moved_with_the_keyboard() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    to_step(&mut theatre, &stage, "Find your way around", "What jotter is made of", "Wire it up");
    wait_for(&mut theatre, &stage, "Three arrows are missing");
    for (from, to) in [("index.ts", "notebook.ts"), ("notebook.ts", "file.ts"), ("file.ts", "types.ts")] {
        for name in [from, to] {
            let node = theatre.studio.act(&stage, |window, _| {
                let nodes = window.find_all_by_role(Role::Button).into_iter();
                let mut names = nodes.filter_map(|one| one.label().map(str::to_owned));
                names.find(|label| label.starts_with(&format!("{name}. "))).expect("the box")
            });
            press(&mut theatre, &stage, Role::Button, &node);
        }
    }
    picture(&mut theatre, &stage, "code-step-wire-drawn");
    reach(&mut theatre, &stage, Role::Button, "Check");
    wait_for(&mut theatre, &stage, "Right.");
    picture(&mut theatre, &stage, "code-step-wire-right");
    assert_eq!(done(&mut theatre, "wire-e239ce2bf371")["credit"], 1);

    to_step(&mut theatre, &stage, "Follow one run from start to end", "How main works", "Put it back together");
    wait_for(&mut theatre, &stage, "Statement 1 of 6");
    // The fifth statement goes up to the second place, and the last one before the loop.
    for (from, by) in [(5, 3), (6, 2)] {
        let grip = format!("Statement {from} of 6. Move it with the up and down arrow keys");
        reach(&mut theatre, &stage, Role::Button, &grip);
        for _ in 0..by {
            theatre.studio.press(&stage, "up");
        }
    }
    reach(&mut theatre, &stage, Role::Button, "Check");
    wait_for(&mut theatre, &stage, "Right.");
    picture(&mut theatre, &stage, "code-step-arrange-right");
    assert_eq!(done(&mut theatre, "arrange-5d0ab6016340")["credit"], 1);
}

#[test]
fn an_explanation_is_kept_while_it_is_written_and_compared_with_the_code() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    let to = |theatre: &mut Theatre, stage: &Stage<Shell>| {
        to_step(theatre, stage, "Follow one run from start to end", "Follow the calls from main", "Say it back");
        wait_for(theatre, stage, "Compare with the code");
    };
    to(&mut theatre, &stage);
    theatre.studio.write(&stage, "main opens the notebook, which reads the file and turns its text into notes");
    // Half written, and there again after something else was looked at.
    view(&mut theatre, &stage, "Files");
    wait_for(&mut theatre, &stage, "Pick a file");
    view(&mut theatre, &stage, "Course");
    wait_for(&mut theatre, &stage, "Compare with the code");
    press(&mut theatre, &stage, Role::Button, "Compare with the code");
    wait_for(&mut theatre, &stage, "Tick what yours said too");
    let point = theatre.studio.act(&stage, |window, _| {
        window.find_all_by_role(Role::CheckBox).first().expect("a point").label().unwrap().to_owned()
    });
    press(&mut theatre, &stage, Role::CheckBox, &point);
    picture(&mut theatre, &stage, "code-step-explain-compared");
    press(&mut theatre, &stage, Role::Button, "Finish the lesson");
    wait_for(&mut theatre, &stage, "The end of this lesson");
    let explained = done(&mut theatre, "explain-3706f8fcad5e");
    assert_eq!(explained["kind"], "assisted");
    // What a learner says about themselves waits for a judge.
    let checks = history(&mut theatre, "question-checks", 1);
    assert_eq!(checks[0]["grading"], "pending");
    assert_eq!(checks[0]["assisted"], true);
}

#[test]
fn names_that_are_kept_come_back_in_review() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    to_step(&mut theatre, &stage, "Find your way around", "Which file would you open?", "Keep the names");
    wait_for(&mut theatre, &stage, "0 of 4 turned over");
    for name in ["Note", "splitWords", "Notebook", "rankNotes"] {
        reach(&mut theatre, &stage, Role::Button, &format!("{name}. Turn over"));
    }
    reach(&mut theatre, &stage, Role::Button, "Keep them for review");
    wait_for(&mut theatre, &stage, "The end of this lesson");
    let decks = history(&mut theatre, "decks", 1);
    assert_eq!((decks.len(), decks[0]["cards"].as_array().map(Vec::len)), (1, Some(4)));
    // Once more: they are held already, and nothing is kept twice.
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "These are kept with your cards");
    picture(&mut theatre, &stage, "code-step-cards-kept");
}
