//! What Keating changed in how it teaches, whether it helped in its trials, and taking it back.

use keating_frame::{ActiveKeating as _, stage::Theatre};
use keating_kit::{Choices, TextScale};

use crate::{learner, open, press, sees, starts_on, theatre};

const SECOND: &str = "00000000-0000-4000-8000-000000000008";

fn tried() -> Theatre {
    let mut theatre = theatre();
    learner::tried(&mut theatre);
    learner::older_runs(&theatre);
    theatre
}

/// What a tutor is told in a lesson that begins now, beyond its usual instructions.
fn told(theatre: &mut Theatre) -> Option<String> {
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let usual = keating_tutor::prompt::usual(store.settings());
    theatre.run(async move { store.teaching().instructions(&usual).await }).unwrap()
}

#[test]
fn it_lists_what_was_tried_and_what_is_in_use() {
    let mut theatre = tried();
    let stage = open(&mut theatre, "", 1280.0, 1500.0);
    press(&mut theatre, &stage, "How Keating teaches");
    sees(&mut theatre, &stage, "Take it back: One step at a time");
    for words in [
        "Take it back: Ask for the reason",
        "The learners in these conversations were made up, and a model judged the replies.",
        "Open One step at a time. Passed both checks. In use in new chats. ",
        "Open Praise more. Not used: the gain was too small, the gain could be chance. ",
        "Open Draw it. Stopped before the end: the first check broke off. Nothing changed. ",
        "Open Wording of the “learn” prompt. A proposal only.",
        "Open Derivatives. Best score 64.8 out of 100",
        "Summary of your saved answers: 58.4 out of 100",
        "2 older attempts: 1 kept, 1 rejected.",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph_both(&stage, "teaching");
}

#[test]
fn a_rule_says_what_it_changed_and_is_taken_back() {
    let mut theatre = tried();
    assert!(told(&mut theatre).unwrap().contains("Give one step, then wait."));
    let stage = open(&mut theatre, "teaching", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "Open One step");
    press(&mut theatre, &stage, "Open One step");
    sees(&mut theatre, &stage, "Passed both checks. In use in new chats.");
    for words in [
        "Give one step, then wait.",
        "Long answers hide the step that matters.",
        "After a right answer, ask why it is right.",
        "Passed: 50% before, 100% after",
        "Before: 50%",
        "Went better",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph_both(&stage, "teaching-run");
    press(&mut theatre, &stage, "The report as it was written");
    sees(&mut theatre, &stage, "# Teaching experiment");

    press(&mut theatre, &stage, "Take it back");
    sees(&mut theatre, &stage, "Passed both checks. Not in use now.");
    let told_now = told(&mut theatre).unwrap();
    assert!(told_now.contains("ask why it is right") && !told_now.contains("Give one step"));
    press(&mut theatre, &stage, "Use it again");
    sees(&mut theatre, &stage, "Passed both checks. In use in new chats.");
    assert!(told(&mut theatre).unwrap().contains("Give one step, then wait."));
    press(&mut theatre, &stage, "Back to how Keating teaches");

    // The first rule goes with the one that was built on it.
    sees(&mut theatre, &stage, "Take it back: Ask for the reason");
    press(&mut theatre, &stage, "Take it back: Ask for the reason");
    sees(&mut theatre, &stage, "Keating teaches by the instructions that it came with.");
    assert_eq!(told(&mut theatre), None);
}

#[test]
fn a_choice_that_cannot_be_kept_says_so() {
    let mut theatre = tried();
    let raw = format!("raw/{SECOND}-holdout-candidate");
    let stage = open(&mut theatre, "teaching", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "Take it back: One step");
    press(&mut theatre, &stage, "Take it back: One step");
    sees(&mut theatre, &stage, "Open One step at a time. Passed both checks. Not in use now.");
    press(&mut theatre, &stage, "Open One step");
    sees(&mut theatre, &stage, "Use it again");
    theatre.memory.set("keating-teaching-evolution/records", &raw, serde_json::json!({ "id": raw, "value": {} }));
    press(&mut theatre, &stage, "Use it again");
    sees(&mut theatre, &stage, "The records of this change are not complete, so it was left as it is.");
}

#[test]
fn an_older_run_shows_its_numbers() {
    let mut theatre = tried();
    let stage = open(&mut theatre, "teaching/evolutions-1", 1280.0, 1000.0);
    sees(&mut theatre, &stage, "Best score 64.75 out of 100.");
    for words in
        ["Questions before answers, 0.6, 0.75, +0.15", "Exercises, 3, 4, +1", "Compared with the run of 5 Jun 2026"]
    {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph(&stage, "teaching-older");
    theatre.studio.close(stage);
    let stage = open(&mut theatre, "teaching/gone", 1280.0, 1000.0);
    sees(&mut theatre, &stage, "This run is not here");
}

#[test]
fn nothing_tried_says_so() {
    let mut theatre = theatre();
    let stage = open(&mut theatre, "teaching", 1280.0, 900.0);
    sees(&mut theatre, &stage, "Nothing was changed");
    theatre.studio.photograph(&stage, "teaching-empty");
}

#[test]
fn it_fits_a_narrow_window_and_larger_text() {
    let mut theatre = tried();
    let stage = open(&mut theatre, &format!("teaching/{SECOND}"), 760.0, 1700.0);
    sees(&mut theatre, &stage, "Passed both checks.");
    theatre.studio.photograph(&stage, "teaching-narrow");
    theatre.studio.close(stage);
    let stage = open(&mut theatre, "teaching", 1280.0, 1600.0);
    sees(&mut theatre, &stage, "Open One step");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, high_contrast: true, ..Choices::default() });
    theatre.studio.photograph(&stage, "teaching-larger");
}
