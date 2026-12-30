//! A learner comes from the Electron app, works here, goes back to it and comes
//! again. The page's files are those of a real Electron, filled by the web app's
//! own modules: `before` has two evenings on two ports, and `after` one more.

mod profile;

use std::{
    collections::BTreeMap,
    fs::{self, File},
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime},
};

use keating_contracts::{
    activity::{Work, work},
    learning::words::Signal,
    message::{Message, Role},
    session::Session,
    srs::Rating,
};
use keating_core::failure::told;
use keating_store::{
    Store,
    fake::Memory,
    import::{Imported, cookie_id},
    learning::Reaction,
};
use serde_json::{Value, json};
use tempfile::TempDir;

const MINUTE: i64 = 60_000;
const BEGIN: i64 = 1_787_616_000_000;

struct Learner {
    folder: TempDir,
    memory: Arc<Memory>,
}

impl Learner {
    fn new() -> Self {
        let learner = Self { folder: tempfile::tempdir().unwrap(), memory: Arc::new(Memory::default()) };
        // What Electron could save of the long conversation. One answer more was too much.
        let session = json!({ "id": "chat-long", "title": "Question 1", "messages": long(), "later": 1, "createdAt": "2026-08-25T00:10:00.000Z", "lastModified": "2026-08-25T00:17:00.000Z" });
        let session: Session = serde_json::from_value(session).unwrap();
        learner.memory.set("sessions", "chat-long", json!(session));
        learner.memory.set("sessions-metadata", "chat-long", json!(session.summary()));
        learner.electron("before");
        learner
    }

    /// Puts the files there as the Electron app left them.
    fn electron(&self, state: &str) {
        self.page("import.pack", state);
    }

    fn page(&self, pack: &str, state: &str) {
        for part in ["IndexedDB", "Local Storage"] {
            let _ = fs::remove_dir_all(self.folder.path().join(part));
        }
        profile::unpack(pack, state, self.folder.path());
    }

    /// Where the page at this port has its databases.
    fn databases(&self, port: u32) -> PathBuf {
        self.folder.path().join(format!("IndexedDB/http_127.0.0.1_{port}.indexeddb.leveldb"))
    }

    /// Starts the Rust app and waits until everything was taken over.
    async fn start(&self) -> (Store, Imported) {
        let store = self.memory.store(self.folder.path());
        store.ready().await.unwrap();
        let imported = store.imported().wait_for(Option::is_some).await.unwrap().clone().unwrap();
        (store, imported)
    }

    /// What belongs to Electron.
    fn files(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut files = profile::files(self.folder.path());
        files.retain(|name, _| {
            ["IndexedDB", "Local Storage", "Cookies"].iter().any(|part| name.to_string_lossy().contains(part))
        });
        files
    }
}

/// The long conversation up to where Electron saved it.
fn long() -> Vec<Value> {
    let turns = (1..=4).flat_map(|turn: i64| {
        let at = BEGIN + (8 + turn * 2) * MINUTE;
        let text = format!("Answer {turn}. {}", "The moon pulls the sea. ".repeat(320));
        [
            json!({ "role": "user", "content": [{ "type": "text", "text": format!("Question {turn}") }], "timestamp": at }),
            json!({ "role": "assistant", "content": [{ "type": "text", "text": text }], "stopReason": "stop", "timestamp": at + MINUTE }),
        ]
    });
    turns.collect()
}

fn text(message: &Message) -> String {
    message.texts().collect()
}

async fn ids(store: &Store, kind: &str) -> Vec<String> {
    let records = store.learning().all(kind).await.unwrap();
    records.iter().map(|record| record["id"].as_str().unwrap().to_owned()).collect()
}

