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
    store.activities().set(&name, &draft.to_string()).await.unwrap();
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
