//! A learner writes in the tasks of their lessons, adds files and hands in: in
//! the Electron app, here, and in both. The page's files are those of a real
//! Electron, filled by the web app's own modules: `before` has two evenings on
//! two ports, and `after` one more.

mod profile;

use std::{collections::BTreeMap, fs, path::Path, sync::Arc};

use keating_cases::{Args, contract, gives, hold, matches};
use keating_contracts::{
    activity::{Attachment, Deed, TaskWork, Work, diagram, keep, keep::TaskDraft},
    document::{Document, Node, task::Task},
    message::Role,
    model::{Model, ThinkingLevel},
    openui::{Part, Reply, Scope, State},
    session::Session,
    time,
};
use keating_core::failure::told;
use keating_store::{
    Store,
    fake::Memory,
    import::Imported,
    tasks::{Earlier, Kept},
};
use serde_json::{Value, json};
use tempfile::TempDir;

const MINUTE: i64 = 60_000;
const BEGIN: i64 = 1_787_616_000_000;
const WRONG_SIZE: &str = "Choose a file that is not empty and has at most 25 MB.";

struct Learner {
    folder: TempDir,
    memory: Arc<Memory>,
}

impl Learner {
    fn new() -> Self {
        Self { folder: tempfile::tempdir().unwrap(), memory: Arc::default() }
    }

    /// Puts the files there as the Electron app left them.
    fn electron(&self, state: &str) {
        let _ = fs::remove_dir_all(self.folder.path().join("IndexedDB"));
        profile::unpack("homework.pack", state, self.folder.path());
    }

    /// Starts the Rust app and waits until everything was taken over.
    async fn start(&self) -> (Store, Imported) {
        let store = self.memory.store(self.folder.path());
        store.ready().await.unwrap();
        let imported = store.imported().wait_for(Option::is_some).await.unwrap().clone().unwrap();
        (store, imported)
    }

    fn entry(&self, kind: &str, id: &str) -> Value {
        self.memory.get(&format!("keating-submissions/{kind}"), id).unwrap_or_default()["value"].clone()
    }
}

/// A lesson with a draft to write, in this round.
fn lesson(id: &str, round: f64) -> Document {
    let task = json!({ "type": "task", "kind": "draft", "id": "essay", "title": "Essay", "brief": "Write.", "criteria": ["Clear"], "round": round, "submission": { "format": "text" } });
    let at = "2026-08-25T10:00:00.000Z";
    let document = json!({ "schemaVersion": 1, "id": id, "revision": 0, "lifecycle": "ready", "retention": "resumable", "supportedSurfaces": ["web", "desktop", "mobile", "terminal"], "nodes": [task], "createdAt": at, "updatedAt": at });
    Document::read(document).unwrap()
}

fn task(document: &Document) -> &Task {
    let Node::Task(task) = document.node("essay").unwrap() else { panic!() };
    task
}

fn draft(submission: &str) -> TaskDraft {
    TaskDraft { submission: submission.to_owned(), ..TaskDraft::default() }
}

fn handed_in(kept: Option<Kept>) -> (TaskWork, String) {
    let Some(Kept::HandedIn { work, saved_at }) = kept else { panic!("{kept:?}") };
    (work, saved_at)
}

/// What the learner wrote in each.
fn texts(earlier: &[Earlier]) -> Vec<&str> {
    let kept = earlier.iter().map(|entry| entry.work.as_ref().unwrap());
    kept.map(|kept| match kept {
        Kept::Draft(draft) => &*draft.submission,
        Kept::HandedIn { work, .. } => &*work.submission,
    })
    .collect()
}

