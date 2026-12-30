//! Tasks that lessons gave, found again without the chat.

use std::sync::Arc;

use keating_contracts::{
    activity::{Deed, TaskWork, Work, keep},
    learning::homework::{Assignment, PRESENTATIONS, Status},
    message::Message,
    model::{Model, ThinkingLevel},
    openui::{Reply, Scope},
    session::Session,
    time,
};
use keating_store::{Store, fake::Memory};
use serde_json::{Value, json};

const NOW: i64 = 1_787_616_000_000;
const HOUR: i64 = 3_600_000;
const TASK: &str = "Try it yourself.\n\n```openui lifecycle=resumable id=home\nroot = LearningSurface([task], \"Tides\")\n\
                    task = Assignment(\"watch\", \"Watch the water\", \"**Look** at a harbour twice.\", \
                    [], \"workspace\", 20, [{id: \"noon\", title: \"Go at noon\"}])\n```\n";

/// The lesson as the tutor's side keeps it.
fn lesson(messages: Vec<Value>) -> Session {
    let model = Model::new(Default::default());
    let mut session = Session::new("s1", &time::format(NOW).unwrap(), &model, ThinkingLevel::default());
    let messages = messages.into_iter().map(|message| serde_json::from_value::<Message>(message).unwrap()).collect();
    session.update(messages, &model, ThinkingLevel::default(), &time::format(NOW).unwrap());
    session.rename("Tides", false, &time::format(NOW).unwrap());
    session
}

fn said(text: &str, at: i64) -> Value {
    json!({ "role": "assistant", "content": [{ "type": "text", "text": text }], "timestamp": at })
}

async fn only(store: &Store) -> Assignment {
    let mut all = store.homework(|wall| wall).await.unwrap();
    assert_eq!(all.len(), 1);
    all.remove(0)
}

#[tokio::test]
async fn a_task_is_found_again_from_the_day_it_was_given_to_the_answer_of_the_tutor() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    memory.set_time(NOW);
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let question = json!({ "role": "user", "content": "Tides?", "timestamp": NOW - 2 });
    let messages = vec![question.clone(), said(TASK, NOW - 1)];
    store.sessions().save(lesson(messages.clone())).await.unwrap();
    assert!(store.homework(|wall| wall).await.unwrap().is_empty());

    let mut reply = Reply::new(Scope::reply("s1", 1, Some(NOW - 1)), time::format(NOW - 1).unwrap(), |wall| wall);
    reply.push(TASK);
    reply.finish();
    let document = reply.documents().next().unwrap().clone();
    store.learning().present(&document, "s1").await.unwrap();
    memory.set_time(NOW + HOUR);
    store.learning().present(&document, "s1").await.unwrap();
    let task = only(&store).await;
    assert_eq!((task.status, task.presented_at, &*task.ask), (Status::NotStarted, NOW, "Look at a harbour twice."));
    assert_eq!(task.session_title.as_deref(), Some("Tides"));

    assert_eq!(task.task.items.as_ref().unwrap()[0].title, "Go at noon");

    // Records of older versions do not have the document, so it is read where the tutor wrote it.
    let mut record = store.learning().all(PRESENTATIONS).await.unwrap().remove(0);
    record.as_object_mut().unwrap().shift_remove("document");
    store.learning().put(PRESENTATIONS, record).await.unwrap();
    assert_eq!(only(&store).await.task, task.task);

    // Notes and words that were not handed in.
    let draft = json!({ "submission": "At noon it was high", "notes": {}, "savedAt": time::format(NOW + 5).unwrap() });
    let name = keep::task_draft_key(&document.id, "watch", None);
    store.tasks().put(&name, &draft).await.unwrap();
    let task = only(&store).await;
    assert_eq!((task.status, task.draft.unwrap().submission.as_str()), (Status::InProgress, "At noon it was high"));

    let work = TaskWork { submission: "High at noon, low at six".into(), attachments: None, round: None };
    let later = time::format(NOW + HOUR).unwrap();
    let after = Work::new(document.clone()).after("watch", &Deed::SubmitTask(work), &later, None).unwrap();
    store.learning().take(&document, &after.receipts()[0], Some(&after), Some("s1")).await.unwrap();
    assert_eq!(only(&store).await.status, Status::Submitted);
    let answer = said("Well seen. Why six hours?", NOW + HOUR + 1);
    store.sessions().save(lesson([messages, vec![answer]].concat())).await.unwrap();
    let task = only(&store).await;
    assert_eq!((task.status, &*task.feedback.unwrap().text), (Status::FeedbackReceived, "Well seen. Why six hours?"));

    // What belongs to a lesson that the learner removed is not asked for any more.
    store.sessions().remove("s1").await.unwrap();
    assert!(store.homework(|wall| wall).await.unwrap().is_empty());
}

