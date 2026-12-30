//! Somebody opens the app for the first time.

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_contracts::onboarding::ONBOARDING;
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell, profile,
    stage::{Line, Play, Script, Theatre},
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_settings::{SCREEN, WELCOME, first_start};
use keating_tutor::fake::FakeNotOrganic;
use serde_json::Value;

static SCREENS: [Screen; 3] = [keating_screen_lesson::SCREEN, SCREEN, WELCOME];
const QUESTION: &str = "Why are there two tides a day?";

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn welcome(theatre: &mut Theatre, width: f32, height: f32) -> Stage<Shell> {
    theatre.open(Place::at(WELCOME.path), size(px(width), px(height)))
}

fn record(theatre: &mut Theatre, stage: &Stage<Shell>) -> Value {
    theatre.studio.act(stage, |_, cx| cx.keating().store.settings().get(ONBOARDING).unwrap_or_default())
}

#[test]
fn from_nothing_to_a_first_answer() {
    let tutor = Play(vec![Line::Say("Which side of the Earth do you think the water piles up on?")]);
    let mut theatre = Theatre::new(tutor, &SCREENS);
    let stage = welcome(&mut theatre, 1200.0, 800.0);
    assert!(theatre.studio.act(&stage, |_, cx| first_start::is_due(cx)));

    // The keyboard is in the field from the beginning.
    theatre.studio.write(&stage, QUESTION);
    theatre.studio.photograph_both(&stage, "welcome-1-question");
    theatre.studio.click(&stage, "Continue");
    theatre.studio.photograph_both(&stage, "welcome-2-model");
    theatre.studio.click(&stage, "API key");
    theatre.studio.write(&stage, "sk-not-a-real-key");
    theatre.studio.click(&stage, "Connect");

    // Once somebody can answer it goes on by itself.
    theatre.until(&stage, "the next step", |window, _| has(window, "How should Keating teach you?"));
    theatre.studio.click(&stage, "What should Keating call you?");
    theatre.studio.write(&stage, "Sam");
    theatre.studio.click(&stage, "Keep asking");
    theatre.studio.click(&stage, "Plain language");
    theatre.studio.photograph_both(&stage, "welcome-3-you");
    assert_eq!(record(&mut theatre, &stage)["stepId"], "you");
    theatre.studio.click(&stage, "Continue");
    assert!(theatre.studio.has(&stage, "You are set, Sam."));
    theatre.studio.photograph_both(&stage, "welcome-4-ready");

    theatre.studio.click(&stage, "Start chatting");
    theatre.until(&stage, "the answer", |window, _| has(window, "Copy the answer"));
    theatre.studio.photograph(&stage, "welcome-5-answer");
    let told = theatre.studio.act(&stage, |_, cx| profile(cx));
    assert_eq!(told.text("goalText"), QUESTION);
    assert_eq!(told.pursuits()[0].title, QUESTION);
    assert!(told.text("socraticIntensity") == "deep" && told.is("plainLanguage"));
    assert_eq!(record(&mut theatre, &stage)["outcome"], "completed");
    assert!(!theatre.studio.act(&stage, |_, cx| first_start::is_due(cx)));
    // The way back does not lead to it, and no menu has it.
    theatre.studio.press(&stage, "alt-left");
    assert!(!theatre.studio.has(&stage, "Go straight to chat"));
}

#[test]
fn signing_in_leads_on() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let server = runtime.block_on(FakeNotOrganic::start([])).unwrap();
    let services = |store: &_| Services::at(server.place(), store).unwrap();
    let mut theatre = Theatre::with(services, &SCREENS);
    let stage = welcome(&mut theatre, 1200.0, 800.0);
    theatre.studio.click(&stage, "Continue");
    theatre.studio.photograph_both(&stage, "welcome-2-account");
    theatre.studio.click(&stage, "Sign in or create an account");
    theatre.until(&stage, "the page", |window, _| has(window, "Cancel"));
    theatre.studio.photograph(&stage, "welcome-2-waiting");
    let visited = theatre.visited.clone();
    theatre.until(&stage, "the browser", move |_, _| !visited.borrow().is_empty());
    let page = theatre.visited.borrow().last().unwrap().clone();
    runtime.block_on(server.visit(&page)).unwrap();
    theatre.until(&stage, "the next step", |window, _| has(window, "How should Keating teach you?"));
    theatre.studio.click(&stage, "Back");
    assert!(theatre.studio.has(&stage, "Continue"));
    theatre.studio.photograph(&stage, "welcome-2-signed-in");
}

#[test]
fn a_learner_goes_past_it() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = welcome(&mut theatre, 1200.0, 800.0);
    theatre.studio.click(&stage, "How does a bill become law?");
    theatre.studio.click(&stage, "Continue");
    theatre.studio.click(&stage, "Skip this for now");
    // A menu closes with the same key, and that is all it does.
    theatre.studio.click(&stage, "Text size: Not answered");
    theatre.studio.press(&stage, "escape");
    assert!(theatre.studio.has(&stage, "How should Keating teach you?"));

    // The app closes in the middle, and goes on there.
    theatre.run(async { tokio::time::sleep(std::time::Duration::from_millis(200)).await });
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = welcome(&mut theatre, 1200.0, 800.0);
    assert!(theatre.studio.has(&stage, "How should Keating teach you?"));
    theatre.studio.press(&stage, "escape");
    assert_eq!(record(&mut theatre, &stage)["outcome"], "skipped");
    // What they wanted to ask waits for them, and so does the question who answers.
    theatre.until(&stage, "the card for a key", |window, _| has(window, "API key"));
    theatre.studio.photograph(&stage, "welcome-skipped");
    let waits = theatre.studio.act(&stage, |_, cx| cx.keating().lessons.read(cx).draft("").words);
    assert_eq!(waits, "How does a bill become law?");
}

#[test]
fn the_welcome_fits_a_narrow_window_and_large_letters() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = welcome(&mut theatre, 760.0, 760.0);
    theatre.studio.click(&stage, "How does a bill become law?");
    theatre.studio.photograph(&stage, "welcome-1-narrow");
    let choices = Choices { scheme: Scheme::Dark, text_scale: TextScale::Larger, ..Choices::default() };
    for name in ["welcome-1-larger", "welcome-2-larger", "welcome-3-larger", "welcome-4-larger"] {
        // What the learner chooses in between draws the look anew.
        theatre.studio.choose(&stage, choices);
        theatre.studio.photograph(&stage, name);
        let on = ["Continue", "Skip this for now"].into_iter().find(|on| theatre.studio.has(&stage, on));
        if let Some(on) = on {
            theatre.studio.click(&stage, on);
        }
    }
    assert!(theatre.studio.has(&stage, "Start chatting"));
}