fn values(record: &Value, list: &str, field: &str) -> Vec<String> {
    record[list].as_array().unwrap().iter().map(|entry| entry[field].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn everything_comes_along_once() {
    // Copied to another computer, files have new times. Those say nothing about when a page was used.
    for copied in [[43117, 43118], [43118, 43117]] {
        let learner = Learner::new();
        for (port, at) in copied.into_iter().zip([0, 60]) {
            for file in fs::read_dir(learner.databases(port)).unwrap() {
                let file = File::options().append(true).open(file.unwrap().path()).unwrap();
                file.set_modified(SystemTime::now() + Duration::from_secs(at)).unwrap();
            }
        }
        everything_comes_along(learner).await;
    }
}

async fn everything_comes_along(learner: Learner) {
    let files = learner.files();
    let (store, imported) = learner.start().await;
    assert_eq!((imported.conversations, imported.unreadable), (3, 1));

    let learning = store.learning();
    assert_eq!(ids(&store, "goals").await, ["goal-1", "goal-2", "goal-3"]);
    assert_eq!(ids(&store, "quiz-results").await, ["quiz-1"]);
    assert_eq!(ids(&store, "question-checks").await, ["check-1"]);
    assert_eq!(
        (learning.all("card-reviews").await.unwrap().len(), learning.decks().await.unwrap()[0].cards.len()),
        (1, 2)
    );
    // Each evening had a record of the learner of its own. They are one.
    let state = learning.learner_state().await.unwrap();
    assert_eq!(values(&state, "profileBeliefs", "value"), ["Sailing", "A voyage"]);
    assert_eq!(values(&state, "sessions", "id"), ["chat-1", "chat-2"]);
    assert_eq!(state["topicProfiles"][0]["evidenceCount"], 4);

    let settings = store.settings();
    assert_eq!(settings.text("theme").as_deref(), Some("midnight"), "the later choice");
    assert_eq!(settings.get::<Value>("keating:learner-profile:v2").unwrap()["notes"], "日本語 🌊");
    assert_eq!(settings.text("keating.notorganic.session"), None, "a sign-in works only in its page");
    let quiz = learner.memory.get("local-storage/activities", "keating:openui-quiz:q1").unwrap();
    assert_eq!(
        quiz["text"], r#"{"answers":{"q1":"a","q2":"b"}}"#,
        "a page that began anew does not take the answers away"
    );
    let account = store.keys().get(&cookie_id("keating_course_account")).await.unwrap();
    assert_eq!(account.as_deref(), Some("account-2"));

    store.close().await.unwrap();
    assert_eq!(learner.files(), files, "nothing of Electron's was touched");
    let changes = learner.memory.changes().len();
    let (store, imported) = learner.start().await;
    assert_eq!((imported, learner.memory.changes().len()), (Imported::default(), changes));
    store.close().await.unwrap();
}

#[tokio::test]
async fn turns_that_electron_could_not_save_come_back() {
    let learner = Learner::new();
    let (store, _) = learner.start().await;
    let list = store.sessions().list().borrow().clone();
    let copy = list.iter().find(|entry| entry.id().starts_with("chat-long~")).unwrap().id().to_owned();
    let titles: Vec<_> = list.iter().map(|entry| (entry.id(), entry.title())).collect();
    assert_eq!(
        titles,
        [(&*copy, "Question 1 (recovered)"), ("chat-picture", "What is this?"), ("chat-long", "Question 1")]
    );

    let chat = store.sessions().get("chat-long").await.unwrap().unwrap();
    assert_eq!((chat.get("later"), chat.last_modified()), (&json!(1), "2026-08-25T18:20:00.000Z"));
    let messages = &chat.messages()[8..];
    let roles: Vec<_> = messages.iter().map(Message::role).collect();
    use Role::{Assistant as A, ToolResult as T, User as U};
    assert_eq!(roles, [U, A, U, A, T, A, U, A, U, A]);
    assert_eq!(text(&messages[1]), "Because of the **moon**. 🌊");
    assert_eq!(messages[1].get("content")[0], json!({ "type": "thinking", "thinking": "The moon." }));
    let call = messages[3].tool_calls().next().unwrap();
    assert_eq!(
        (call.id, call.name, call.arguments),
        ("call-1", "quiz", &json!({ "topic": "Tides", "nested": [1, { "a": null }] }))
    );
    assert_eq!((messages[4].answered_call(), text(&messages[4])), (("call-1", "quiz"), "Quiz shown.".to_owned()));
    assert_eq!(messages[4].get("details"), &json!({ "id": "q" }));
    assert_eq!(messages[6].get("content")[1]["mimeType"], "image/png");
    assert_eq!((messages[9].error(), messages[9].usage().unwrap().input), (Some("No key."), 10));

    // The next evening began again with what was saved, and went another way.
    let copy = store.sessions().get(&copy).await.unwrap().unwrap();
    assert_eq!(
        (copy.parent(), copy.messages().len(), text(&copy.messages()[9])),
        (Some("chat-long"), 10, "Another answer.".to_owned())
    );
    store.close().await.unwrap();
}

#[tokio::test]
async fn what_was_done_here_stays() {
    let learner = Learner::new();
    let (store, _) = learner.start().await;
    learner.memory.set_time(BEGIN + 5000 * MINUTE);
    let learning = store.learning();
    learning.remove("goals", "goal-1").await.unwrap();
    let mut goal = learning.get("goals", "goal-2").await.unwrap().unwrap();
    goal["title"] = "Swim far".into();
    learning.save_goal(goal, None).await.unwrap();
    learning.review_card("deck-1", "b", Rating::Good, None).await.unwrap();
    learning.save_feedback(Signal::ThumbsUp, Reaction { topic: "Tides", ..Default::default() }, None).await.unwrap();
    store.settings().set_text("theme", "light").await.unwrap();
    store.sessions().remove("chat-picture").await.unwrap();
    store.close().await.unwrap();

    learner.electron("after");
    let (store, imported) = learner.start().await;
    assert_eq!((imported.conversations, imported.settings), (0, 1));
    let learning = store.learning();
    assert_eq!(ids(&store, "goals").await, ["goal-2", "goal-3"]);
    assert_eq!(learning.get("goals", "goal-2").await.unwrap().unwrap()["title"], "Swim far");
    assert_eq!(learning.get("goals", "goal-3").await.unwrap().unwrap()["steps"][0]["status"], "done");
    assert_eq!(
        (ids(&store, "decks").await, ids(&store, "card-reviews").await.len()),
        (vec!["deck-1".into(), "deck-2".into()], 2)
    );
    let state = learning.learner_state().await.unwrap();
    assert_eq!(values(&state, "feedbackHistory", "signal"), ["confused", "thumbs-up"]);
    assert_eq!(values(&state, "studyPriorities", "targetId"), ["deck-2"]);
    assert_eq!(store.settings().text("theme").as_deref(), Some("light"));
    assert_eq!(store.settings().text("keating_ui_settings").as_deref(), Some(r#"{"fontFamily":"inter"}"#));
    assert_eq!(store.sessions().get("chat-picture").await, Ok(None));
    store.close().await.unwrap();
}

/// `lessons.pack` was written by headless Chromium with the page's own `lesson-shelf.ts`.
#[tokio::test]
async fn a_lesson_that_the_page_saved_in_few_words_comes_along_whole() {
    let learner = Learner::new();
    learner.page("lessons.pack", "page");
    let kept = |name: &str| learner.memory.get("local-storage/activities", name).map(|entry| entry["text"].clone());
    let (store, imported) = learner.start().await;
    assert_eq!((imported.settings, imported.unreadable), (4, 0));
    // One was still in the page's local storage. The other had made room there.
    for id in ["open", "moved"] {
        let text = kept(&work::key(id)).unwrap();
        let answers = Work::read(text.as_str().unwrap()).unwrap();
        assert_eq!((answers.document.revision, answers.receipts().len(), answers.waiting().count()), (3, 3, 1));
        assert_eq!(serde_json::from_str::<Value>(text.as_str().unwrap()).unwrap()["version"], 1);
    }
    assert_eq!(kept("keating:plan-revision-history:v1:moved").unwrap(), r#"{"version":1,"entries":[]}"#);
    store.close().await.unwrap();

    // Written out in full, an earlier state of a lesson is longer than all of it in few words.
    let learner = Learner::new();
    learner.page("lessons.pack", "page");
    let mut earlier: Value = serde_json::from_str(kept(&work::key("open")).unwrap().as_str().unwrap()).unwrap();
    let receipts = earlier["journal"]["receipts"].as_array_mut().unwrap();
    receipts.pop();
    let document = receipts[1]["result"]["resultingDocument"].clone();
    earlier["document"] = document;
    let earlier = earlier.to_string();
    assert_eq!(Work::read(&earlier).unwrap().receipts().len(), 2);
    let entry = json!({ "id": work::key("open"), "text": earlier, "changedAt": BEGIN });
    learner.memory.set("local-storage/activities", &work::key("open"), entry);
    let (store, _) = learner.start().await;
    let text = learner.memory.get("local-storage/activities", &work::key("open")).unwrap();
    assert_eq!(Work::read(text["text"].as_str().unwrap()).unwrap().receipts().len(), 3);
    store.close().await.unwrap();
}

/// `teaching.pack` was written by headless Chromium with the page's own `teaching-evolution-store.ts`.
#[tokio::test]
async fn the_attempts_to_teach_better_come_along_and_still_add_up() {
    use keating_contracts::learning::evolution::Change;
    const FIRST: &str = "00000000-0000-4000-8000-000000000001";
    const SECOND: &str = "00000000-0000-4000-8000-000000000008";
    let learner = Learner::new();
    learner.page("teaching.pack", "page");
    let recorded: Value = serde_json::from_str(include_str!("../../../../contract/teaching-evolution.json")).unwrap();
    let base = recorded["base"].as_str().unwrap();
    let in_use = async |store: &Store| {
        let runs = store.teaching().runs(&[], base).await.unwrap();
        assert_eq!((runs.len(), runs.iter().filter(|run| run.is_proven).count()), (4, 2));
        runs.into_iter().filter(|run| run.is_in_use).map(|run| run.title).collect::<Vec<_>>()
    };
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (50, 0));
    assert_eq!(in_use(&store).await, ["One step at a time", "Ask for the reason"]);
    store.teaching().change(Change::TakeBack(SECOND)).await.unwrap();
    store.close().await.unwrap();

    // Nothing brings back what the learner took back, not even a page that is read again from its beginning.
    learner.memory.set("imports", "127.0.0.1_46109", json!({ "id": "127.0.0.1_46109", "state": "older" }));
    let (store, imported) = learner.start().await;
    assert_eq!(imported.records, 0);
    assert_eq!(in_use(&store).await, ["Ask for the reason"]);
    store.teaching().change(Change::TakeBack(FIRST)).await.unwrap();
    assert_eq!(in_use(&store).await, [""; 0]);
    store.teaching().change(Change::Use(SECOND)).await.unwrap();
    assert_eq!(in_use(&store).await.len(), 2);
    store.close().await.unwrap();
}

#[tokio::test]
async fn an_import_that_is_cut_off_begins_again() {
    let learner = Learner::new();
    learner.memory.refuse(Some(told("The disk is full.")));
    let store = learner.memory.store(learner.folder.path());
    store.ready().await.unwrap();
    // The first thing that cannot be written ends it.
    store.trouble().wait_for(Option::is_some).await.unwrap();
    assert!(store.imported().borrow().is_none());
    store.leave().await;
    learner.memory.refuse(None);
    let (store, imported) = learner.start().await;
    assert_eq!((imported.conversations, ids(&store, "goals").await.len()), (3, 3));
    store.close().await.unwrap();
}

#[tokio::test]
async fn damage_in_one_page_does_not_stop_the_others() {
    let learner = Learner::new();
    fs::write(learner.databases(43117).join("CURRENT"), "nonsense").unwrap();
    fs::remove_dir_all(learner.folder.path().join("Local Storage")).unwrap();
    let (store, imported) = learner.start().await;
    assert_eq!((imported.unreadable, ids(&store, "goals").await), (1, vec!["goal-3".to_owned()]));
    store.close().await.unwrap();
    // It comes along when it can be read again.
    learner.electron("before");
    let (store, _) = learner.start().await;
    assert_eq!(ids(&store, "goals").await, ["goal-1", "goal-2", "goal-3"]);
    store.close().await.unwrap();
}
