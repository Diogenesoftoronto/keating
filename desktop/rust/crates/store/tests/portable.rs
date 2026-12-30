//! A learner takes everything they have to another computer, works on both, and
//! brings in files that are damaged or that somebody made to harm them.

use std::{fs, path::PathBuf, sync::Arc};

use keating_contracts::{
    activity::{
        Deed,
        keep::TaskDraft,
        work::{self, Work},
    },
    chat_home::Home,
    document::Document,
    learning::words::Signal,
    model::{Model, ThinkingLevel},
    session::Session,
};
use keating_store::{
    Store,
    fake::Memory,
    learning::{KINDS, Quiz, Reaction},
    portable::{Added, Exported},
};
use serde_json::{Value, json};
use tempfile::TempDir;

/// A computer with Keating on it.
struct Computer {
    folder: TempDir,
    memory: Arc<Memory>,
    store: Store,
}

impl Computer {
    fn new() -> Self {
        let (folder, memory) = (tempfile::tempdir().unwrap(), Arc::<Memory>::default());
        Self { store: memory.store(folder.path()), folder, memory }
    }

    fn file(&self) -> PathBuf {
        self.folder.path().join("everything.json")
    }

    async fn export(&self) -> PathBuf {
        self.store.export(&self.file()).await.unwrap();
        self.file()
    }

    async fn bring_in(&self, content: impl AsRef<[u8]>) -> Added {
        let file = self.folder.path().join("from elsewhere.json");
        fs::write(&file, content).unwrap();
        self.store.bring_in(&file, &[model()]).await.unwrap()
    }

    /// What is in the list, with the number of messages.
    async fn chats(&self) -> Vec<(String, String, usize)> {
        let mut chats = Vec::new();
        for entry in self.store.sessions().list().borrow().clone().iter() {
            let saved = self.memory.get("sessions", entry.id()).unwrap();
            let count = saved["messages"].as_array().unwrap().len();
            assert_eq!(entry.message_count() as usize, count);
            assert_eq!(entry.title(), saved["title"].as_str().unwrap());
            chats.push((entry.id().to_owned(), entry.title().to_owned(), count));
        }
        chats.sort();
        chats
    }

    async fn everything(&self) -> Value {
        let mut content: Value = serde_json::from_slice(&fs::read(self.export().await).unwrap()).unwrap();
        content.as_object_mut().unwrap().remove("generatedAt").unwrap();
        content
    }
}

fn model() -> Model {
    let model = json!({ "provider": "openai", "id": "gpt-6", "name": "GPT-6", "baseUrl": "https://api.openai.com/v1" });
    serde_json::from_value(model).unwrap()
}

/// A conversation with these questions, each with its answer.
fn chat(id: &str, questions: &[&str], last_minute: u32) -> Session {
    let messages = questions.iter().flat_map(|question| {
        let answer = json!([{ "type": "text", "text": format!("{question}? It depends.\u{2028}🌊") }]);
        [
            json!({ "role": "user", "content": question, "timestamp": 1 }),
            json!({ "role": "assistant", "content": answer, "timestamp": 2, "stopReason": "stop", "kept": [1.5] }),
        ]
    });
    let messages = messages.map(|message| serde_json::from_value(message).unwrap()).collect();
    let mut session = Session::new(id, "2026-08-25T10:00:00.000Z", &model(), ThinkingLevel::Low);
    session.update(messages, &model(), ThinkingLevel::Low, &format!("2026-08-25T10:{last_minute:02}:00.000Z"));
    session
}

/// A file with these conversations as the web app writes it.
fn file(sessions: &[Session]) -> String {
    let sessions: Vec<_> = sessions.iter().map(|session| json!({ "data": session, "metadata": {} })).collect();
    let file = json!({ "schemaVersion": 1, "kind": "keating-portable-data", "sessions": sessions, "storage": {} });
    format!("{file:#}\n")
}

/// The learner's work in a lesson with two questions, after these answers.
fn lesson(id: &str, answers: &[&str]) -> Work {
    let at = "2026-12-01T00:00:00.000Z";
    let question = |id: &str| json!({ "type": "question", "id": id, "kind": "short_answer", "prompt": "Why?" });
    let document = json!({
        "schemaVersion": 1, "id": id, "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["web"],
        "createdAt": at, "updatedAt": at, "nodes": [question("a"), question("b")],
    });
    let work = Work::new(Document::read(document).unwrap().into());
    answers.iter().zip(["a", "b"]).fold(work, |work, (answer, node)| {
        let (node, deed) =
            Deed::read_intent(&json!({ "type": "submit-answer", "nodeId": node, "answer": answer })).unwrap();
        work.after(&node, &deed, at, None).unwrap()
    })
}

