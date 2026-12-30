//! A learner says who they are, who the tutor is, and what Keating forgets.

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_contracts::{
    learning::{LEARNER_STATE, state::Belief, words::Signal},
    message::Message,
    profile::Profile,
    pursuit::Status,
};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Shell, change_profile, profile,
    stage::{Script, Theatre},
    ui_settings,
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_settings::{SCREEN, groups::search};
use keating_store::learning::{Quiz, Reaction};
use keating_tutor::prompt;
use serde_json::json;

static SCREENS: [Screen; 1] = [SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn open(address: &str, width: f32, height: f32) -> (Theatre, Stage<Shell>) {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("settings", address.to_owned()), size(px(width), px(height)));
    (theatre, stage)
}

/// Goes to an item of the open menu with a key, and takes it.
fn choose(theatre: &mut Theatre, stage: &Stage<Shell>, key: &str) {
    theatre.studio.press(stage, key);
    theatre.studio.press(stage, "enter");
}

fn told(theatre: &mut Theatre, stage: &Stage<Shell>) -> Profile {
    theatre.studio.act(stage, |_, cx| profile(cx))
}

#[test]
fn a_learner_fills_in_a_profile_and_clears_it() {
    let (mut theatre, stage) = open("learning.profile", 1200.0, 1000.0);
    theatre.studio.click(&stage, "What should Keating call you?");
    theatre.studio.write(&stage, "Sam");
    // It is saved when the learner goes on, without a button.
    theatre.studio.click(&stage, "Pronouns: Not answered");
    choose(&mut theatre, &stage, "end");
    theatre.studio.write(&stage, "xe/xem");
    theatre.studio.press(&stage, "enter");
    let known = told(&mut theatre, &stage);
    assert_eq!((known.text("preferredName"), known.text("pronouns")), ("Sam", "xe/xem"));
    theatre.studio.click(&stage, "Age range: Not answered");
    theatre.studio.click(&stage, "25–34");
    theatre.studio.photograph_both(&stage, "settings-profile");

    // Of the languages that come beside, no one appears twice.
    theatre.studio.click(&stage, "Language, 0 answered");
    theatre.studio.click(&stage, "Fluent");
    theatre.studio.click(&stage, "Add a language");
    theatre.studio.click(&stage, "Other language 1: Choose a language");
    theatre.studio.press(&stage, "f");
    choose(&mut theatre, &stage, "f");
    theatre.studio.click(&stage, "Add another language");
    theatre.studio.click(&stage, "Other language 2: Choose a language");
    theatre.studio.press(&stage, "f");
    choose(&mut theatre, &stage, "f");
    assert!(theatre.studio.has(&stage, "French is already in your list. Each language can only appear once."));
    theatre.studio.photograph(&stage, "settings-profile-language");
    assert_eq!(told(&mut theatre, &stage).texts("otherLanguages"), ["French"]);

    // A goal becomes the current pursuit, and the one before is set aside.
    theatre.studio.click(&stage, "Goals, 0 answered");
    for goal in ["Understand recursion", "Read music"] {
        theatre.studio.click(&stage, "What would you like to understand?");
        theatre.studio.press(&stage, "secondary-a");
        theatre.studio.write(&stage, goal);
        theatre.studio.click(&stage, "Make this current");
    }
    let pursuits = told(&mut theatre, &stage).pursuits();
    let of = |title: &str| pursuits.iter().find(|pursuit| pursuit.title == title).unwrap().status;
    assert_eq!((of("Understand recursion"), of("Read music")), (Status::Dormant, Status::Current));
    theatre.studio.click(&stage, "Mark achieved: Read music");
    theatre.studio.click(&stage, "Make current: Understand recursion");

    // What can't be read is not saved, and says why.
    theatre.studio.click(&stage, "Any date you are working towards?");
    theatre.studio.write(&stage, "next summer");
    theatre.studio.click(&stage, "Hours per week you can give this");
    theatre.studio.write(&stage, "1,5");
    theatre.studio.wait(&stage, std::time::Duration::from_secs(1));
    assert!(theatre.studio.has(&stage, "Write the date as year, month and day, such as 2027-06-30."));
    let known = told(&mut theatre, &stage);
    assert_eq!((known.text("deadline"), known.amount("weeklyMinutes")), ("", Some(90.0)));
    theatre.studio.photograph_both(&stage, "settings-profile-goals");

    theatre.studio.click(&stage, "Teaching, 0 answered");
    theatre.studio.click(&stage, "Keep asking until it clicks");
    theatre.studio.click(&stage, "The general rule");
    assert_eq!(told(&mut theatre, &stage).get("examplesFirst"), &json!(false));
    theatre.studio.click(&stage, "Clear Sequencing");
    assert_eq!(told(&mut theatre, &stage).get("examplesFirst"), &json!(null));
    theatre.studio.click(&stage, "Show exactly what is sent");
    theatre.studio.photograph_both(&stage, "settings-profile-teaching");
    theatre.studio.click(&stage, "Show exactly what is sent");

    theatre.studio.click(&stage, "Clear profile");
    theatre.studio.photograph(&stage, "settings-profile-clear");
    theatre.studio.click(&stage, "Clear everything");
    theatre.until(&stage, "a clear profile", |window, _| has(window, "Profile cleared"));
    assert_eq!(told(&mut theatre, &stage).answered().count(), 0);
}

