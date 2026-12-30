//! A learner decides who answers. Nobody outside this computer is asked: keys are tried by the test itself, servers
//! and the account are fakes on this computer.

use std::sync::{Arc, Mutex};

use gpui::{px, size};
use keating_contracts::{
    message::Message,
    model::{Model, ThinkingLevel},
};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell, keys, models,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_settings::SCREEN;
use keating_tutor::{
    answers::{Answers, Boxed, Live, Step},
    fake::{FakeModel, FakeNotOrganic, Reply},
    models::KeyCheck,
    network::Key,
};

static SCREENS: [Screen; 1] = [SCREEN];

/// A tutor that knows which key is good.
#[derive(Default)]
struct World {
    /// The providers whose keys were tried.
    tried: Arc<Mutex<Vec<String>>>,
}

impl Answers for World {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        Box::pin(async move { Script(vec!["Yes.".to_owned()]).answer(step, live).await })
    }

    fn check_key<'a>(&'a self, model: &'a Model, key: &'a Key) -> Boxed<'a, KeyCheck> {
        // A key never shows itself.
        assert_eq!(format!("{key:?}"), "Key(…)");
        self.tried.lock().unwrap().push(model.provider().to_owned());
        let is_accepted = Some(model.provider() != "openai");
        let sentence = if is_accepted == Some(true) {
            "The provider accepts this key."
        } else {
            "The provider rejected this key."
        };
        Box::pin(async move { KeyCheck { is_accepted, sentence } })
    }
}

fn open(world: World, address: &str, width: f32) -> (Theatre, Stage<Shell>) {
    open_as(world, address, width, 900.0)
}

fn open_as(world: World, address: &str, width: f32, height: f32) -> (Theatre, Stage<Shell>) {
    let theatre = Theatre::new(world, &SCREENS);
    show(theatre, address, width, height)
}

fn show(mut theatre: Theatre, address: &str, width: f32, height: f32) -> (Theatre, Stage<Shell>) {
    let stage = theatre.open(Place::new("settings", address.to_owned()), size(px(width), px(height)));
    theatre.until(&stage, "who is connected", |_, cx| cx.keating().connected.is_some());
    (theatre, stage)
}

fn prefers(theatre: &mut Theatre, stage: &Stage<Shell>) -> serde_json::Value {
    theatre.studio.act(stage, |_, cx| cx.keating().store.settings().get("keating_model_prefs").unwrap_or_default())
}

#[test]
fn a_key_is_saved_tried_and_forgotten() {
    let world = World::default();
    let tried = world.tried.clone();
    let (mut theatre, stage) = open(world, "models.providers", 1200.0);
    theatre.studio.photograph_both(&stage, "settings-providers");
    theatre.studio.click(&stage, "Manage Anthropic, Needs a key");
    theatre.studio.write(&stage, "sk-secret-of-anthropic");
    assert!(!theatre.studio.names(&stage).join("\n").contains("sk-secret"), "a key can't be read while it is written");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the check", |window, _| has(window, "Manage Anthropic, Key works"));
    assert_eq!(*tried.lock().unwrap(), ["anthropic"]);
    assert!(theatre.studio.has(&stage, "The provider accepts this key."));
    theatre.studio.photograph_both(&stage, "settings-key");
    let stored = theatre.studio.act(&stage, |window, _| {
        window.elements().into_iter().filter_map(|element| Some(format!("{:?}", element.label()?))).collect::<String>()
    });
    assert!(!stored.contains("sk-secret"), "a saved key is never shown again");

    // Its models can be chosen, until the learner hides them.
    let count = |cx: &gpui::App| models::offered(cx).len();
    assert_eq!(theatre.studio.act(&stage, |_, cx| count(cx)), 1);
    theatre.studio.click(&stage, "Show in model picker");
    assert_eq!(theatre.studio.act(&stage, |_, cx| count(cx)), 0);
    assert_eq!(prefers(&mut theatre, &stage)["hiddenProviders"], serde_json::json!(["anthropic"]));
    theatre.studio.click(&stage, "Show in model picker");

    // Another one is refused.
    theatre.studio.click(&stage, "Manage OpenAI, Needs a key");
    theatre.studio.write(&stage, "wrong");
    theatre.studio.click(&stage, "Save key");
    theatre.until(&stage, "the refusal", |window, _| has(window, "Manage OpenAI, Key rejected"));
    theatre.studio.click(&stage, "Remove the OpenAI key");
    theatre.studio.photograph(&stage, "settings-key-remove");
    theatre.studio.click(&stage, "Remove key");
    theatre.until(&stage, "no key", |window, _| has(window, "Manage OpenAI, Needs a key"));

    theatre.studio.click(&stage, "Search providers and models");
    theatre.studio.write(&stage, "claude opus");
    theatre.studio.photograph(&stage, "settings-providers-found");
}