#[tokio::test]
async fn homework_comes_along_with_its_files() {
    let learner = Learner::new();
    learner.electron("before");
    // The learner opened a task here before, and wrote nothing.
    let opened = keep::task_draft_key("doc-1", "essay", Some(2.0));
    let empty = json!({ "submission": " ", "notes": {}, "savedAt": "2026-12-24T00:00:00.000Z" });
    learner.memory.set("keating-submissions/tasks", &opened, json!({ "id": opened, "value": empty, "changedAt": 1 }));
    let pages = profile::files(&learner.folder.path().join("IndexedDB"));
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (13, 1));

    let tasks = store.tasks();
    let (poem, saved_at) = handed_in(tasks.open("doc-1", "poem", None).await.unwrap());
    assert_eq!((&*poem.submission, &*saved_at), ("An ode.\nWith two lines.", "2026-08-25T16:40:00.000Z"));
    let attachments = poem.attachments.unwrap();
    let known: Vec<_> = attachments.iter().map(|file| (&*file.name, &*file.mime_type, file.size_bytes)).collect();
    assert_eq!(known, [("Ode an das Meer 🌊.txt", "text/plain", 5), ("shore.png", "image/png", 70_000)]);
    let content = |id: &str| fs::read(store.files().place(id).unwrap()).unwrap();
    let pattern = |size: usize| (0..size).map(|at| ((at >> 8) ^ (at >> 16)) as u8).collect::<Vec<_>>();
    assert_eq!(content(&attachments[0].id), b"Meer!");
    assert!(content(&attachments[1].id) == pattern(70_000));
    assert!(content("attachment_00000000000040008000000000001002") == pattern(1_500_000));
    #[cfg(unix)]
    {
        let place = store.files().place(&attachments[0].id).unwrap();
        let mode = |path: &Path| std::os::unix::fs::PermissionsExt::mode(&fs::metadata(path).unwrap().permissions());
        assert_eq!([mode(&place), mode(place.parent().unwrap())].map(|mode| mode & 0o777), [0o600, 0o700]);
    }

    // Both evenings had a draft of the second round. The later one counts, and the other is there too.
    let essay = tasks.open("doc-1", "essay", Some(2.0)).await.unwrap();
    assert_eq!(
        essay,
        Some(Kept::Draft(TaskDraft { saved_at: "2026-08-26T09:20:00.000Z".into(), ..draft("Second words") }))
    );
    let earlier = tasks.earlier("chat", "doc-1", task(&lesson("doc-1", 2.0))).await.unwrap();
    let Some(Kept::Draft(first)) = &earlier[0].work else { panic!() };
    assert_eq!((earlier.len(), earlier[0].round, &*first.submission), (1, 2.0, "First words"));
    assert_eq!(first.notes, BTreeMap::from([("outline".to_owned(), "Moon, sea, 日本語 🌊".to_owned())]));
    assert_eq!(tasks.open("doc-1", "walk", None).await, Ok(None), "there was nothing in it");
    let diagram = tasks.get(&diagram::draft_key("doc-2", 3, "queue")).await.unwrap().unwrap();
    assert_eq!(
        (&diagram["explanation"], &diagram["graph"]["components"][0]["label"]),
        (&json!("One box"), &json!("A"))
    );

    // What the shared courses need.
    let account = format!("course-account-adoption:local_{}", "ab".repeat(32));
    assert_eq!(learner.entry("tasks", &account), "did:plc:learner");
    let waiting = ["first", "second"].map(|id| learner.entry("outbox", id));
    assert_eq!(waiting.each_ref().map(|entry| &entry["state"]), ["pending", "pending"]);
    assert_eq!(waiting[0]["operation"]["attachments"][1]["name"], "talk");
    let uploaded = json!([format!("local_{}", "cd".repeat(32)), attachments[0].id]).to_string();
    assert_eq!(learner.entry("uploads", &uploaded)["id"], format!("attachment_{}", "e".repeat(32)));

    store.close().await.unwrap();
    assert!(profile::files(&learner.folder.path().join("IndexedDB")) == pages, "nothing of Electron's was touched");
    let changes = learner.memory.changes().len();
    let (store, imported) = learner.start().await;
    assert_eq!((imported, learner.memory.changes().len()), (Imported::default(), changes));
    store.close().await.unwrap();
}

