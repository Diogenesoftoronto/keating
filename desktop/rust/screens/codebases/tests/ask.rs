//! A conversation beside the code: it reads the code with its own tools, its references open the lines, lines go along
//! with a question, and the list of lessons leads back to it.

mod common;

use std::time::Duration;

use common::*;
use gpui::{
    MouseButton, Role, point,
    test::{TestEventExt as _, TestQueryExt as _},
};
use keating_frame::{
    Place, Screen, Shell,
    stage::{Line, Play, Theatre, last_answer},
};
use keating_kit::studio::Stage;
use keating_screen_codebases::SCREEN;
use serde_json::json;

/// A link in an answer has no name of its own, so this presses all over the last answer.
#[track_caller]
fn follow_links_until(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    for place in 0..90 {
        if theatre.studio.act(stage, |window, _| there(window, words)) {
            return;
        }
        theatre.studio.act(stage, |window, cx| {
            // The page moves when it says something above itself.
            let answer = window.find_all_by_label("Keating").last().unwrap().bounds();
            let across = [0.12, 0.45, 0.78][place % 3];
            let down = answer.size.height * ((place / 3) as f32 / 30.0);
            let place = point(answer.left() + answer.size.width * across, answer.top() + down);
            window.pointer_move(place, None, cx);
            window.pointer_down(place, MouseButton::Left, cx);
            window.pointer_up(place, MouseButton::Left, cx);
        });
        theatre.studio.wait(stage, Duration::from_millis(10));
    }
    wait_for(theatre, stage, words);
}