use gpui::test::TestQueryExt as _;

fn has(window: &gpui::Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

#[test]
fn one_model_teaches_every_new_lesson() {
    let (mut theatre, stage) = open(World::default(), "models", 1200.0);
    assert!(theatre.studio.has(&stage, "Connect a provider"));
    theatre.studio.act(&stage, |_, cx| {
        keys::connect("anthropic", "key-1".to_owned(), cx).detach();
        keys::connect("google", "key-2".to_owned(), cx).detach();
    });
    theatre.until(&stage, "two providers", |_, cx| models::offered(cx).len() == 2);
    theatre.studio.click(&stage, "Change teaching model");
    theatre.studio.write(&stage, "gemini flash");
    theatre.studio.photograph_both(&stage, "settings-picker");
    theatre.studio.press(&stage, "down");
    theatre.studio.press(&stage, "enter");
    let standard = prefers(&mut theatre, &stage)["defaultChatModelKey"].as_str().unwrap().to_owned();
    assert!(standard.starts_with("google::google-generative-ai::gemini"), "{standard}");
    let chosen = theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap();
    assert_eq!((chosen.0.provider(), chosen.1), ("google", ThinkingLevel::Medium));

    // What was thought in a lesson before does not count any more once a level is chosen for all new ones.
    theatre.studio.act(&stage, move |_, cx| models::remember(&chosen.0, ThinkingLevel::Low, cx));
    theatre.studio.click(&stage, "Reasoning level: Medium");
    theatre.studio.click(&stage, "High");
    let thinking = theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap().1;
    assert_eq!(thinking, ThinkingLevel::High);
    theatre.studio.photograph_both(&stage, "settings-jobs");

    // Without its key another model teaches, and the page says so.
    theatre.studio.act(&stage, |_, cx| keys::disconnect("google", cx).detach());
    theatre.until(&stage, "one provider", |_, cx| models::offered(cx).len() == 1);
    assert_eq!(theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap().0.provider(), "anthropic");
    theatre.studio.photograph(&stage, "settings-jobs-missing");
    theatre.studio.click(&stage, "Use most recently used instead");
    assert!(prefers(&mut theatre, &stage).get("defaultChatModelKey").is_none());
}

#[test]
fn a_server_of_ones_own_is_asked_for_its_models() {
    let (mut theatre, stage) = open_as(World::default(), "custom-providers", 1200.0, 1700.0);
    let list = r#"{"data":[{"id":"llama-tiny","context_length":8192},{"id":"qwen-large"}]}"#;
    let server =
        theatre.run(async { FakeModel::start([Reply::raw(200, list), Reply::raw(500, "off")]).await }).unwrap();
    let address = server.address();
    let address = address.trim_end_matches("/v1").to_owned();

    theatre.studio.click(&stage, "Add provider");
    theatre.studio.click(&stage, "llama.cpp");
    theatre.studio.click(&stage, "Save provider");
    assert!(theatre.studio.has(&stage, "Give the provider a name."));
    theatre.studio.click(&stage, "Provider name");
    theatre.studio.write(&stage, "Study server");
    theatre.studio.click(&stage, "Base URL");
    theatre.studio.press(&stage, "ctrl-a");
    theatre.studio.write(&stage, &address);
    theatre.studio.click(&stage, "API key (optional)");
    theatre.studio.write(&stage, "server-secret");
    theatre.studio.photograph_both(&stage, "settings-server-form");
    theatre.studio.click(&stage, "Save provider");
    theatre.until(&stage, "the models", |window, _| has(window, "Manage Study server, 2 models · Key saved"));
    let asked = server.requests().pop().unwrap();
    assert_eq!((asked.path.as_str(), asked.headers["authorization"].as_str()), ("/v1/models", "Bearer server-secret"));
    let offered = theatre.studio.act(&stage, |_, cx| models::offered(cx));
    assert_eq!((offered[0].0.as_str(), offered[0].1.len()), ("Study server", 2));
    // The key is only where it is encrypted.
    let saved = theatre.memory.all("custom-providers");
    assert_eq!(saved.len(), 1);
    assert!(!saved[0].to_string().contains("server-secret") && saved[0]["type"] == "llama.cpp", "{saved:?}");

    // Later it does not answer. Its models stay.
    theatre.studio.click(&stage, "Manage Study server, 2 models · Key saved");
    theatre.studio.click(&stage, "2 models of Study server");
    theatre.studio.click(&stage, "Check connection");
    let sentence = "This server does not answer like a model server.";
    theatre.until(&stage, "the trouble", |window, _| {
        window.elements().iter().any(|element| element.label().is_some_and(|label| label.contains(sentence)))
    });
    theatre.studio.photograph_both(&stage, "settings-servers");

    // A model that it does not name can be added by hand.
    theatre.studio.click(&stage, "Add model");
    theatre.studio.write(&stage, "Hidden model");
    theatre.studio.click(&stage, "Model ID");
    theatre.studio.write(&stage, "hidden-1");
    theatre.studio.photograph(&stage, "settings-own-model");
    theatre.studio.click(&stage, "Save model");
    let offered = theatre.studio.act(&stage, |_, cx| models::offered(cx));
    let hidden = offered[0].1.last().unwrap();
    assert_eq!((hidden.id(), hidden.base_url()), ("hidden-1", format!("{address}/v1").as_str()));
    assert_eq!(prefers(&mut theatre, &stage)["customModels"][0]["key"], "Study server::openai-completions::hidden-1");
    theatre.studio.click(&stage, "Delete Hidden model");
    theatre.studio.click(&stage, "Remove model");
    assert_eq!(theatre.studio.act(&stage, |_, cx| models::offered(cx))[0].1.len(), 2);

    theatre.studio.click(&stage, "Delete provider");
    theatre.studio.click(&stage, "Remove provider");
    theatre.until(&stage, "no server", |_, cx| models::offered(cx).is_empty());
    assert!(theatre.memory.all("custom-providers").is_empty());
}

#[test]
fn an_account_answers_without_a_key() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let server = runtime.block_on(FakeNotOrganic::start([])).unwrap();
    let services = |store: &_| Services::at(server.place(), store).unwrap();
    let (mut theatre, stage) = show(Theatre::with(services, &SCREENS), "models.account", 1200.0, 900.0);
    theatre.studio.photograph_both(&stage, "settings-account");
    theatre.studio.click(&stage, "Sign in with your browser");
    theatre.until(&stage, "the page", |window, _| has(window, "Copy the address"));
    theatre.studio.photograph(&stage, "settings-account-waiting");
    theatre.studio.click(&stage, "Copy the address");
    let page = theatre.studio.act(&stage, |_, cx| cx.read_from_clipboard().and_then(|item| item.text())).unwrap();
    assert_eq!(theatre.visited.borrow().last(), Some(&page), "the learner's own browser opens it");
    runtime.block_on(server.visit(&page)).unwrap();
    theatre.until(&stage, "the name", |window, _| has(window, "Robin"));
    theatre.studio.photograph_both(&stage, "settings-account-in");
    let offered = theatre.studio.act(&stage, |_, cx| models::offered(cx));
    assert_eq!((offered[0].0.as_str(), offered[0].1.len()), ("Not Organic", 2));
    assert_eq!(theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap().0.provider(), "notorganic");
    theatre.studio.click(&stage, "Sign out of Not Organic");
    theatre.studio.photograph(&stage, "settings-account-out");
    theatre.studio.press(&stage, "escape");
    assert_eq!(server.sessions(), 1);
}

#[test]
fn the_models_hold_in_a_narrow_window_and_with_larger_text() {
    let (mut theatre, stage) = open(World::default(), "models.providers", 760.0);
    theatre.studio.click(&stage, "Manage Anthropic, Needs a key");
    theatre.studio.photograph_both(&stage, "settings-providers-narrow");
    let needs = keating_kit::Choices {
        text_scale: keating_kit::TextScale::Larger,
        high_contrast: true,
        dyslexia_font: true,
        reduce_motion: true,
        ..Default::default()
    };
    theatre.studio.choose(&stage, needs);
    theatre.studio.photograph(&stage, "settings-providers-larger");
}