#[tokio::test]
async fn deleting_a_lesson_keeps_homework_but_takes_its_text_out_of_exports() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    store.ready().await.unwrap();
    let at = time::format(NOW).unwrap();
    let model = Model::new(Default::default());
    for (id, title) in [("s1", "Private notes"), ("s10", "Other notes")] {
        let notes = format!(
            "```openui id=notes lifecycle=resumable\nroot = LearningSurface([a], \"Tides\")\n\
             a = SharedNotes(\"n\", \"{title}\")\n```\n"
        );
        let mut chat = Session::new(id, &at, &model, ThinkingLevel::default());
        let mut messages = Vec::new();
        for (index, text) in [notes.as_str()].into_iter().chain((id == "s1").then_some(TASK)).enumerate() {
            messages.push(serde_json::from_value(said(text, NOW)).unwrap());
            let mut reply = Reply::new(Scope::reply(id, index, Some(NOW)), at.clone(), |wall| wall);
            reply.push(text);
            reply.finish();
            let document = reply.documents().next().unwrap().clone();
            store.learning().present(&document, id).await.unwrap();
            store.activities().keep(&Work::new(document)).await.unwrap();
        }
        chat.update(messages, &model, ThinkingLevel::default(), &at);
        store.sessions().save(chat).await.unwrap();
    }

    store.sessions().remove("s1").await.unwrap();
    let file = folder.path().join("after.json");
    store.export(&file).await.unwrap();
    let saved: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
    for section in [&saved["storage"]["openuiPresentations"], &saved["learning"]["lessons"]] {
        let text = section.to_string();
        assert!(!text.contains("Private notes"));
        assert!(text.contains("Other notes"));
        assert!(text.contains("Watch the water"));
    }
}

#[tokio::test]
async fn deleting_a_chat_also_takes_hidden_replies_but_keeps_branches_and_shared_work() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let chat = lesson(vec![said("The first answer.", NOW)]);
    store.sessions().save(chat.clone()).await.unwrap();
    for (id, generated, hidden) in [("copy", true, true), ("chosen", true, false), ("branch", false, false)] {
        let mut other = json!(chat);
        other["id"] = id.into();
        other["parentSessionId"] = "s1".into();
        other["generatedAlternative"] = generated.into();
        other["hiddenAlternative"] = hidden.into();
        store.sessions().save(serde_json::from_value(other).unwrap()).await.unwrap();
    }
    for (id, session, document, component) in [
        ("a", "copy", "private", "quiz"),
        ("b", "s1", "both", "quiz"),
        ("c", "branch", "both", "quiz"),
        ("d", "s1", "plan", "study-plan"),
        ("e", "s1", "plan", "notes"),
    ] {
        let record = json!({"id": id, "sessionId": session, "documentId": document, "component": component});
        store.learning().put(PRESENTATIONS, record).await.unwrap();
    }
    let gone = [
        "keating:claim-checks:v1:copy",
        "keating:learning-evidence:v1:s1",
        "keating:openui-simulation:v1:private:node",
    ];
    let kept = [
        "keating:learning-evidence:v1:s10",
        "keating:openui-simulation:v1:private2:node",
        "keating:openui-state:v1:both",
    ];
    let names = gone.into_iter().chain(kept).map(str::to_owned);
    store.activities().set_all(names.clone().map(|key| (key, "Text".into()))).await.unwrap();
    let journal = "openui-action-journal:v1:private";
    store.learning().put("_meta", json!({"key": journal, "journal": {"document": "Private quiz"}})).await.unwrap();
    let record = json!({"id": "answer", "sessionId": "s1", "answer": "Twice a day"});
    store.learning().put("question-checks", record.clone()).await.unwrap();
    store.learning().put("turn-judgements", json!({"id": "j", "sessionId": "copy"})).await.unwrap();
    store.sessions().remove("s1").await.unwrap();
    store.close().await.unwrap();

    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    for id in ["s1", "copy"] {
        assert!(store.sessions().read(id).await.unwrap().is_none());
    }
    for id in ["branch", "chosen"] {
        assert!(store.sessions().read(id).await.unwrap().is_some());
    }
    let records = store.learning().all(PRESENTATIONS).await.unwrap();
    assert_eq!(records.iter().map(|row| &row["id"]).collect::<Vec<_>>(), ["c", "d", "e"]);
    assert!(store.learning().get("_meta", journal).await.unwrap().is_none());
    assert!(store.learning().get("turn-judgements", "j").await.unwrap().is_none());
    assert_eq!(store.learning().get("question-checks", "answer").await.unwrap(), Some(record));
    let texts = store.activities().texts(names).await.unwrap();
    assert_eq!(texts.len(), kept.len());
    assert!(kept.iter().all(|key| texts.contains_key(*key)));
}