#[test]
fn a_conversation_reads_the_code_and_its_references_open_the_lines() {
    static SCREENS: [Screen; 2] = [keating_screen_lesson::SCREEN, SCREEN];
    let play = Play(vec![
        Line::Then(|step| {
            assert!(step.system.contains("## This conversation is about one repository"));
            assert!(step.system.contains("Then one question that makes them use it"));
            let tools: Vec<_> = step.tools.iter().map(|tool| tool.name.as_str()).collect();
            assert!(tools.starts_with(&["current_view", "search_code", "read_code"]), "{tools:?}");
            assert!(!tools.contains(&"start_practice") && !tools.contains(&"remember_learner_profile"), "{tools:?}");
            Line::Use("read_code", json!({ "path": "src/water.ts" }))
        }),
        Line::Then(|step| {
            let read: String = step.messages.last().into_iter().flat_map(|message| message.texts()).collect();
            assert!(read.contains("src/water.ts:1-") && read.contains("isThirsty"), "{read}");
            Line::Use("show_code", json!({ "path": "src/water.ts", "start_line": 5, "end_line": 7 }))
        }),
        Line::Say(
            "A bed is thirsty when its **soil is dry**, whatever the day is [src/water.ts:5-7]. `main.ts` asks this of \
             every bed [src/main.ts:5-7]. There is no timer [src/timer.ts:3].\n\nWhat would change if `thirsty` looked \
             at the day as well?",
        ),
        Line::Then(|step| {
            let told: String = step.messages.last().into_iter().flat_map(|message| message.texts()).collect();
            assert!(told.contains("Why this one?") && told.contains("return beds.filter"), "{told}");
            assert!(step.system.contains("Do not quiz them unless they ask."));
            Line::Use("current_view", json!({}))
        }),
        Line::Then(|step| {
            let seen: String = step.messages.last().into_iter().flat_map(|message| message.texts()).collect();
            assert!(seen.contains("src/main.ts"), "{seen}");
            Line::Say("It keeps only the beds that need water [src/main.ts:6].")
        }),
    ]);
    let mut theatre = Theatre::new(play, &SCREENS);
    theatre.connect();
    let folder = garden(&theatre);
    let link = format!("folder:{}", folder.display());
    let stage = theatre.open(at(&link), wide());
    wait_for(&mut theatre, &stage, "What it is");
    press(&mut theatre, &stage, Role::Button, "Ask");
    wait_for(&mut theatre, &stage, "Start here: Why does this project exist, and who makes it?");
    wait_for(&mut theatre, &stage, "Claude");
    picture(&mut theatre, &stage, "code-ask");

    // The finder hands a question on.
    press(&mut theatre, &stage, Role::Button, "Find a file, a name or text, or ask a question");
    wait_for(&mut theatre, &stage, "Results");
    theatre.studio.write(&stage, "When is a bed thirsty?");
    press(&mut theatre, &stage, Role::Button, "Ask Keating");
    // The tutor puts lines on the screen, and what it says about them leads to the code.
    wait_for(&mut theatre, &stage, "src/water.ts, ");
    wait(&mut theatre, &stage, "the answer", |_, cx| last_answer(cx).starts_with("A bed is thirsty"));
    wait_for(&mut theatre, &stage, "Copy the answer");
    picture(&mut theatre, &stage, "code-ask-answer");
    follow_links_until(&mut theatre, &stage, "Keating pointed at lines that are not in this commit.");
    follow_links_until(&mut theatre, &stage, "src/main.ts, 9 lines");
    press(&mut theatre, &stage, Role::Button, "Put this away");

    // The learner wants answers only, and takes a line along.
    theatre.studio.click(&stage, "Just answer");
    press_word(&mut theatre, &stage, "6:", "return");
    theatre.studio.press(&stage, "enter");
    press(&mut theatre, &stage, Role::Button, "Ask about it");
    wait_for(&mut theatre, &stage, "Add a comment to quote 1");
    picture(&mut theatre, &stage, "code-ask-quote");
    theatre.studio.click(&stage, "Add a comment to quote 1");
    theatre.studio.write(&stage, "Why this one?");
    theatre.studio.press(&stage, "enter");
    theatre.studio.click(&stage, "Send");
    wait(&mut theatre, &stage, "the second answer", |_, cx| last_answer(cx).starts_with("It keeps only"));

    // Escape closes it, and what was said stays.
    theatre.studio.press(&stage, "escape");
    wait(&mut theatre, &stage, "it is closed", |window, _| !has(window, "Guide me"));
    press(&mut theatre, &stage, Role::Button, "Ask");
    wait_for(&mut theatre, &stage, "Go to source");

    // In a small window it stands over a part of the page.
    let small = theatre.open(at(&link), narrow());
    wait_for(&mut theatre, &small, "How it got here");
    press(&mut theatre, &small, Role::Button, "Ask");
    wait_for(&mut theatre, &small, "Go to source");
    picture(&mut theatre, &small, "code-ask-narrow");
    large(&mut theatre, &small, "code-ask-narrow-large");

    // The list of lessons says what it is about, and leads back.
    let list = theatre.open(Place::at("lesson"), wide());
    wait_for(&mut theatre, &list, "about garden");
    let name = theatre.studio.names(&list).into_iter().find(|name| name.contains("about garden")).unwrap();
    theatre.studio.click(&list, name.split(['“', '”']).nth(1).unwrap());
    wait_for(&mut theatre, &list, "Guide me");
    wait_for(&mut theatre, &list, "Go to source");
}

#[test]
fn a_conversation_goes_on_when_the_code_has_moved_on() {
    let mut theatre = with_tutor(Play(vec![
        Line::Say("The dry days are counted here [src/water.ts:7]."),
        Line::Then(|step| {
            assert!(step.system.contains("The code has been brought up to date since"));
            Line::Say("Now they are counted there [src/water.ts:9].")
        }),
    ]));
    theatre.connect();
    let folder = garden(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "How it got here");
    press(&mut theatre, &stage, Role::Button, "Ask about it");
    wait_for(&mut theatre, &stage, "Copy the answer");

    let water = std::fs::read_to_string(folder.join("src/water.ts")).unwrap();
    std::fs::write(folder.join("src/water.ts"), format!("// Rain counts too.\n\n{water}")).unwrap();
    git(&folder, &["commit", "-qam", "Say that rain counts too"], "2024-03-05T10:00:00Z");
    press(&mut theatre, &stage, Role::Button, "Look whether the code has moved on");
    wait_for(&mut theatre, &stage, "This is commit ");
    wait_for(&mut theatre, &stage, "Copy the answer");
    follow_links_until(&mut theatre, &stage, "This was written about commit ");
    picture(&mut theatre, &stage, "code-ask-moved");
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "And now?");
    theatre.studio.press(&stage, "enter");
    wait(&mut theatre, &stage, "the second answer", |_, cx| last_answer(cx).starts_with("Now they are"));
    follow_links_until(&mut theatre, &stage, "src/water.ts, 10 lines");
}
