//! Somebody opens Keating for the first time.

use std::sync::Arc;

use gpui::{App, Window, px, size, test::TestQueryExt as _};
use keating_contracts::{first_run::FIRST_RUN, pursuit};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell, profile,
    stage::{Script, Theatre, last_answer},
};
use keating_kit::{ActiveLook as _, Choices, TextScale, studio::Stage};
use keating_screen_lesson::SCREEN;
use keating_tutor::fake::{FakeNotOrganic, Reply};
use serde_json::{Value, json};

static SCREENS: [Screen; 1] = [SCREEN];

const GOAL: &str = "Why does the sea rise twice a day?";

fn newcomer(answers: &[&str]) -> Theatre {
    Theatre::new(Script(answers.iter().map(|answer| (*answer).to_owned()).collect()), &SCREENS).newcomer()
}

fn open(theatre: &mut Theatre) -> Stage<Shell> {
    theatre.open(Place::at("lesson"), size(px(1200.0), px(900.0)))
}

fn has(label: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| !window.find_all_by_label(label).is_empty()
}

fn waits_in_the_composer(window: &mut Window, _: &mut App) -> bool {
    window.find_all_by_label("Message Keating").iter().any(|field| field.value().is_some_and(|text| text == GOAL))
}

fn record(theatre: &mut Theatre) -> Value {
    theatre.studio.cx.update(|cx| cx.keating().store.settings().get(FIRST_RUN).unwrap_or_default())
}

#[test]
fn somebody_new_finds_their_question_in_the_composer() {
    let mut theatre = newcomer(&["The Moon pulls it."]);
    let stage = open(&mut theatre);
    // The keyboard is in the field already.
    assert!(theatre.studio.has(&stage, "Step 1 of 4: Question"));
    theatre.studio.write(&stage, GOAL);
    theatre.studio.photograph_both(&stage, "first-run-1-question");
    theatre.studio.click(&stage, "Continue");

    theatre.until(&stage, "who should answer", has("How would you like to chat?"));
    assert!(!theatre.studio.has(&stage, "Continue"), "nobody can answer yet");
    theatre.studio.click(&stage, "API key");
    theatre.studio.write(&stage, "not-a-real-key");
    theatre.studio.click(&stage, "Connect");

    theatre.until(&stage, "how to teach", has("How should Keating teach you?"));
    theatre.studio.click(&stage, "What should Keating call you?");
    theatre.studio.write(&stage, "Ana");
    theatre.studio.click(&stage, "Explain things in: Not answered");
    theatre.studio.click(&stage, "French");
    for answer in ["Keep asking", "Nudge me", "Warm", "Plain language"] {
        theatre.studio.click(&stage, answer);
    }
    theatre.studio.click(&stage, "Age range: Not answered");
    theatre.studio.click(&stage, "18–24");
    theatre.studio.photograph_both(&stage, "first-run-3-you");
    theatre.studio.click(&stage, "Clear Tone");
    theatre.studio.click(&stage, "Continue");

    theatre.until(&stage, "the end", has("You are set, Ana."));
    for fact in ["Claude Sonnet 4.6", "French", "Keep asking · Nudge me", GOAL] {
        assert!(theatre.studio.has(&stage, fact), "{fact}");
    }
    theatre.studio.photograph_both(&stage, "first-run-4-ready");
    theatre.studio.click(&stage, "Start chatting");
    theatre.until(&stage, "the question", waits_in_the_composer);

    let known = theatre.studio.cx.update(|cx| profile(cx));
    let answers = ["preferredName", "explainInLanguage", "socraticIntensity", "hintLevel", "tone", "ageBand"];
    assert_eq!(answers.map(|field| known.text(field)), ["Ana", "French", "deep", "moderate", "", "18-24"]);
    assert!(known.is("plainLanguage"));
    assert_eq!(pursuit::current(&known.pursuits()).unwrap().title, GOAL);
    assert_eq!(record(&mut theatre)["outcome"], "completed");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the answer", |_, cx| last_answer(cx) == "The Moon pulls it.");

    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = open(&mut theatre);
    theatre.until(&stage, "the lesson", has("Hide the lessons"));
}

