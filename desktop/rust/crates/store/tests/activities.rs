//! A learner works in the activities of a lesson, closes Keating and goes on.

use std::sync::Arc;

use keating_contracts::{
    activity::{Deed, Receipt, Work, work},
    document::{Document, Node},
    openui::{Activity, Part, Reply, Scope},
};
use keating_core::failure::told;
use keating_store::{Store, fake::Memory};
use serde_json::{Value, json};
use tempfile::TempDir;

const NOW: &str = "2026-08-25T10:00:00.000Z";
const PLAN: &str = "openui:lesson-plan";

struct Learner {
    folder: TempDir,
    memory: Arc<Memory>,
}

impl Learner {
    fn new() -> Self {
        Self { folder: tempfile::tempdir().unwrap(), memory: Arc::default() }
    }

    async fn start(&self) -> Store {
        let store = self.memory.store(self.folder.path());
        store.ready().await.unwrap();
        store
    }

    /// How often something was written whose store and name have this in them.
    fn writes(&self, part: &str) -> usize {
        self.memory.changes().iter().filter(|change| change.contains(part)).count()
    }
}

/// An activity with notes, in the third message of a conversation.
fn activity() -> Activity {
    let mut reply = Reply::new(Scope::reply("chat", 2, Some(1_787_616_000_000)), NOW, |local| local);
    reply.push("Write:\n```openui id=tides lifecycle=resumable\n");
    reply.push("root = LearningSurface([a], \"Tides\")\na = SharedNotes(\"n\", \"Notes\")\n```\n");
    reply.finish();
    let mut parts = reply.parts().iter();
    parts.find_map(|part| if let Part::Activity(found) = part { Some(found.clone()) } else { None }).unwrap()
}

/// The learner writes a note, and the tutor is to hear of it.
fn noted(work: &Work, words: &str) -> Work {
    let deed = Deed::UpdateNotes { value: words.to_owned() };
    work.after("n", &deed, NOW, Some(("chat", "Saved the notes."))).unwrap()
}

fn last(work: &Work) -> &Receipt {
    work.receipts().last().unwrap()
}

fn notes(work: &Work) -> &str {
    let Node::Notes(notes) = &work.document.nodes[0] else { panic!() };
    &notes.value
}

async fn plans(store: &Store) -> Vec<Value> {
    store.learning().all("lesson-plans").await.unwrap()
}

#[tokio::test]
async fn an_activity_goes_on_where_it_was_left() {
    let (learner, activity) = (Learner::new(), activity());
    let store = learner.start().await;
    let before = store.activities().open(&activity).await.unwrap().unwrap();
    assert_eq!((notes(&before), before.receipts().len()), ("", 0));
    let after = noted(&before, "The moon pulls.");
    store.learning().take(&before.document, last(&after), Some(&after), Some("chat")).await.unwrap();
    store.close().await.unwrap();

    let store = learner.start().await;
    let found = store.activities().open(&activity).await.unwrap().unwrap();
    assert_eq!(found, after);
    let plan = &plans(&store).await[0];
    assert_eq!(plan["id"], format!("{PLAN}:{}:projection", activity.header.id));
    assert_eq!(
        (&plan["content"], &plan["sessionId"]),
        (&json!("# Tides\n\n## Notes\n\nThe moon pulls."), &json!("chat"))
    );

    // The tutor has heard of it.
    let delivery = found.waiting().next().unwrap().0.id().to_owned();
    store.activities().keep(&found.delivered(&delivery, NOW).unwrap()).await.unwrap();
    let found = store.activities().open(&activity).await.unwrap().unwrap();
    assert_eq!((notes(&found), found.waiting().count()), ("The moon pulls.", 0));

    let (name, history) = (work::key(&activity.header.id), "keating:plan-revision-history:v1:plan".to_owned());
    store.activities().set_all([(name.clone(), "{}".into()), (history.clone(), "[]".into())]).await.unwrap();
    store.activities().remove(&name).await.unwrap();
    let texts = store.activities().texts([name, history.clone()]).await.unwrap();
    assert_eq!(texts, [(history, "[]".to_owned())].into());
    store.close().await.unwrap();
}

