//! A learner comes from the web app, where their lessons went by other names, and finds their answers in them.

use std::{fs, sync::Arc};

use keating_contracts::{
    activity::{Deed, Work, work},
    document::{Document, Node},
    model::{Model, ThinkingLevel},
    openui::{Activity, Part, Reply, Scope},
    session::Session,
};
use keating_store::{Store, fake::Memory, portable::Added};
use serde_json::{Value, json};
use tempfile::TempDir;

const BEGIN: i64 = 1_787_616_000_000;
const NOW: &str = "2026-12-01T10:00:00.000Z";

struct Learner {
    folder: TempDir,
    memory: Arc<Memory>,
    store: Store,
}

impl Learner {
    fn new() -> Self {
        let (folder, memory) = (tempfile::tempdir().unwrap(), Arc::<Memory>::default());
        Self { store: memory.store(folder.path()), folder, memory }
    }

    /// Brings in a file of the web app with these conversations, and with this work in their lessons.
    async fn bring_in(&self, sessions: &[Session], works: &[&Work]) -> Added {
        let sessions: Vec<_> = sessions.iter().map(|session| json!({ "data": session, "metadata": {} })).collect();
        let lessons = works.iter().map(|work| (work::key(&work.document.id), work.json().to_string().into()));
        let content = json!({
            "schemaVersion": 1, "kind": "keating-portable-data", "sessions": sessions,
            "learning": { "lessons": Value::Object(lessons.collect()) },
        });
        let file = self.folder.path().join("from the web.json");
        fs::write(&file, content.to_string()).unwrap();
        self.store.bring_in(&file, &[]).await.unwrap()
    }

    /// What the learner finds in the notes of a lesson, and how often they did something there.
    async fn finds(&self, lesson: &Activity) -> (String, usize) {
        let work = self.store.activities().open(lesson).await.unwrap().unwrap();
        assert_eq!(work.document.id, lesson.header.id);
        let Node::Notes(notes) = &work.document.nodes[0] else { panic!() };
        (notes.value.clone(), work.receipts().len())
    }
}

/// A conversation in which every answer of the tutor has a lesson with notes. A tool was used before the first one.
fn chat(id: &str, titles: &[&str]) -> Session {
    let text = |text: String| json!([{ "type": "text", "text": text }]);
    let lesson = |title: &&str| {
        let name = title.to_lowercase();
        let program = format!("root = LearningSurface([a], \"{title}\")\na = SharedNotes(\"n\", \"Notes\")");
        text(format!("Look.\n\n```openui id={name} lifecycle=resumable\n{program}\n```"))
    };
    let call = json!([{ "type": "toolCall", "id": "c1", "name": "web_search", "arguments": {} }]);
    let mut messages = vec![
        json!({ "role": "user", "content": "Hi" }),
        json!({ "role": "assistant", "content": call, "stopReason": "toolUse" }),
        json!({ "role": "toolResult", "toolCallId": "c1", "toolName": "web_search", "content": text("Sea".into()), "isError": false }),
    ];
    for title in titles {
        messages.push(json!({ "role": "assistant", "content": lesson(title), "stopReason": "stop" }));
        messages.push(json!({ "role": "user", "content": "More" }));
    }
    let timed = messages.into_iter().zip(1..).map(|(mut message, minute): (Value, i64)| {
        message["timestamp"] = (BEGIN + minute).into();
        serde_json::from_value(message).unwrap()
    });
    let model: Model =
        serde_json::from_value(json!({ "provider": "openai", "id": "gpt-6", "name": "GPT-6", "baseUrl": "" })).unwrap();
    let mut session = Session::new(id, "2026-08-25T10:00:00.000Z", &model, ThinkingLevel::Low);
    session.update(timed.collect(), &model, ThinkingLevel::Low, "2026-08-25T10:00:00.000Z");
    session
}

/// The lessons of a conversation as this app reads them.
fn lessons(session: &Session) -> Vec<Activity> {
    let answers = session.messages().iter().enumerate();
    let lessons = answers.flat_map(|(index, message)| {
        let mut reply = Reply::new(Scope::reply(session.id(), index, message.timestamp()), NOW, |local| local);
        reply.push(&message.texts().collect::<String>());
        reply.finish();
        let activity = |part: &Part| if let Part::Activity(activity) = part { Some(activity.clone()) } else { None };
        reply.parts().iter().filter_map(activity).collect::<Vec<_>>()
    });
    lessons.collect()
}