#[test]
fn it_goes_on_where_the_learner_left_it() {
    let mut theatre = newcomer(&[]);
    let stage = open(&mut theatre);
    theatre.studio.write(&stage, GOAL);
    theatre.studio.click(&stage, "Continue");
    theatre.until(&stage, "who should answer", has("How would you like to chat?"));
    theatre.studio.click(&stage, "Skip this for now");
    theatre.until(&stage, "how to teach", has("How should Keating teach you?"));
    theatre.studio.click(&stage, "What should Keating call you?");
    theatre.studio.write(&stage, "Ana");
    theatre.studio.click(&stage, "Explain things in: Not answered");
    theatre.studio.press(&stage, "end");
    theatre.studio.press(&stage, "enter");
    theatre.studio.write(&stage, "Yoruba");
    // The learner closes the window. The record says where they were, and nothing about them.
    theatre.studio.close(stage);
    let written = json!({
        "version": 2, "outcome": "in-progress", "step": 2, "stepId": "you", "access": "keating", "mode": "form",
        "completedAt": null,
    });
    assert_eq!(record(&mut theatre), written);

    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = open(&mut theatre);
    theatre.until(&stage, "the same step", has("How should Keating teach you?"));
    let value = |theatre: &mut Theatre, label: &str| {
        let fields = theatre.studio.act(&stage, |window, _| {
            window
                .find_all_by_label(label)
                .iter()
                .filter_map(|field| field.value().map(str::to_owned))
                .collect::<Vec<_>>()
        });
        fields.concat()
    };
    assert_eq!(value(&mut theatre, "What should Keating call you?"), "Ana");
    assert_eq!(value(&mut theatre, "Explain things in (other)"), "Yoruba");
    theatre.studio.click(&stage, "Back");
    theatre.studio.click(&stage, "Back");
    assert_eq!(value(&mut theatre, "Your question"), GOAL);

    // Escape closes a menu, and only then the first run. The question still goes into the composer.
    theatre.studio.click(&stage, "Continue");
    theatre.studio.click(&stage, "Skip this for now");
    theatre.studio.click(&stage, "Text size: Not answered");
    theatre.studio.press(&stage, "escape");
    assert!(theatre.studio.has(&stage, "How should Keating teach you?"));
    theatre.studio.press(&stage, "escape");
    theatre.until(&stage, "the question", waits_in_the_composer);
    assert_eq!((&record(&mut theatre)["outcome"], &record(&mut theatre)["step"]), (&json!("skipped"), &json!(2)));
}

#[test]
fn a_new_learner_signs_in() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let server = Arc::new(runtime.block_on(FakeNotOrganic::start([Reply::text("The Moon pulls it.")])).unwrap());
    let place = server.place();
    let mut theatre = Theatre::with(|store| Services::at(place, store).unwrap(), &SCREENS).newcomer();
    let stage = open(&mut theatre);
    theatre.studio.click(&stage, GOAL_EXAMPLE);
    theatre.studio.click(&stage, "Continue");
    theatre.until(&stage, "the doors", has("Use Keating"));
    theatre.studio.photograph_both(&stage, "first-run-2-model");
    theatre.studio.click(&stage, "Sign in or create an account");
    theatre.until(&stage, "the browser", has("Cancel"));
    let page = theatre.visited.borrow_mut().pop().expect("the app opened a page");
    theatre.runtime.block_on(server.visit(&page)).expect("the page answers");
    theatre.until(&stage, "how to teach", has("How should Keating teach you?"));
    // Back, and the learner sees who answers.
    theatre.studio.click(&stage, "Back");
    theatre.until(&stage, "who answers", has("GPT-6 Luna answers you."));
    theatre.studio.click(&stage, "Continue");
    theatre.studio.click(&stage, "Go straight to chat");
    theatre.until(&stage, "the chat", has("Message Keating"));
}

const GOAL_EXAMPLE: &str = "How do vaccines train the immune system?";

#[test]
fn it_fits_a_narrow_window_and_large_letters() {
    let mut theatre = newcomer(&[]);
    let stage = theatre.open(Place::at("lesson"), size(px(460.0), px(900.0)));
    theatre.studio.photograph(&stage, "first-run-narrow-1");
    theatre.studio.click(&stage, "Continue");
    theatre.studio.click(&stage, "Skip this for now");
    theatre.studio.photograph(&stage, "first-run-narrow-3");
    theatre.studio.close(stage);
    let stage = open(&mut theatre);
    let choices = theatre.studio.cx.update(|cx| Choices { text_scale: TextScale::Larger, ..cx.look().choices });
    theatre.studio.choose(&stage, choices);
    theatre.studio.photograph(&stage, "first-run-large-letters");
}
