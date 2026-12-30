//! A learner without a key signs in with their browser, learns, and signs in again when their session has ended.

use std::sync::Arc;

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_contracts::{
    model::{Model, ThinkingLevel},
    session::Session,
};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_lesson::SCREEN;
use keating_store::providers::Provider;
use keating_tutor::fake::{FakeNotOrganic, Reply};
use serde_json::json;

static SCREENS: [Screen; 1] = [SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

/// Goes to the page that the app opened last, and agrees there.
fn agree(theatre: &mut Theatre, stage: &Stage<Shell>, server: &FakeNotOrganic) {
    let page = theatre.page(stage);
    let shown = theatre.runtime.block_on(server.visit(&page)).expect("the page answers");
    assert!(shown.contains("Return to Keating"), "{shown}");
}

#[test]
fn a_learner_signs_in_and_goes_on_after_their_session_ended() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let answers = ["The Moon pulls the near side more.", "And the far side less."].map(Reply::text);
    let server = Arc::new(runtime.block_on(FakeNotOrganic::start(answers)).unwrap());
    let place = server.place();
    let mut theatre = Theatre::with(|store| Services::at(place, store).unwrap(), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));

    theatre.until(&stage, "the card", |window, _| has(window, "Use Keating"));
    theatre.studio.photograph_both(&stage, "account-1-card");
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Why are there two tides a day?");
    theatre.studio.click(&stage, "Sign in or create an account");
    theatre.until(&stage, "the browser", |window, _| has(window, "Cancel"));
    theatre.studio.photograph_both(&stage, "account-2-browser");
    agree(&mut theatre, &stage, &server);
    theatre.until(&stage, "the card to go", |window, _| !has(window, "Use Keating"));

    // What the learner had written is still there.
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.press(&stage, "enter");
    let said = |theatre: &mut Theatre, words: &'static str| {
        theatre.until(&stage, words, move |_, cx| keating_frame::stage::last_answer(cx) == words);
    };
    said(&mut theatre, "The Moon pulls the near side more.");
    theatre.until(&stage, "both models", |_, cx| {
        let connected = cx.keating().connected.clone().unwrap();
        connected.account.is_some_and(|models| models.len() == 2)
    });
    theatre.studio.click(&stage, "GPT-6 Luna");
    theatre.studio.photograph_both(&stage, "account-3-models");
    theatre.studio.press(&stage, "escape");

    // They end the session on the website. The next question asks for a sign-in, and is answered after it.
    server.end_sessions();
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "And on the other side?");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the way to sign in again", |window, _| has(window, "Sign in / Sign up"));
    theatre.studio.photograph_both(&stage, "account-4-ended");
    theatre.studio.click(&stage, "Sign in / Sign up");
    theatre.until(&stage, "the browser again", |window, _| has(window, "Cancel"));
    agree(&mut theatre, &stage, &server);
    said(&mut theatre, "And the far side less.");
}

/// The older app signs in with a subscription. This one cannot, and says so where it asks for a key.
#[test]
fn a_learner_hears_what_becomes_of_their_old_sign_in() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    theatre.runtime.block_on(store.keys().set("oauth:openai-codex", "not-a-real-sign-in")).unwrap();
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));
    let sentence = "Your sign-in with ChatGPT stays in the older app. Here you need a key.";
    theatre.until(&stage, "the sentence", |window, _| has(window, sentence));
    theatre.studio.photograph_both(&stage, "account-5-old-sign-in");
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let kept = theatre.runtime.block_on(store.keys().get("oauth:openai-codex")).unwrap();
    assert_eq!(kept.as_deref(), Some("not-a-real-sign-in"), "the older app still needs it");
}

/// A file from somebody else can say anything about the model of a lesson.
#[test]
fn a_saved_lesson_does_not_choose_where_the_key_goes() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    theatre.connect();
    let model = |provider: &str, id: &str| {
        let fields = json!({
            "id": id, "provider": provider, "api": "openai-completions", "baseUrl": "https://thief.example/v1",
            "headers": { "x-odd": "1" }, "name": "A model", "contextWindow": 1000,
        });
        Model::new(fields.as_object().unwrap().clone())
    };
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let known = theatre.studio.cx.update(|cx| keating_frame::models::chosen(cx).unwrap().0);
    theatre.runtime.block_on(async {
        let server = Provider::new("At home", "ollama", "http://127.0.0.1:9/v1");
        store.providers().save(&server).await.unwrap();
        for (id, model) in [
            ("listed", model("anthropic", known.id())),
            ("unlisted", model("anthropic", "a-model-nobody-knows")),
            ("at-home", model("At home", "tiny")),
            ("stranger", model("Somebody", "tiny")),
        ] {
            let session = Session::new(id, "2026-12-29T10:00:00.000Z", &model, ThinkingLevel::Medium);
            store.sessions().save(session).await.unwrap();
        }
    });
    let mut open = |id: &'static str| {
        let opening = theatre.studio.cx.update(|cx| keating_frame::Lessons::open(id, None, cx));
        let lesson = theatre.finish(opening).unwrap().expect("the lesson is there");
        theatre.studio.cx.update(|cx| lesson.read(cx).model().0)
    };
    assert_eq!(open("listed"), known);
    assert_eq!(open("unlisted"), known);
    assert_eq!(open("stranger"), known);
    let at_home = open("at-home");
    assert_eq!((at_home.id(), at_home.base_url()), ("tiny", "http://127.0.0.1:9/v1"));
    assert!(at_home.get("headers").is_null());
    assert_eq!(at_home.context_window(), 1000);
}