/// The learner's notes in a lesson, taken while its document had another name.
fn noted(lesson: &Activity, id: &str, session: &str, notes: &[&str]) -> Work {
    let mut document = Work::open(lesson, |_| None).unwrap().document.json().clone();
    (document["id"], document["createdAt"]) = (id.into(), "2026-08-01T00:00:00.000Z".into());
    let blank = Work::new(Document::read(document).unwrap().into());
    notes.iter().fold(blank, |work, notes| {
        let (deed, tutor) = (Deed::UpdateNotes { value: (*notes).to_owned() }, Some((session, "Saved the notes.")));
        work.after("n", &deed, NOW, tutor).unwrap()
    })
}

/// The name of a lesson by the row that its answer was on the page: the messages of a turn are one row there.
fn by_row(session: &Session, row: usize, last_message: usize, lesson: &Activity) -> String {
    let scope = Scope::reply(session.id(), row, session.messages()[last_message].timestamp());
    let text: String = session.messages()[last_message].texts().collect();
    let mut reply = Reply::new(scope, NOW, |local| local);
    reply.push(&text);
    reply.finish();
    let id = reply.documents().next().unwrap().id.clone();
    assert_ne!(id, lesson.header.id);
    id
}

#[tokio::test]
async fn deleting_a_chat_removes_both_names_of_an_imported_lesson() {
    let learner = Learner::new();
    let (first, other) = (chat("first", &["Tides"]), chat("other", &["Tides"]));
    let activity = &lessons(&first)[0];
    let lost = noted(activity, "openui-old-tides", "first", &["Only in the first"]);
    let kept = noted(&lessons(&other)[0], "openui-other-tides", "other", &["Only in the other"]);
    learner.bring_in(&[first, other], &[&lost, &kept]).await;
    assert_eq!(learner.finds(activity).await.0, "Only in the first");
    let names = [work::key(&activity.header.id), work::key(&lost.document.id), work::key(&kept.document.id)];
    assert_eq!(learner.store.activities().texts(names.clone()).await.unwrap().len(), 3);

    learner.store.sessions().remove("first").await.unwrap();
    let saved = learner.store.activities().texts(names.clone()).await.unwrap();
    assert_eq!(saved.len(), 1);
    assert!(saved[&names[2]].contains("Only in the other"));
}

#[tokio::test]
async fn answers_from_the_web_app_stand_in_their_lessons() {
    let learner = Learner::new();
    let (chat, other) = (chat("chat", &["Tides", "Moons", "Moons"]), chat("other", &["Moons"]));
    let [tides, moons, again] = &lessons(&chat)[..] else { panic!() };
    // The one behind the tool went by its row. The other one went by a name that nobody can work out.
    let by_row = noted(tides, &by_row(&chat, 1, 3, tides), "chat", &["The moon", "The moon pulls"]);
    let lost = noted(moons, "openui-1a2b-moons", "chat", &["Four"]);
    let sessions = [chat.clone(), other.clone()];
    let added = learner.bring_in(&sessions, &[&by_row, &lost]).await;
    assert_eq!((added.conversations, added.records), (2, 2));
    assert_eq!(learner.finds(tides).await, ("The moon pulls".into(), 2));
    assert_eq!(learner.finds(moons).await, ("Four".into(), 1));
    assert_eq!(learner.finds(again).await, ("".into(), 0), "the same lesson, given again later, begins anew");
    assert_eq!(learner.finds(&lessons(&other)[0]).await, ("".into(), 0), "and so does the one in another conversation");

    let changes = learner.memory.changes().len();
    assert_eq!(learner.bring_in(&sessions, &[&by_row, &lost]).await, Added::default());
    assert_eq!(learner.memory.changes().len(), changes, "a second time changes nothing");

    // The learner goes on here. The older file does not take that away.
    let activities = learner.store.activities();
    let before = activities.open(tides).await.unwrap().unwrap();
    let after = before.after("n", &Deed::UpdateNotes { value: "Twice a day".into() }, NOW, None).unwrap();
    activities.keep(&after).await.unwrap();
    learner.bring_in(&sessions, &[&by_row, &lost]).await;
    assert_eq!(learner.finds(tides).await, ("Twice a day".into(), 3));
}