#[tokio::test]
async fn a_failed_write_retries_the_chat_and_its_lesson_together() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    store.sessions().save(lesson(vec![said("An answer.", NOW)])).await.unwrap();
    let key = "keating:learning-references:v1:s1";
    store.activities().set(key, "A private passage.").await.unwrap();
    // If an old entry cannot be read, the chat must still be available for another try.
    let legacy = "keating:openui-shared-actions:v1:old";
    memory.set("local-storage/activities", legacy, json!("unreadable entry"));
    assert!(store.sessions().remove("s1").await.is_err());
    assert_eq!(store.sessions().list().borrow().len(), 1);
    assert!(store.sessions().read("s1").await.unwrap().is_some());
    store.activities().remove(legacy).await.unwrap();
    let full = keating_core::failure::told("The disk is full.");
    memory.refuse(Some(full.clone()));
    assert_eq!(store.sessions().remove("s1").await, Err(full));
    assert!(memory.get("sessions", "s1").is_some());
    assert!(memory.get("local-storage/activities", key).unwrap()["text"].is_string());
    memory.refuse(None);
    store.close().await.unwrap();
    assert!(memory.get("sessions", "s1").is_none());
    assert!(memory.get("local-storage/activities", key).unwrap()["text"].is_null());
}

#[tokio::test]
async fn a_plan_is_found_as_the_learner_and_the_tutor_left_it() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    store.ready().await.unwrap();
    let text = "Here is a way.\n\n```openui lifecycle=resumable id=way\nroot = LearningSurface([plan], \"Limits\")\n\
                plan = StudyPlan(\"limits\", \"Limits\", [{id: \"a\", title: \"Intuition\"}, \
                {id: \"b\", title: \"Definition\"}], \"resumable\")\n```\n";
    let messages = vec![said(text, NOW - 2), said(text, NOW - 1)];
    store.sessions().save(lesson(messages)).await.unwrap();
    for (index, at) in [(0, NOW - 2), (1, NOW - 1)] {
        let mut reply = Reply::new(Scope::reply("s1", index, Some(at)), time::format(at).unwrap(), |wall| wall);
        reply.push(text);
        reply.finish();
        let document = reply.documents().next().unwrap().clone();
        store.learning().present(&document, "s1").await.unwrap();
    }
    // It was written twice, and the last one counts.
    let plans = store.plans(|wall| wall).await.unwrap();
    assert_eq!((plans.len(), plans[0].progress()), (1, (0, 2)));
    let before = plans[0].work.clone();
    let deed = Deed::CompletePlanItem { item_id: "a".into(), completed: true };
    let after = before.after("limits", &deed, &time::format(NOW + HOUR).unwrap(), None).unwrap();
    store.learning().take(&before.document, &after.receipts()[0], Some(&after), Some("s1")).await.unwrap();
    let history = json!([{ "revision": 3, "previousRevision": 2, "op": "complete-item", "via": "accepted", "at": NOW,
        "summary": "Marked \"Intuition\" as done", "before": before.document.json(), "after": after.document.json() },
        { "revision": "?" }]);
    let name = format!("keating:plan-revision-history:v1:{}", before.document.id);
    store.activities().set(&name, &history.to_string()).await.unwrap();
    let plan = store.plans(|wall| wall).await.unwrap().remove(0);
    assert_eq!((plan.progress(), &*plan.next().unwrap().title), ((1, 2), "Definition"));
    assert_eq!((plan.changes.len(), plan.changes[0].was_agreed), (1, true));
}
