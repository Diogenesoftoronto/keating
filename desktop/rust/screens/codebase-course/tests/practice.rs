//! Practice: a round, what is said about an answer, and questions that come back on their day.

mod common;

use common::*;
use gpui::{Role, test::TestQueryExt as _};
use keating_frame::{Shell, stage::Theatre};
use keating_kit::studio::Stage;

const KY: &str = "https://github.com/sindresorhus/ky";

fn to_practice(theatre: &mut Theatre, stage: &Stage<Shell>) {
    view(theatre, stage, "Practice");
    wait_for(theatre, stage, "What do you know about this code?");
}

#[test]
fn practice_begins_with_what_to_ask_about() {
    let mut theatre = theatre();
    let stage = theatre.open(at(KY), wide());
    to_practice(&mut theatre, &stage);
    picture(&mut theatre, &stage, "code-practice");
    assert!(says(&stage, &mut theatre, "Start 6 questions"));
    assert!(says(&stage, &mut theatre, "A mix of all of them."));
    // One kind, in one part.
    let chip = theatre.studio.act(&stage, |window, _| {
        let names = window.find_all_by_role(Role::Button).into_iter();
        names
            .filter_map(|one| one.label().map(str::to_owned))
            .find(|name| name.starts_with("Bug hunt"))
            .expect("a kind")
    });
    // The selected kind changes immediately. The reader sends the new count
    // and the corresponding start button together on a later frame.
    let all = theatre.studio.act(&stage, |window, _| {
        window
            .elements()
            .iter()
            .filter_map(|element| element.label())
            .find(|name| name.ends_with("not asked yet"))
            .expect("the number of questions before filtering")
            .to_owned()
    });
    press(&mut theatre, &stage, Role::Button, &chip);
    wait(&mut theatre, &stage, "only that kind", |window, _| {
        !there(window, "A mix") && !has(window, &all) && there(window, "not asked yet")
    });
    theatre.studio.photograph(&stage, "code-practice-one-kind");
    let start = theatre.studio.act(&stage, |window, _| {
        let names = window.find_all_by_role(Role::Button).into_iter();
        names.filter_map(|one| one.label().map(str::to_owned)).find(|name| name.starts_with("Start ")).expect("a start")
    });
    press(&mut theatre, &stage, Role::Button, &start);
    wait_for(&mut theatre, &stage, "Question 1 of");
    wait_for(&mut theatre, &stage, "I don't know");
    picture(&mut theatre, &stage, "code-practice-bug-hunt");
}

#[test]
fn a_round_asks_judges_and_says_how_it_went() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    to_practice(&mut theatre, &stage);
    press(&mut theatre, &stage, Role::Button, "Start 6 questions");
    for number in 1..=6 {
        wait_for(&mut theatre, &stage, &format!("Question {number} of 6"));
        wait_for(&mut theatre, &stage, "I don't know");
        if number == 1 {
            picture(&mut theatre, &stage, "code-practice-question");
        }
        reach(&mut theatre, &stage, Role::Button, "I don't know");
        wait_for(&mut theatre, &stage, "Here is the answer.");
        if number == 1 {
            picture(&mut theatre, &stage, "code-practice-told");
            // The lines that settle it open beside the question.
            let line = theatre.studio.act(&stage, |window, _| {
                let names =
                    window.find_all_by_role(Role::Button).into_iter().chain(window.find_all_by_role(Role::Link));
                names.filter_map(|one| one.label().map(str::to_owned)).find(|name| name.contains(".ts:"))
            });
            let line = line.expect("the lines that settle it");
            let role = if theatre.studio.act(&stage, |window, _| {
                window.find_all_by_role(Role::Button).iter().any(|one| one.label() == Some(&line))
            }) {
                Role::Button
            } else {
                Role::Link
            };
            reach(&mut theatre, &stage, role, &line);
            wait_for(&mut theatre, &stage, "Close");
            wait_for(&mut theatre, &stage, " lines");
            picture(&mut theatre, &stage, "code-practice-lines");
            press(&mut theatre, &stage, Role::Button, "Close");
        }
        // Enter goes on, because the verdict has the keyboard.
        if number == 2 {
            theatre.studio.press(&stage, "enter");
        } else {
            reach(&mut theatre, &stage, Role::Button, if number == 6 { "See how it went" } else { "Next question" });
        }
    }
    wait_for(&mut theatre, &stage, "0 of 6 right");
    wait_for(&mut theatre, &stage, "Another round");
    picture(&mut theatre, &stage, "code-practice-round");
    let questions = record(&mut theatre)["questions"].as_object().expect("the questions").clone();
    assert_eq!(questions.len(), 6);
    assert!(questions.values().all(|one| one["right"] == false && one["srs"]["dueAt"].is_number()));
    assert_eq!(history(&mut theatre, "question-checks", 6).len(), 6);

    reach(&mut theatre, &stage, Role::Button, "Choose something else");
    wait_for(&mut theatre, &stage, "So far");
    picture(&mut theatre, &stage, "code-practice-so-far");

    let small = theatre.open(at(KY), narrow());
    to_practice(&mut theatre, &small);
    press(&mut theatre, &small, Role::Button, "Start 6 questions");
    wait_for(&mut theatre, &small, "I don't know");
    theatre.studio.photograph(&small, "code-practice-narrow");
    large(&mut theatre, &small, "code-practice-narrow-larger");
}