#[tokio::test]
async fn an_activity_is_found_under_its_older_names() {
    let (learner, activity) = (Learner::new(), activity());
    let store = learner.start().await;
    let old = activity.header.legacy_ids.last().unwrap();
    let mut document = store.activities().open(&activity).await.unwrap().unwrap().document.json().clone();
    document["id"] = old.as_str().into();
    let before = Work::new(Document::read(document).unwrap().into());
    store.activities().keep(&noted(&before, "Written long ago")).await.unwrap();
    let found = store.activities().open(&activity).await.unwrap().unwrap();
    assert_eq!((notes(&found), &found.document.id), ("Written long ago", &activity.header.id));
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_deed_and_its_records_are_saved_together_or_not_at_all() {
    let (learner, activity) = (Learner::new(), activity());
    let store = learner.start().await;
    let before = store.activities().open(&activity).await.unwrap().unwrap();
    let after = noted(&before, "The moon pulls.");
    let full = told("The disk is full.");
    learner.memory.refuse(Some(full.clone()));
    let taken = store.learning().take(&before.document, last(&after), Some(&after), None).await;
    assert_eq!(taken, Err(full));
    store.leave().await;

    // The computer stopped before there was space again.
    learner.memory.refuse(None);
    let store = learner.start().await;
    assert_eq!(store.activities().open(&activity).await.unwrap().unwrap(), before);
    assert!(plans(&store).await.is_empty());

    // This time there is space before Keating is closed.
    learner.memory.refuse(Some(told("The disk is full.")));
    store.learning().take(&before.document, last(&after), Some(&after), None).await.unwrap_err();
    learner.memory.refuse(None);
    store.close().await.unwrap();
    let store = learner.start().await;
    assert_eq!(store.activities().open(&activity).await.unwrap().unwrap(), after);
    assert_eq!(plans(&store).await.len(), 1);
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_deed_counts_once() {
    let (learner, activity) = (Learner::new(), activity());
    let store = learner.start().await;
    let before = store.activities().open(&activity).await.unwrap().unwrap();
    let after = noted(&before, "The moon pulls.");
    let take = async |store: &Store| store.learning().take(&before.document, last(&after), None, None).await.unwrap();
    tokio::join!(take(&store), take(&store));
    store.close().await.unwrap();
    let store = learner.start().await;
    take(&store).await;
    assert_eq!((learner.writes("lesson-plans"), learner.writes("_meta")), (1, 1));
    assert_eq!(learner.writes("local-storage"), 0, "an activity that is not kept leaves nothing but its records");
    store.close().await.unwrap();

    // The Electron app took it already. It has all deeds of a document in one place.
    let learner = Learner::new();
    let journal = json!({ "documentId": before.document.id, "receipts": [last(&after).json()] });
    let key = format!("openui-action-journal:v1:{}", before.document.id);
    learner.memory.set("keating-db/_meta", &key, json!({ "key": key, "journal": journal }));
    let store = learner.start().await;
    take(&store).await;
    assert!(plans(&store).await.is_empty() && learner.memory.changes().is_empty());
    store.close().await.unwrap();
}

#[tokio::test]
async fn a_deed_that_does_not_fit_changes_nothing() {
    let (learner, activity) = (Learner::new(), activity());
    let store = learner.start().await;
    let before = store.activities().open(&activity).await.unwrap().unwrap();
    let after = noted(&noted(&before, "One"), "Two");
    let refused = store.learning().take(&before.document, last(&after), Some(&after), None).await.unwrap_err();
    assert!(refused.to_string().contains("does not fit"));
    assert!(learner.memory.changes().is_empty());
    store.close().await.unwrap();
}
