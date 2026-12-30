//! What a learner has, how it is saved, and what happens when that goes wrong.

use std::{path::Path, sync::Arc, time::Duration};

use keating_contracts::{message::Message, model::Model, session::Session};
use keating_core::{
    credentials::Persistence,
    environment::{self, Environment},
    failure::told,
    folders::{DataFolder, Resources},
    safe_storage::Key,
};
use keating_store::{Found, KeyringChoice, Store, fake::Memory, keeper::Plan, now, providers::Provider};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

fn model() -> Model {
    serde_json::from_value(json!({ "id": "m", "name": "M", "provider": "p", "api": "openai-completions" })).unwrap()
}

/// A conversation with these questions, and an answer to each.
fn session(id: &str, questions: &[&str]) -> Session {
    let mut session = Session::new(id, "2026-08-25T10:00:00.000Z", &model(), Default::default());
    say(&mut session, questions);
    session
}

fn say(session: &mut Session, questions: &[&str]) {
    let turns = questions.iter().enumerate().flat_map(|(index, question)| {
        let at = index as i64 * 2;
        [
            json!({ "role": "user", "content": [{ "type": "text", "text": question }], "timestamp": at }),
            json!({ "role": "assistant", "content": [{ "type": "text", "text": format!("About {question}") }], "timestamp": at + 1 }),
        ]
    });
    let messages: Vec<Message> = turns.map(|turn| serde_json::from_value(turn).unwrap()).collect();
    session.update(messages, &model(), Default::default(), &now());
}

fn titles(store: &Store) -> Vec<String> {
    store.sessions().list().borrow().iter().map(|entry| entry.title().to_owned()).collect()
}

/// What every kind of store must do. Afterwards it is closed.
async fn use_a_store(store: Store) {
    assert_eq!(store.ready().await, Ok(Found::Whole));
    let sessions = store.sessions();
    sessions.save(session("tides", &["Why are there tides?"])).await.unwrap();
    sleep(Duration::from_millis(2)).await;
    sessions.save(session("sky", &["Why is the sky blue?", "And red in the evening?"])).await.unwrap();
    assert_eq!(titles(&store), ["Why is the sky blue?", "Why are there tides?"]);
    assert_eq!(sessions.get("sky").await.unwrap().unwrap().messages().len(), 4);
    assert_eq!(sessions.get("moon").await, Ok(None));

    let ids = async |query: &str| -> Vec<String> {
        sessions.search(query).await.unwrap().iter().map(|entry| entry.id().to_owned()).collect()
    };
    assert_eq!(ids("evening BLUE").await, ["sky"]);
    assert_eq!(ids("").await, ["sky", "tides"]);
    assert_eq!(ids("comets").await, Vec::<String>::new());
    let mut tides = sessions.get("tides").await.unwrap().unwrap();
    say(&mut tides, &["Why are there tides?", "Do comets matter?"]);
    sessions.save(tides).await.unwrap();
    assert_eq!(ids("comets").await, ["tides"], "a search knows what was saved since the last one");

    let fork = sessions.fork("sky", Some(1)).await.unwrap();
    assert_eq!((fork.title(), fork.messages().len()), ("Why is the sky blue? (fork 1)", 2));
    assert_eq!(sessions.fork("sky", None).await.unwrap().title(), "Why is the sky blue? (fork 2)");
    assert!(sessions.fork("sky", Some(77)).await.is_err());
    sessions.remove(fork.id()).await.unwrap();
    assert_eq!(sessions.get(fork.id()).await, Ok(None));

    store.settings().set_text("theme", "midnight").await.unwrap();
    store.settings().set("keating_ui_settings", &json!({ "fontFamily": "roboto", "later": 0.1 })).await.unwrap();
    let mut provider = Provider::new("My server", "openai-completions", "http://127.0.0.1:8080/v1");
    provider.models = Some(vec![model()]);
    store.providers().save(&provider).await.unwrap();
    assert_eq!(store.providers().all().await, Ok(vec![provider]));
    store.keys().set("openai", "a very secret key").await.unwrap();
    assert_eq!(store.keys().status().await, Ok(Persistence::Encrypted));
    store.close().await.unwrap();
    assert_eq!(sessions.save(session("late", &["Too late?"])).await, Err(told("Keating is closing.")));
}