#[test]
fn a_part_of_the_profile_is_found_by_its_name() {
    let (mut theatre, stage) = open("", 1200.0, 900.0);
    assert_eq!(search("screen reader")[0].to.address(), "learning.profile");
    theatre.studio.press(&stage, "/");
    theatre.studio.write(&stage, "screen reader");
    theatre.studio.press(&stage, "enter");
    theatre.studio.photograph(&stage, "settings-profile-found");
    theatre.studio.click(&stage, "I use a screen reader");
    assert!(told(&mut theatre, &stage).is("screenReader"));
    assert!(theatre.studio.has(&stage, "Accessibility, 1 answered"));
}

#[test]
fn the_profile_holds_in_a_narrow_window_and_with_larger_text() {
    let (mut theatre, stage) = open("learning.profile-goals", 760.0, 1400.0);
    theatre.studio.photograph_both(&stage, "settings-profile-narrow");
    theatre.studio.click(&stage, "Teaching, 0 answered");
    theatre.studio.photograph(&stage, "settings-profile-narrow-teaching");
    let choices = Choices { scheme: Scheme::Dark, text_scale: TextScale::Larger, ..Choices::default() };
    theatre.studio.choose(&stage, choices);
    theatre.studio.photograph(&stage, "settings-profile-larger");
}

#[test]
fn a_learner_describes_their_tutor() {
    let (mut theatre, stage) = open("teaching", 1200.0, 1000.0);
    let saved = |theatre: &mut Theatre| {
        theatre.studio.act(&stage, |_, cx| cx.keating().store.settings().text(prompt::PERSONA_NAME))
    };
    theatre.studio.photograph_both(&stage, "settings-teaching");
    theatre.studio.click(&stage, "Persona");
    theatre.studio.press(&stage, "secondary-a");
    theatre.studio.write(&stage, "You are Ada, a patient teacher of mathematics.");
    theatre.studio.wait(&stage, std::time::Duration::from_secs(1));
    assert_eq!(saved(&mut theatre).as_deref(), Some("You are Ada, a patient teacher of mathematics."));
    theatre.studio.click(&stage, "Reset to Keating Bot");
    theatre.studio.click(&stage, "Reset persona");
    assert_eq!(saved(&mut theatre), None, "the one of a later version will count then");
}

#[test]
fn a_learner_forbids_the_web() {
    let (mut theatre, stage) = open("models.web-search", 1200.0, 700.0);
    theatre.studio.photograph(&stage, "settings-web-search");
    theatre.studio.click(&stage, "Automatic web search");
    assert!(!theatre.studio.act(&stage, |_, cx| ui_settings(cx).may_search));
}

fn quiz(id: &str, topic: &str) -> Quiz {
    Quiz { id: Some(id.into()), topic: Some(topic.into()), score: 3.0, questions: 4, ..Quiz::default() }
}