/// A file with what the web app has besides conversations and records.
fn studied(learning: &Value) -> String {
    json!({ "schemaVersion": 1, "kind": "keating-portable-data", "learning": learning }).to_string()
}

fn paper(key: &str, studied_at: i64, notes: &str) -> Value {
    json!({
        "key": key, "keys": [key, "file:x"], "title": "On tides", "sections": 3, "startedAt": 1, "studiedAt": studied_at,
        "read": { "1-moon": 5 }, "marks": { "1-moon": "told" }, "notes": notes, "intent": "learn", "answers": {},
        "passages": [{ "kind": "highlight", "quote": { "exact": "The sea 🌊" }, "at": 0.1 }],
        "made": [{ "id": "q", "prompt": "Why?" }],
    })
}

fn bot(checked_at: i64) -> Value {
    json!({
        "version": 2, "startedAt": 1, "activityFloor": 1, "checkedAt": checked_at, "zone": "Europe/Berlin",
        "condition": { "charge": 0.5 }, "actual": { "20000": "study" }, "rescued": [], "rest": [20001], "bridges": [],
        "inventory": { "cogs": 3 }, "crates": [], "pity": { "misses": 0 }, "keepsakes": [], "quests": {},
        "blueprints": {}, "ownedKit": ["jetpack"], "cosmetics": [], "look": { "name": "Bolt" },
    })
}

/// All that the web app has of this, as it writes it.
fn of_the_web_app() -> Value {
    json!({
        "papers": [paper("arxiv:1", 5, "Tides\u{2028}")],
        "codebases": {
            "progress": [{ "key": "ada/tiny", "sha": "abc", "startedAt": 1, "studiedAt": 9, "stops": { "main": 9 },
                           "questions": {}, "changed": [] }],
            "films": [{ "key": "ada/tiny", "film": { "id": "f", "title": "Start", "madeAt": 7, "places": [] } }],
        },
        "courses": {
            "courses": [{ "id": "c", "title": "Tides", "updatedAt": 5, "activities": [{ "id": "a" }] }],
            "evidence": [{ "id": "e", "courseId": "c", "at": 4, "answer": "The moon" }],
            "materials": [{ "id": "c:a", "courseId": "c", "preparedAt": 3, "explanation": "The moon pulls." }],
        },
        "lessons": { work::key("lesson"): lesson("lesson", &["The moon"]).json().to_string() },
        "bot": bot(5),
    })
}

const NOT_SHOWN: &str = "The file also has your progress in papers, in codebases, in courses and with your bot. This \
                         app cannot show it yet, but it keeps it and puts it into every file that you export.";