/// What the next run finds.
async fn find_it_again(store: Store) {
    let before = titles(&store);
    assert_eq!(before, ["Why is the sky blue? (fork 2)", "Why are there tides?", "Why is the sky blue?"]);
    assert_eq!(store.settings().text("theme").as_deref(), Some("midnight"), "there before the store is open");
    assert_eq!(store.ready().await, Ok(Found::Whole));
    assert_eq!(titles(&store), before);
    let settings: Value = store.settings().get("keating_ui_settings").unwrap();
    assert_eq!(settings, json!({ "fontFamily": "roboto", "later": 0.1 }));
    assert_eq!(store.keys().get("openai").await, Ok(Some("a very secret key".into())));
    assert_eq!(store.providers().all().await.unwrap()[0].name, "My server");
    assert_eq!(store.sessions().search("comets").await.unwrap().len(), 1);
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_store_in_memory() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    use_a_store(memory.store(folder.path())).await;
    find_it_again(memory.store(folder.path())).await;
    // Without what the last run left, it only takes a moment longer.
    std::fs::write(folder.path().join("desktop-start.json"), "{\"version\":1,\"sessions\":[{}").unwrap();
    let store = memory.store(folder.path());
    assert_eq!((titles(&store).len(), store.settings().text("theme")), (0, None));
    store.ready().await.unwrap();
    until(|| titles(&store).len() == 3 && store.settings().text("theme").is_some()).await;
}

/// With the host that comes with the app, when it has been built.
#[tokio::test]
async fn the_real_store() {
    let folder = tempfile::tempdir().unwrap();
    let resources = Resources::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist"));
    if !resources.host().exists() {
        eprintln!("skipped: desktop/dist/host was not built");
        return;
    }
    let open = || {
        let mut plan = Plan::new(&resources, DataFolder::open(folder.path()).unwrap(), Environment::new());
        plan.host.environment = environment::host(&environment::own());
        plan.is_shared = false;
        Store::open(plan, KeyringChoice::Fixed(Some(Key::linux(b"password"))))
    };
    use_a_store(open()).await;
    let files =
        std::fs::read_dir(folder.path()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap());
    let mut files: Vec<_> = files.collect();
    files.sort();
    assert_eq!(files, ["credentials.v1.json", "desktop-start.json", "keating-user-secret.bin", "p2p"]);
    find_it_again(open()).await;
}