#[test]
fn a_learner_reads_what_keating_remembers_and_has_it_forgotten() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("settings", "learning.profile"), size(px(1200.0), px(1100.0)));
    let store = theatre.studio.act(&stage, |_, cx| cx.keating().store.clone());
    theatre.run(async {
        let learning = store.learning();
        for (id, topic) in [("a", "Recursion"), ("b", "Recursion"), ("c", "Tides")] {
            learning.save_quiz(quiz(id, topic), Some("lesson")).await.unwrap();
        }
        let reaction = Reaction {
            topic: "Recursion",
            is_named: true,
            comment: Some("I lost track of who calls whom"),
            message: Some("reply"),
            reply: None,
        };
        learning.save_feedback(Signal::Confused, reaction, Some("lesson")).await.unwrap();
        for (category, value, is_explicit, evidence) in [
            ("learning-preference", "Likes to see an example first", true, "can you always start with an example"),
            ("interest", "Sailing", false, "it is like tacking against the wind"),
        ] {
            let conversation = &[Message::typed(evidence, 1)];
            let belief = Belief { category, value, is_explicit, evidence, confidence: None, conversation };
            learning.remember(belief, Some("lesson")).await.unwrap();
        }
        // An older version kept this one without looking for it in what the learner wrote.
        let mut state = learning.all(LEARNER_STATE).await.unwrap().remove(0);
        let note = json!({
            "id": "old", "category": "motivation", "value": "Wants to pass an exam", "source": "explicit",
            "evidence": "The learner has an exam in June.", "confidence": 1, "updatedAt": 1,
        });
        state["profileBeliefs"].as_array_mut().unwrap().push(note);
        learning.put(LEARNER_STATE, state).await.unwrap();
        let steps = json!([
            { "id": "a", "title": "Say what a spring tide is", "kind": "concept", "status": "done" },
            { "id": "b", "title": "Plan a trip around low water", "kind": "project", "status": "not_started" },
        ]);
        let goal = json!({
            "id": "tides", "title": "Read a tide table", "status": "active", "steps": steps, "createdAt": 1,
        });
        learning.save_goal(goal, Some("lesson")).await.unwrap();
    });
    theatre.studio.act(&stage, |_, cx| {
        let pursuit = json!([{
            "id": "p", "evidenceQuoteSha256": "a".repeat(64),
            "evidenceProvenance": { "sessionId": "lesson", "messageId": "m", "start": 0, "end": 39 },
            "title": "Build a compiler", "motivation": "", "status": "current", "source": "observed",
            "evidence": "I want to write my own compiler one day", "createdAt": 1, "updatedAt": 1,
        }]);
        change_profile(|profile| profile.set("pursuits", pursuit), cx);
    });
    theatre.studio.click(&stage, "What Keating remembers");
    theatre.until(&stage, "the record", |window, _| has(window, "Where from: Recursion"));
    theatre.studio.click(&stage, "Where from: Recursion");
    theatre.studio.photograph_both(&stage, "settings-memory");

    theatre.studio.click(&stage, "Remove the goal: Read a tide table");
    theatre.until(&stage, "no goal", |window, _| !has(window, "Goals from your lessons"));
    assert!(theatre.run(store.learning().goals()).unwrap().is_empty());
    theatre.studio.click(&stage, "Forget: Wants to pass an exam");
    theatre.until(&stage, "no old note", |window, _| !has(window, "Forget: Wants to pass an exam"));
    theatre.studio.click(&stage, "Forget: Sailing");
    theatre.until(&stage, "one note less", |window, _| !has(window, "Forget: Sailing"));
    theatre.studio.click(&stage, "Forget: Build a compiler");
    assert!(told(&mut theatre, &stage).pursuits().is_empty());
    theatre.studio.click(&stage, "Forget: Recursion");
    theatre.studio.photograph(&stage, "settings-memory-forget");
    theatre.studio.click(&stage, "Forget this topic");
    theatre.until(&stage, "one topic less", |window, _| !has(window, "Forget: Recursion"));
    let count = |theatre: &Theatre| theatre.run(store.learning().all("quiz-results")).unwrap().len();
    assert_eq!(count(&theatre), 1);

    theatre.studio.click(&stage, "Forget everything");
    theatre.studio.click(&stage, "Forget all of it");
    theatre.until(&stage, "nothing left", |window, _| {
        !has(window, "Forget: Tides") && !has(window, "Forget: Likes to see an example first")
    });
    assert_eq!(count(&theatre), 0);
    theatre.studio.photograph_both(&stage, "settings-memory-empty");
}