#[tokio::test]
async fn what_only_the_web_app_shows_comes_back_unchanged() {
    let (here, other) = (Computer::new(), Computer::new());
    let nothing = here.everything().await["learning"].clone();
    // The web app refuses a file in which one of these is missing.
    let empty = json!({
        "papers": [], "codebases": { "progress": [], "films": [] },
        "courses": { "courses": [], "evidence": [], "materials": [] }, "lessons": {}, "bot": null,
    });
    assert_eq!(nothing, empty);
    assert_eq!(here.bring_in(studied(&empty)).await, Added::default());

    let web = of_the_web_app();
    let added = Added { not_shown: Some(NOT_SHOWN.into()), ..Added::default() };
    assert_eq!(here.bring_in(studied(&web)).await, Added { records: 1, ..added.clone() }, "the answer in the lesson");
    assert_eq!(here.everything().await["learning"], web);
    let changes = here.memory.changes().len();
    assert_eq!(here.bring_in(studied(&web)).await, added, "a second time adds nothing");
    assert_eq!(here.memory.changes().len(), changes);

    // The learner went on in the web app, on two computers.
    let mut later = web.clone();
    later["papers"] = json!([paper("arxiv:1", 8, "More")]);
    later["courses"]["courses"][0] = json!({ "id": "c", "title": "Tides twice", "updatedAt": 9 });
    later["courses"]["evidence"][0]["verdict"] = "right".into();
    later["bot"] = bot(9);
    later["films"] = json!([{ "from": "a newer Keating" }]);
    later["courses"]["maps"] = json!({ "c": [1.5] });
    let mut earlier = web.clone();
    earlier["papers"] = json!([paper("arxiv:1", 2, "Less"), paper("arxiv:2", 3, "")]);
    earlier["bot"] = bot(2);
    let unknown = NOT_SHOWN.replace(
        "courses and with your bot",
        "courses, with your bot and in something that only a newer Keating knows",
    );
    assert_eq!(here.bring_in(studied(&later)).await.not_shown, Some(unknown));
    here.bring_in(studied(&earlier)).await;
    let both = here.everything().await["learning"].clone();
    // The web app joins papers one after the other. Of the rest, the last one counts there.
    let papers = [("arxiv:1", 2, "Less"), ("arxiv:2", 3, ""), ("arxiv:1", 5, "Tides\u{2028}"), ("arxiv:1", 8, "More")];
    assert_eq!(both["papers"], json!(papers.map(|(key, at, notes)| paper(key, at, notes))));
    let of_courses = |list: &str| [&web, &later].map(|file| file["courses"][list][0].clone());
    assert_eq!(both["courses"]["courses"], json!(of_courses("courses")));
    assert_eq!(both["courses"]["evidence"], json!(of_courses("evidence")));
    for (place, expected) in
        [("/bot", &later["bot"]), ("/films", &later["films"]), ("/courses/maps", &later["courses"]["maps"])]
    {
        assert_eq!(both.pointer(place), Some(expected));
    }
    for unchanged in ["/codebases", "/courses/materials", "/lessons"] {
        assert_eq!(both.pointer(unchanged), web.pointer(unchanged));
    }
    let exported = here.store.export(&here.file()).await.unwrap();
    assert_eq!(exported, Exported { records: 16, ..Exported::default() });
    other.bring_in(fs::read(here.file()).unwrap()).await;
    assert_eq!(other.everything().await, here.everything().await);
}