async fn until(is_so: impl Fn() -> bool) {
    let wait = async {
        while !is_so() {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(Duration::from_secs(10), wait).await.expect("it became so");
}

#[tokio::test]
async fn saves_keep_their_order() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let mut open = session("s", &["one"]);
    let mut waiting = Vec::new();
    let questions = ["one", "two", "three", "four", "five", "six"];
    for count in 1..=questions.len() {
        say(&mut open, &questions[..count]);
        waiting.push(store.sessions().save(open.clone()));
    }
    // Whoever holds the conversation open does not know of its new name.
    waiting.push(store.sessions().rename("s", "My numbers", false));
    waiting.push(store.sessions().save(open.clone()));
    // Asked for last first: the order in which someone waits says nothing.
    for saving in waiting.into_iter().rev() {
        saving.await.unwrap();
    }
    let saved = memory.get("sessions", "s").unwrap();
    assert_eq!((saved["messages"].as_array().unwrap().len(), &saved["title"]), (12, &json!("My numbers")));
    let summary = memory.get("sessions-metadata", "s").unwrap();
    assert_eq!((&summary["messageCount"], &summary["title"]), (&json!(12), &json!("My numbers")));

    // A save that comes after the end of a conversation does not bring it back.
    let removed = store.sessions().remove("s");
    store.sessions().save(open).await.unwrap();
    removed.await.unwrap();
    assert_eq!((memory.get("sessions", "s"), titles(&store).len()), (None, 0));
    assert_eq!(store.sessions().rename("s", "x", false).await, Err(told("This conversation does not exist any more.")));
}

#[tokio::test]
async fn what_cannot_be_saved_is_kept_and_told() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let full = told("The disk is full, so Keating cannot save. Make some space on it, then try again.");
    memory.refuse(Some(full.clone()));
    assert_eq!(store.sessions().save(session("s", &["one"])).await, Err(full.clone()));
    assert_eq!(store.trouble().borrow().as_deref(), Some(full.to_string().as_str()));
    // It can be read, though it is not on the disk, and leaving does not pretend that all is well.
    assert_eq!(store.sessions().get("s").await.unwrap().unwrap().messages().len(), 2);
    let newer = store.sessions().save(session("s", &["one", "two"]));
    assert_eq!(store.close().await, Err(full.clone()));
    assert_eq!(newer.await, Err(full));
    assert_eq!(memory.get("sessions", "s"), None);
    memory.refuse(None);
    store.close().await.unwrap();
    assert_eq!(*store.trouble().borrow(), None);
    assert_eq!(memory.get("sessions", "s").unwrap()["messages"].as_array().unwrap().len(), 4);
    assert_eq!(memory.changes().len(), 2, "the older version was not written any more");
}

#[tokio::test]
async fn an_app_from_another_time_loses_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let saved = json!({ "id": "s", "title": "T", "messages": [], "nativeSession": { "a": 1 }, "later": [1.5], "createdAt": "c", "lastModified": "2026-01-01T00:00:00.000Z" });
    memory.set("sessions", "s", saved.clone());
    memory.set(
        "sessions-metadata",
        "s",
        json!({ "id": "s", "title": "T", "lastModified": "2026-01-01T00:00:00.000Z", "pinned": true }),
    );
    // The Electron app kept one more thing: a provider with its key beside it, and one that nobody can read.
    memory.set(
        "custom-providers",
        "a",
        json!({ "id": "a", "name": "A", "type": "vllm", "baseUrl": "b", "apiKey": "k", "note": 1 }),
    );
    memory.set("custom-providers", "b", json!({ "id": "b", "name": 5 }));
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    until(|| titles(&store).len() == 1).await;
    let mut session = store.sessions().get("s").await.unwrap().unwrap();
    say(&mut session, &["one"]);
    store.sessions().save(session).await.unwrap();
    let after = memory.get("sessions", "s").unwrap();
    assert_eq!((&after["nativeSession"], &after["later"]), (&saved["nativeSession"], &saved["later"]));
    assert_eq!(memory.get("sessions-metadata", "s").unwrap()["pinned"], true);
    let providers = store.providers().all().await.unwrap();
    assert_eq!((providers.len(), providers[0].key_beside_it()), (1, Some("k")));
    store.providers().save(&providers[0]).await.unwrap();
    assert_eq!(memory.get("custom-providers", "a").unwrap()["note"], 1);
    store.close().await.unwrap();

    // The Electron app went on with it in the meantime.
    memory.set(
        "sessions-metadata",
        "s",
        json!({ "id": "s", "title": "Later", "lastModified": "2027-01-01T00:00:00.000Z" }),
    );
    let store = memory.store(folder.path());
    assert_eq!(titles(&store), ["T"]);
    assert_eq!(store.ready().await, Ok(Found::Whole));
    until(|| titles(&store) == ["Later"]).await;
    store.close().await.unwrap();

    // The files were damaged, and an empty store opens in their place.
    let store = Arc::new(Memory::default()).store(folder.path());
    assert_eq!(store.ready().await, Ok(Found::Less));
}