#[tokio::test]
async fn work_that_went_on_in_both_apps_is_kept() {
    let learner = Learner::new();
    learner.electron("before");
    let (store, _) = learner.start().await;
    learner.memory.set_time(BEGIN + 9500 * MINUTE);
    store.tasks().keep("doc-1", "essay", Some(2.0), draft("Written here")).await.unwrap();
    store.close().await.unwrap();

    // The learner had gone on in the Electron app before that, and handed in there.
    learner.electron("after");
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (4, 0));
    let tasks = store.tasks();
    let (essay, _) = handed_in(tasks.open("doc-1", "essay", Some(2.0)).await.unwrap());
    assert_eq!(essay.submission, "Second words, and an end");
    let file = store.files().place(&essay.attachments.unwrap()[0].id).unwrap();
    assert_eq!(fs::read(file).unwrap(), b"later");
    let ours = learner.entry("tasks", &keep::task_draft_key("doc-1", "essay", Some(2.0)));
    assert_eq!((&ours["submission"], &ours["savedAt"]), (&json!("Written here"), &json!("2026-08-31T14:20:00.000Z")));
    let earlier = tasks.earlier("chat", "doc-1", task(&lesson("doc-1", 2.0))).await.unwrap();
    assert_eq!(texts(&earlier), ["First words", "Second words, and more"]);

    // Nobody touched this one here, so it only went on there.
    let (letter, _) = handed_in(tasks.open("doc-3", "letter", None).await.unwrap());
    assert_eq!(letter.submission, "Dear Ada, again");
    let versions = |change: &String| change.contains("letter") && change.contains('~');
    assert_eq!(learner.memory.changes().iter().filter(|change| versions(change)).count(), 0);
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_file_that_could_not_be_copied_comes_the_next_time() {
    let learner = Learner::new();
    learner.electron("before");
    // Something else is in the way.
    let folder = learner.folder.path().join("submissions");
    fs::write(&folder, "").unwrap();
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (10, 1));
    store.close().await.unwrap();
    fs::remove_file(&folder).unwrap();
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (3, 1), "the rest of it is here already");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_file_with_a_part_missing_is_not_taken_for_the_whole() {
    let learner = Learner::new();
    learner.electron("before");
    let pages = learner.folder.path().join("IndexedDB");
    let (picture, bytes) = profile::files(&pages).into_iter().find(|(_, bytes)| bytes.len() == 70_000).unwrap();
    fs::write(pages.join(picture), &bytes[..60_000]).unwrap();
    let (store, imported) = learner.start().await;
    assert_eq!((imported.records, imported.unreadable), (12, 2));
    let (poem, _) = handed_in(store.tasks().open("doc-1", "poem", None).await.unwrap());
    let is_here =
        poem.attachments.unwrap().iter().map(|file| store.files().place(&file.id).is_some()).collect::<Vec<_>>();
    assert_eq!(is_here, [true, false]);
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_learner_adds_files_and_takes_them_out_again() {
    let learner = Learner::new();
    let (store, _) = learner.start().await;
    let (files, desk) = (store.files(), tempfile::tempdir().unwrap());
    let place = |name: &str, content: &[u8]| {
        fs::write(desk.path().join(name), content).unwrap();
        desk.path().join(name)
    };
    let mut all = Vec::new();
    for (name, content, kind) in [
        ("Meine Übung 🌊.ts", &b"let x = 1;"[..], "text/plain"),
        ("film.ts", b"G\0film", "video/vnd.dlna.mpeg-tts"),
        ("Shore.PNG", b"\x89PNG", "image/png"),
        ("Makefile", b"all:", "text/plain"),
        ("data", b"\0\xff", "application/octet-stream"),
    ] {
        let added = files.add(&place(name, content)).await.unwrap();
        assert_eq!((&*added.name, &*added.mime_type, added.size_bytes), (name, kind, content.len() as u64));
        assert_eq!(fs::read(files.place(&added.id).unwrap()).unwrap(), content);
        all.push(added);
    }

    let large = place("large", b"");
    assert_eq!(files.add(&large).await, Err(told(WRONG_SIZE)));
    fs::File::options().write(true).open(&large).unwrap().set_len(Attachment::MAX_SIZE + 1).unwrap();
    assert_eq!(files.add(&large).await, Err(told(WRONG_SIZE)));
    #[cfg(unix)]
    assert_eq!(files.add(Path::new("/dev/zero")).await, Err(told(WRONG_SIZE)));
    assert!(files.add(desk.path()).await.is_err());
    assert_eq!(files.add(&desk.path().join("gone")).await, Err(told("The file or folder does not exist.")));

    // A lesson can come from a stranger, and so can the names in it.
    let secret = learner.folder.path().join("secret");
    fs::write(&secret, "a key").unwrap();
    let not_here = Err(told("This file is not on this device. Open it where it was added."));
    for id in ["", "..", "../secret", secret.to_str().unwrap(), &format!("attachment_{}", "0".repeat(32))] {
        assert_eq!((files.place(id), files.save_as(id, &large).await), (None, not_here.clone()), "{id}");
        files.remove(id).await.unwrap();
    }
    assert!(secret.exists());

    let [kept, dropped] = [files.add(&place("a.txt", b"one")).await, files.add(&place("a.txt", b"two")).await];
    let (kept, dropped) = (kept.unwrap(), dropped.unwrap());
    files.save_as(&kept.id, &large).await.unwrap();
    assert_eq!(fs::read(&large).unwrap(), b"one", "what was there is replaced");
    let document = lesson("doc-1", 1.0);
    let work = TaskWork { submission: String::new(), attachments: Some(vec![kept.clone()]), round: Some(1.0) };
    let (before, now) = (Work::new(document.into()), time::format(BEGIN).unwrap());
    let after = before.after("essay", &Deed::SubmitTask(work), &now, None).unwrap();
    store.learning().take(&before.document, &after.receipts()[0], Some(&after), None).await.unwrap();
    for file in [&kept, &dropped] {
        files.remove(&file.id).await.unwrap();
    }
    assert!(files.place(&kept.id).is_some(), "it was handed in");
    assert_eq!((files.place(&dropped.id), learner.entry("files", &dropped.id)), (None, Value::Null));
    store.close().await.unwrap();
    for file in all {
        assert_eq!(Attachment::read(&learner.entry("files", &file.id)), Some(file));
    }
}

#[tokio::test]
async fn work_is_handed_in_together_with_its_deed() {
    let learner = Learner::new();
    let (store, _) = learner.start().await;
    learner.memory.set_time(BEGIN);
    let document = lesson("doc-1", 1.0);
    let mut notes = draft("The s");
    notes.notes.insert("outline".into(), "Moon".into());
    store.tasks().keep("doc-1", "essay", Some(1.0), notes.clone()).await.unwrap();
    notes.saved_at = "2026-08-25T00:00:00.000Z".into();
    assert_eq!(store.tasks().open("doc-1", "essay", Some(1.0)).await, Ok(Some(Kept::Draft(notes.clone()))));

    let hand_in = |work: &Work, text: &str, minute: i64| {
        let deed = TaskWork { submission: text.into(), attachments: None, round: Some(1.0) };
        work.after("essay", &Deed::SubmitTask(deed), &time::format(BEGIN + minute * MINUTE).unwrap(), None).unwrap()
    };
    let before = Work::new(document.clone().into());
    let first = hand_in(&before, "The sea", 1);
    let full = told("The disk is full.");
    learner.memory.refuse(Some(full.clone()));
    let taken = store.learning().take(&before.document, &first.receipts()[0], Some(&first), None).await;
    assert_eq!(taken, Err(full));
    store.leave().await;

    // The computer stopped before there was space again.
    learner.memory.refuse(None);
    let (store, _) = learner.start().await;
    assert_eq!(store.tasks().open("doc-1", "essay", Some(1.0)).await, Ok(Some(Kept::Draft(notes))));
    let take = async |before: &Work, after: &Work| {
        let receipt = after.receipts().last().unwrap();
        store.learning().take(&before.document, receipt, Some(after), None).await.unwrap();
        handed_in(store.tasks().open("doc-1", "essay", Some(1.0)).await.unwrap())
    };
    let (work, saved_at) = take(&before, &first).await;
    assert_eq!((&*work.submission, &*saved_at), ("The sea", "2026-08-25T00:01:00.000Z"));
    // A better version of the same round. The first one is not forgotten.
    let second = hand_in(&first, "The sea rises", 2);
    assert_eq!(take(&first, &second).await.0.submission, "The sea rises");
    let earlier = store.tasks().earlier("chat", "doc-1", task(&document)).await.unwrap();
    assert_eq!(texts(&earlier), ["The sea"]);

    learner.memory.set(
        "keating-submissions/tasks",
        r#"["doc-1","essay",3]"#,
        json!({ "id": "x", "value": 5, "changedAt": 1 }),
    );
    let unknown = store.tasks().open("doc-1", "essay", Some(3.0)).await.unwrap_err();
    assert!(unknown.to_string().starts_with("Your work in this task is saved, but"));
    store.close().await.unwrap();
}

/// The documents in a conversation, each with its moment.
fn documents(session: &Session) -> Vec<(i64, Document)> {
    let messages = session.messages().iter().enumerate().filter(|(_, message)| message.role() == Role::Assistant);
    let shown = messages.flat_map(|(index, message)| {
        let at = message.timestamp();
        let mut reply =
            Reply::new(Scope::reply(session.id(), index, at), time::format(at.unwrap()).unwrap(), |wall| wall);
        reply.push(&message.texts().collect::<Vec<_>>().join("\n"));
        reply.finish();
        let ready = |part: &Part| match part {
            Part::Activity(activity) => match &activity.state {
                State::Ready(document) => Some((at.unwrap(), (**document).clone())),
                _ => None,
            },
            _ => None,
        };
        reply.parts().iter().filter_map(ready).collect::<Vec<_>>()
    });
    shown.collect()
}

/// What the card of a task shows after an evening. The Electron app wrote down
/// every activity that it showed; this one does not.
async fn earlier(evening: &Value, document_id: &str, round: f64, is_written_down: bool) -> Vec<Earlier> {
    let learner = Learner::new();
    let model: Model = serde_json::from_value(json!({ "provider": "openai", "id": "gpt-6" })).unwrap();
    let id = evening["session"].as_str().unwrap();
    let mut session = Session::new(id, "2026-08-25T00:00:00.000Z", &model, ThinkingLevel::Low);
    let messages = serde_json::from_value(evening["messages"].clone()).unwrap();
    session.update(messages, &model, ThinkingLevel::Low, "2026-08-25T02:00:00.000Z");
    let documents = documents(&session);
    for (name, value) in evening["tasks"].as_object().unwrap() {
        learner.memory.set("keating-submissions/tasks", name, json!({ "id": name, "value": value, "changedAt": 1 }));
    }
    let mut shown = evening["shown"].as_array().unwrap().clone();
    if is_written_down {
        shown.extend(documents.iter().map(|(at, document)| json!({ "id": document.id, "sessionId": id, "documentId": document.id, "nodeId": "essay", "component": "task", "createdAt": at, "document": document.json() })));
    }
    for record in shown {
        learner.memory.set("keating-db/openui-presentations", record["id"].as_str().unwrap(), record.clone());
    }
    let (store, _) = learner.start().await;
    store.sessions().save(session).await.unwrap();
    let texts: BTreeMap<String, String> = serde_json::from_value(evening["texts"].clone()).unwrap();
    store.activities().set_all(texts).await.unwrap();
    let (_, document) = documents.iter().find(|(_, document)| document.id == document_id).unwrap();
    let task = task(document);
    assert_eq!(task.round.unwrap_or(1.0), round);
    let earlier = store.tasks().earlier(id, document_id, task).await.unwrap();
    store.close().await.unwrap();
    earlier
}

/// As the web app gives it.
fn shown(earlier: &[Earlier]) -> Value {
    let entry = |earlier: &Earlier| {
        let mut entry = json!({ "round": earlier.round });
        if let Some(Kept::HandedIn { work, saved_at }) = &earlier.work {
            let attachments = work.attachments.clone().unwrap_or_default();
            entry["submission"] =
                json!({ "text": work.submission, "attachments": attachments, "submittedAt": time::parse(saved_at) });
        }
        if let Some(reply) = &earlier.reply {
            // The web app takes more than one empty line out, also in a piece of code.
            let text = reply.text.replace("\n\n\n\n", "\n\n");
            entry["feedback"] = json!({ "text": text, "at": reply.at });
        }
        entry
    };
    earlier.iter().map(entry).collect()
}

#[test]
fn a_draft_shows_the_rounds_before_it() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for is_written_down in [false, true] {
        hold("earlier-rounds", |_, args: &Args, _| {
            let (evening, document, round) = (args.get::<Value>(0), args.get::<String>(1), args.get(3));
            gives(shown(&runtime.block_on(earlier(&evening, &document, round, is_written_down))))
        });
    }
}

#[tokio::test]
async fn a_round_that_was_given_twice_shows_what_was_done_in_it() {
    let case = &contract("rules/earlier-rounds.json")["cases"][0];
    let (document, round) = (case["args"][1].as_str().unwrap(), case["args"][3].as_f64().unwrap());
    // The same task once more, before the one that the learner worked in or after it.
    for (index, minute) in [(0, 0), (2, 2)] {
        let mut evening = case["args"][0].clone();
        evening["messages"][index] = evening["messages"][1].clone();
        evening["messages"][index]["timestamp"] = (BEGIN + minute * MINUTE).into();
        let found = shown(&earlier(&evening, document, round, false).await);
        assert!(matches(&found, &case["result"], true), "{found}");
    }
}