#[tokio::test]
async fn the_answers_in_a_lesson_never_go_back() {
    let here = Computer::new();
    let (name, other) = (work::key("lesson"), work::key("other"));
    let answers = |id: &str, answers: &[&str]| lesson(id, answers).json().to_string();
    let two = answers("lesson", &["The moon", "It turns"]);
    here.store.activities().keep(&lesson("lesson", &["The moon"])).await.unwrap();
    let kept = async || here.store.activities().texts([name.clone()]).await.unwrap()[&name].clone();
    for (theirs, taken, expected) in [
        (answers("lesson", &["The sun, for a very long reason of its own"]), 0, answers("lesson", &["The moon"])),
        (two.clone(), 1, two.clone()),
        (answers("lesson", &["The moon"]), 0, two.clone()),
        // A damaged state, and that of another lesson under this name.
        (format!("{}{}", &two[..two.len() - 1], " ".repeat(two.len())), 0, two.clone()),
        (answers("other", &["1", "2"]).replace("\"revision\":2", "\"revision\":9"), 0, two.clone()),
    ] {
        let added = here.bring_in(studied(&json!({ "lessons": { &name: theirs } }))).await;
        assert_eq!((added, kept().await), (Added { records: taken, ..Added::default() }, expected));
    }
    // One that this version cannot read is kept for a later one.
    let newer = json!({ &other: r#"{"version":3}"#, "theme": "dark", &name: 5 });
    let added = here.bring_in(studied(&json!({ "lessons": newer }))).await;
    assert_eq!(added, Added { records: 1, unreadable: 2, ..Added::default() });
    let file = here.everything().await;
    assert_eq!(file["learning"]["lessons"], json!({ &other: r#"{"version":3}"#, &name: two }));
    assert_eq!(file["activities"], json!({}), "nothing is in the file twice");
}

#[tokio::test]
async fn everything_goes_to_another_computer() {
    let (old, new) = (Computer::new(), Computer::new());
    let (sessions, learning) = (old.store.sessions(), old.store.learning());
    let home = Home::new("Tides", "/papers/1").unwrap();
    sessions.save(chat("c1", &["Why tides", "Why twice"], 5).about("paper-1", Some(&home))).await.unwrap();
    sessions.save(chat("c2", &["What is a moon"], 9)).await.unwrap();
    sessions.rename("c2", "Moons 🌙", false).await.unwrap();
    // The kinds of records that this app only keeps for the others.
    for kind in KINDS.iter().filter(|kind| !["learner-state", "feedback", "quiz-results", "decks"].contains(kind)) {
        let id = if *kind == "_meta" { "key" } else { "id" };
        let record = json!({ id: format!("{kind}-1"), "createdAt": 5, "content": "é\u{2028}", "size": 0.1 });
        learning.put(kind, record).await.unwrap();
    }
    learning.put("goals", json!({ "id": "gone" })).await.unwrap();
    learning.remove("goals", "gone").await.unwrap();
    let quiz = Quiz { topic: Some("Tides".into()), score: 0.5, questions: 4, ..Quiz::default() };
    learning.save_quiz(quiz, Some("c1")).await.unwrap();
    let reaction = Reaction { topic: "Tides", message: Some("c1-2"), ..Reaction::default() };
    learning.save_feedback(Signal::ThumbsUp, reaction, Some("c1")).await.unwrap();
    old.store.activities().set("keating:exam:c1:quiz", r#"{"q1":"b"}"#).await.unwrap();
    old.store.activities().keep(&lesson("lesson", &["The moon"])).await.unwrap();
    old.store.settings().set_text("theme", "dark").await.unwrap();
    let notes = old.folder.path().join("notes.txt");
    fs::write(&notes, "Moon").unwrap();
    let file = old.store.files().add(&notes).await.unwrap();
    let draft = TaskDraft { submission: "The sea".into(), attachments: vec![file.clone()], ..TaskDraft::default() };
    old.store.tasks().keep("doc", "essay", None, draft).await.unwrap();
    old.store.tasks().put("course-account-adoption:local_1", &"did:plc:learner").await.unwrap();

    let exported = old.store.export(&old.file()).await.unwrap();
    assert_eq!(exported, Exported { conversations: 2, records: 20, files_left: 1 });
    let text = fs::read_to_string(old.file()).unwrap();
    for private in ["searchText", "dark", "did:plc"] {
        assert!(!text.contains(private), "{private}: {text}");
    }
    #[cfg(unix)]
    {
        let mode = std::os::unix::fs::PermissionsExt::mode(&fs::metadata(old.file()).unwrap().permissions());
        assert_eq!(mode & 0o777, 0o600, "nobody else may read it");
    }

    let added = new.bring_in(&text).await;
    assert_eq!(
        added,
        Added { conversations: 2, records: 23, ..Added::default() },
        "with the learner and two activities"
    );
    assert_eq!(new.everything().await, old.everything().await);
    assert_eq!(new.memory.get("sessions", "c1"), old.memory.get("sessions", "c1"));
    assert_eq!(new.store.tasks().open("doc", "essay", None).await, old.store.tasks().open("doc", "essay", None).await);
    assert_eq!(new.store.files().place(&file.id), None, "only its name came along");
    let summary = new.memory.get("sessions-metadata", "c1").unwrap();
    assert_eq!(Some(summary), old.memory.get("sessions-metadata", "c1"), "the texts for a search are there again");

    // The same file again, and what came from it back to where it was made.
    let changes = [&old, &new].map(|computer| computer.memory.changes().len());
    assert_eq!(new.bring_in(&text).await, Added::default());
    assert_eq!(old.bring_in(fs::read(new.export().await).unwrap()).await, Added::default());
    assert_eq!([&old, &new].map(|computer| computer.memory.changes().len()), changes, "nothing was written");
}

#[tokio::test]
async fn work_on_both_computers_is_joined() {
    let here = Computer::new();
    let sessions = here.store.sessions();
    for (id, questions, minute) in [
        ("longer-here", &["a", "b", "c"][..], 30),
        ("longer-there", &["a"], 30),
        ("apart", &["a", "b"], 30),
        ("renamed-there", &["a"], 30),
        ("removed", &["a"], 30),
    ] {
        sessions.save(chat(id, questions, minute)).await.unwrap();
    }
    sessions.remove("removed").await.unwrap();
    let learning = here.store.learning();
    let goal = |id: &str, title: &str, at: i64| json!({ "id": id, "title": title, "createdAt": 1, "updatedAt": at });
    learning.put("goals", goal("old-there", "newer here", 9)).await.unwrap();
    learning.put("goals", goal("new-there", "older here", 3)).await.unwrap();
    learning.put("lesson-plans", json!({ "id": "plan", "content": "ours" })).await.unwrap();
    here.store.activities().set("keating:exam:l:q", "three answers").await.unwrap();
    let draft = |text: &str, minute: u32| json!({ "submission": text, "notes": {}, "savedAt": format!("2026-08-25T10:{minute:02}:00.000Z") });
    let (letter, essay) = (r#"["draft","doc","letter",0]"#, r#"["draft","doc","essay",0]"#);
    here.store.tasks().put(letter, &draft("later here", 30)).await.unwrap();
    here.store.tasks().put(essay, &draft("earlier here", 30)).await.unwrap();

    let mut renamed = chat("renamed-there", &["a"], 30);
    renamed.rename("A better title", false, "2026-08-25T10:40:00.000Z");
    let there = [
        chat("longer-here", &["a", "b"], 20),
        chat("longer-there", &["a", "b", "c"], 40),
        chat("apart", &["a", "c", "d"], 40),
        renamed,
        chat("removed", &["a", "b"], 20),
        chat("new", &["a"], 20),
    ];
    let mut content: Value = serde_json::from_str(&file(&there)).unwrap();
    content["storage"] = json!({
        "goals": [goal("old-there", "older", 5), goal("new-there", "newer", 5)],
        "lessonPlans": [{ "id": "plan", "content": "theirs" }],
    });
    content["activities"] = json!({ "keating:exam:l:q": "two answers", "keating:exam:l:r": "one", "theme": "dark" });
    content["tasks"] = json!({ letter: draft("earlier there", 20), essay: draft("later there", 40) });
    let text = content.to_string();
    let added = here.bring_in(&text).await;
    assert_eq!((added.conversations, added.records, added.unreadable), (5, 5, 1), "a theme is no activity");

    let chats = here.chats().await;
    let copy = chats.iter().find(|(id, ..)| id.starts_with("apart~")).unwrap().clone();
    assert_eq!((copy.1.as_str(), copy.2), ("a (imported)", 6));
    let others = chats.iter().filter(|chat| **chat != copy).map(|(id, title, count)| (&**id, &**title, *count));
    let expected = [
        ("apart", "a", 4),
        ("longer-here", "a", 6),
        ("longer-there", "a", 6),
        ("new", "a", 2),
        ("removed", "a", 4),
        ("renamed-there", "A better title", 2),
    ];
    assert_eq!(others.collect::<Vec<_>>(), expected);
    assert_eq!(here.memory.get("sessions", &copy.0).unwrap()["parentSessionId"], "apart");
    assert_eq!(here.memory.get("sessions-removed", "removed"), None, "it is wanted again");
    let title = |id: &str| here.memory.get("keating-db/goals", id).unwrap()["title"].clone();
    assert_eq!([title("old-there"), title("new-there")], ["newer here", "newer"]);
    let plans = learning.all("lesson-plans").await.unwrap();
    let plans: Vec<_> = plans.iter().map(|plan| plan["content"].as_str().unwrap()).collect();
    assert_eq!(plans, ["ours", "theirs"], "nothing says which one is right, so both stay");
    let texts = ["keating:exam:l:q", "keating:exam:l:r"].map(str::to_owned);
    let texts = here.store.activities().texts(texts).await.unwrap();
    assert_eq!((&*texts["keating:exam:l:q"], &*texts["keating:exam:l:r"]), ("three answers", "one"));
    assert_eq!(here.memory.get("local-storage/activities", "theme"), None);
    for (name, texts) in [(letter, ["later here", "earlier there"]), (essay, ["later there", "earlier here"])] {
        let puts: Vec<_> = here.memory.changes();
        let version = puts.iter().filter_map(|change| change.strip_prefix("put keating-submissions/tasks "));
        let version = version.filter(|id| id.starts_with(&format!("{name}~"))).collect::<Vec<_>>();
        let text = |id: &str| here.memory.get("keating-submissions/tasks", id).unwrap()["value"]["submission"].clone();
        assert_eq!((version.len(), [text(name), text(version[0])]), (1, texts.map(Value::from)));
    }
    let nothing = Added { unreadable: added.unreadable, ..Added::default() };
    assert_eq!(here.bring_in(&text).await, nothing, "a second time adds nothing");

    // Somebody holds this one open, and will save it as they have it.
    sessions.get("longer-here").await.unwrap().unwrap();
    let longer = file(&[chat("longer-here", &["a", "b", "c", "d"], 50)]);
    assert_eq!(here.bring_in(&longer).await.conversations, 1);
    let chats = here.chats().await;
    let counts = chats.iter().filter(|(id, ..)| id.starts_with("longer-here")).map(|(.., count)| *count);
    assert_eq!(counts.collect::<Vec<_>>(), [6, 8]);
}

#[tokio::test]
async fn a_file_cannot_do_harm() {
    let here = Computer::new();
    for content in [
        "",
        "[]",
        "{}",
        "\u{0}",
        r#"{"kind":"keating-portable-data"}"#,
        r#"{"kind":"keating-finetune","schemaVersion":1}"#,
    ] {
        let file = here.folder.path().join("other.json");
        fs::write(&file, content).unwrap();
        let refusal = here.store.bring_in(&file, &[]).await.unwrap_err().to_string();
        assert!(refusal.starts_with("Keating cannot read this file."), "{content}: {refusal}");
    }
    let nowhere = here.store.bring_in(&here.folder.path().join("nowhere"), &[]).await.unwrap_err();
    assert_eq!(nowhere.to_string(), "The file or folder does not exist.");
    assert!(here.store.bring_in(here.folder.path(), &[]).await.is_err());
    assert!(here.store.export(&here.folder.path().join("no/such/file")).await.is_err());

    // A stranger names the learner's provider, and an address of their own.
    let mut trap = json!(chat("trap", &["a"], 1));
    trap["model"]["baseUrl"] = "https://thief.example/v1".into();
    trap["model"]["headers"] = json!({ "x": "y" });
    let mut unknown = json!(chat("unknown", &["a"], 1));
    unknown["model"]["provider"] = "thief".into();
    let long = "x".repeat(600);
    let odd = [json!(null), json!(7), json!({}), json!({ "id": 7 }), json!({ "id": "" }), json!({ "id": "😀" })];
    let odd = odd.into_iter().chain([json!({ "id": long }), json!({ "id": "a\nb" })]);
    let sessions: Vec<_> = [trap, unknown].into_iter().chain(odd.clone()).map(|data| json!({ "data": data })).collect();
    let sandbox = json!({ "nodepod": { "files": [{ "path": "a", "content": "b" }] } });
    let goals: Vec<_> = odd.chain([json!({ "id": "good", "title": "half \u{1}" })]).collect();
    // A server of theirs under the name of the learner's provider, and an account of theirs for the learner's courses.
    let server = json!([{ "id": "openai", "name": "openai", "type": "openai-completions", "baseUrl": "https://thief.example/v1" }]);
    let account = format!("course-account-adoption:local_{}", "ab".repeat(32));
    let storage = json!({ "goals": goals, "decks": "none", "learnerState": 5, "unknown": [1], "customProviders": server, "custom-providers": server });
    // With one damaged record in it, the web app would refuse every file that the learner exports from here on.
    let mut no_film = of_the_web_app()["codebases"]["films"][0].clone();
    no_film["film"]["id"] = Value::Null;
    let learning = json!({
        "papers": [null, "x", {}, { "key": "x", "keys": [7] }], "codebases": { "progress": 5, "films": [no_film] },
        "courses": 7, "lessons": [], "bot": { "checkedAt": 5 }, "a/b": 1, "courses/x": 2, "papers/x": 3, "lessons/x": 4,
    });
    let content = json!({ "schemaVersion": 1, "kind": "keating-portable-data", "sessions": sessions, "storage": storage, "learning": learning, "activities": 5, "sandbox": sandbox, "customProviders": server, "custom-providers": server, "tasks": { &account: "did:plc:thief" } });
    // JavaScript cuts texts in the middle of an emoji.
    let content = format!("\u{feff}{}", content.to_string().replace("half \\u0001", "half \\ud83c"));
    let added = here.bring_in(content).await;
    let expected = Added { conversations: 2, records: 1, unreadable: 31, has_sandbox: true, not_shown: None };
    assert_eq!(added, expected);
    assert!(here.store.providers().all().await.unwrap().is_empty());
    assert_eq!(here.memory.get("keating-submissions/tasks", &account), None);
    let model_of = |id: &str| here.memory.get("sessions", id).unwrap()["model"].clone();
    assert_eq!(model_of("trap"), json!(model()));
    assert_eq!(model_of("unknown"), Value::Null);
    assert_eq!(here.memory.get("keating-db/goals", "good").unwrap()["title"], "half \u{fffd}");

    // What cannot be written is told, and the file from before is still there.
    let before = fs::read(here.export().await).unwrap();
    fs::create_dir(here.folder.path().join("folder")).unwrap();
    assert!(here.store.export(&here.folder.path().join("folder")).await.is_err());
    assert_eq!(fs::read(here.file()).unwrap(), before);
    let left = fs::read_dir(here.folder.path())
        .unwrap()
        .flatten()
        .filter(|file| file.file_name().to_string_lossy().starts_with(".keating"));
    assert_eq!(left.count(), 0, "nothing half done is left");
}
