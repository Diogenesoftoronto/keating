//! Changes that the tutor makes in a learner's study plan: at once, or when the
//! learner agrees. The Rust version of `web/src/keating/plan-revisions.ts`, of
//! `plan-revision-history.ts` beside it, and of `applyPlanRevision` in
//! `packages/learner-contracts/src/judgement/plan-review.ts`.

use keating_contracts::{
    activity::{Work, work},
    document::{Document, Node},
    json,
    message::Role,
    openui::{Activity, Part, Reply, Scope, State},
    text::{cut, trim},
    time,
};
use keating_core::failure::Result;
use keating_store::Store;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::clock;

const MOST_CHILDREN: usize = 8;
const MOST_OUTCOMES: usize = 16;
/// How many changes of one plan are kept with the plan before and after them.
const MOST_ENTRIES: usize = 12;
const MOST_PROPOSALS: usize = 50;
const PROPOSALS: &str = "keating:plan-revision-proposals:v1";

/// One change of a plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Change {
    CompleteItem { item_id: String },
    InsertPrerequisite { before_item_id: String, item: Item },
    ExpandItem { item_id: String, children: Vec<Item> },
}

/// A new item of a plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outcomes: Vec<String>,
}

/// A change that waits for the learner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub document_id: String,
    pub base_revision: u64,
    /// The lesson in which the tutor proposed it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub change: Change,
    pub status: Status,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Pending,
    Accepted,
    Declined,
    /// The plan has changed in the meantime, and this no longer fits.
    Stale,
}

/// What became of a change.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// `is_saved` is false when the store could not write it yet. It keeps it and tries again.
    Applied {
        document_id: String,
        revision: u64,
        is_saved: bool,
    },
    Proposed(Proposal),
    NoPlan,
    DoesNotFit,
}

fn short(value: &Value, most: usize) -> Option<String> {
    let text = cut(trim(value.as_str()?), most);
    (!text.is_empty()).then(|| text.to_owned())
}

impl Item {
    fn read(value: &Value) -> Option<Self> {
        let outcomes = value["outcomes"].as_array().into_iter().flatten();
        Some(Self {
            id: short(&value["id"], 128)?,
            title: short(&value["title"], 512)?,
            detail: short(&value["detail"], 8192),
            outcomes: outcomes.filter_map(|outcome| short(outcome, 512)).take(MOST_OUTCOMES).collect(),
        })
    }

    fn json(&self) -> Value {
        let mut item = json!(self);
        item["status"] = "not_started".into();
        item
    }
}

impl Change {
    /// The change that a model describes with the arguments of its tool.
    pub fn read(arguments: &Value) -> Option<Self> {
        let item_id = short(&arguments["item_id"], 128)?;
        let items = arguments["items"].as_array().map_or(&[][..], Vec::as_slice);
        match arguments["change"].as_str()? {
            "complete-item" => Some(Self::CompleteItem { item_id }),
            "insert-prerequisite" => {
                Some(Self::InsertPrerequisite { before_item_id: item_id, item: Item::read(items.first()?)? })
            }
            "expand-item" => {
                let children = items.iter().map(Item::read).collect::<Option<Vec<_>>>()?;
                (1..=MOST_CHILDREN).contains(&children.len()).then_some(Self::ExpandItem { item_id, children })
            }
            _ => None,
        }
    }

    /// Its name, as the web app keeps it.
    pub fn name(&self) -> &'static str {
        match self {
            Self::CompleteItem { .. } => "complete-item",
            Self::InsertPrerequisite { .. } => "insert-prerequisite",
            Self::ExpandItem { .. } => "expand-item",
        }
    }

    fn target(&self) -> &str {
        match self {
            Self::CompleteItem { item_id } | Self::ExpandItem { item_id, .. } => item_id,
            Self::InsertPrerequisite { before_item_id, .. } => before_item_id,
        }
    }

    /// Makes the change in these items or in those inside them. False when the item is not there.
    fn make(&self, items: &mut Vec<Value>) -> bool {
        let Some(at) = items.iter().position(|item| item["id"] == self.target()) else {
            let mut inside = items.iter_mut().filter_map(|item| item.get_mut("children")?.as_array_mut());
            return inside.any(|children| self.make(children));
        };
        let item = &mut items[at];
        let list = |item: &Value, field: &str| item[field].as_array().cloned().unwrap_or_default();
        match self {
            Self::CompleteItem { .. } => item["status"] = "done".into(),
            Self::ExpandItem { children, .. } => {
                // The work moves to the new items, and this one is done when they are.
                item["status"] = "in_progress".into();
                let mut all = list(item, "children");
                all.extend(children.iter().map(Item::json));
                item["children"] = all.into();
            }
            Self::InsertPrerequisite { item: new, .. } => {
                let mut before = list(item, "dependsOn");
                let mut prerequisite = new.json();
                prerequisite["dependsOn"] = before.clone().into();
                before.push(new.id.as_str().into());
                item["dependsOn"] = before.into();
                if item["status"] != "done" {
                    item["status"] = "not_started".into();
                }
                items.insert(at, prerequisite);
            }
        }
        true
    }

    /// The plan with this change, as its next revision. Nothing when the plan
    /// has no such item, or would break a rule afterwards.
    fn applied(&self, document: &Document, now: &str) -> Option<Document> {
        let mut json = document.json().clone();
        let plans = json["nodes"].as_array_mut()?.iter_mut().filter(|node| node["type"] == "study-plan");
        let is_made = plans.filter_map(|plan| plan.get_mut("items")?.as_array_mut()).any(|items| self.make(items));
        json["revision"] = (document.revision + 1).into();
        // The clock can have been set back.
        let is_later = time::parse(now) >= time::parse(&document.updated_at);
        json["updatedAt"] = if is_later { now } else { &document.updated_at }.into();
        if is_made { Document::read(json) } else { None }
    }

    /// The items that it adds.
    pub fn items(&self) -> &[Item] {
        match self {
            Self::CompleteItem { .. } => &[],
            Self::InsertPrerequisite { item, .. } => std::slice::from_ref(item),
            Self::ExpandItem { children, .. } => children,
        }
    }

    /// The title of the item that it is about. `plan` is the plan before it.
    pub fn about<'a>(&'a self, plan: &'a Document) -> &'a str {
        let id = self.target();
        let plans =
            plan.nodes.iter().filter_map(|node| if let Node::StudyPlan(plan) = node { Some(plan) } else { None });
        plans.flat_map(|plan| plan.all_items()).find(|item| item.id == id).map_or(id, |item| &item.title)
    }

    /// What it did, for a list of changes. `plan` is the plan before it.
    fn summary(&self, plan: &Document) -> String {
        let title = self.about(plan);
        match self {
            Self::CompleteItem { .. } => format!("Marked \"{title}\" as done"),
            Self::InsertPrerequisite { item, .. } => format!("Added \"{}\" before \"{title}\"", item.title),
            Self::ExpandItem { children, .. } => format!("Split \"{title}\" into {} steps", children.len()),
        }
    }
}

/// Changes a plan, or proposes it to a learner who wants to be asked. `id` is
/// the name of the plan's document, or one that the tutor gave the plan or the
/// activity around it when it wrote them into this lesson.
pub async fn revise(store: &Store, session: &str, id: &str, change: Change) -> Result<Outcome> {
    let Some(plan) = find(store, Some(session), id).await? else { return Ok(Outcome::NoPlan) };
    let now = clock::now();
    let Some(next) = change.applied(&plan.document, &time::format(now).unwrap_or_default()) else {
        return Ok(Outcome::DoesNotFit);
    };
    let settings: Value = store.settings().get("keating_ui_settings").unwrap_or_default();
    if settings["planChanges"] != "approval" {
        let (document_id, revision) = (next.id.clone(), next.revision);
        let is_saved = keep(store, plan, next, &change, "autonomous", now).await?;
        return Ok(Outcome::Applied { document_id, revision, is_saved });
    }
    let proposal = Proposal {
        id: format!("plan-rev-{}", keating_store::new_id()),
        document_id: plan.document.id.clone(),
        base_revision: plan.document.revision,
        session_id: Some(session.to_owned()),
        change,
        status: Status::Pending,
        created_at: now,
    };
    let mut all = saved_proposals(store);
    all.push(json!(proposal));
    save_proposals(store, all).await?;
    Ok(Outcome::Proposed(proposal))
}

/// The name that the tutor gave an activity in the line that opens it. Keating calls the document
/// `openui-<place>-<name>`.
fn given_name(document: &str) -> Option<&str> {
    Some(document.strip_prefix("openui-")?.split_once('-')?.1)
}

/// The plan as the learner sees it now.
async fn find(store: &Store, session: Option<&str>, id: &str) -> Result<Option<Work>> {
    let is_it = |document: &Document| {
        let mut plans = document.nodes.iter().filter(|node| matches!(node, Node::StudyPlan(_)));
        let is_called_so = document.id == id || given_name(&document.id) == Some(id);
        plans.any(|plan| is_called_so || plan.id() == id)
    };
    let session = match session {
        Some(session) => store.sessions().get(session).await?,
        None => None,
    };
    let messages = session.iter().flat_map(|session| session.messages().iter().enumerate().rev());
    for (index, message) in messages.filter(|(_, message)| message.role() == Role::Assistant) {
        let scope = Scope::reply(session.as_ref().map_or("", |session| session.id()), index, message.timestamp());
        let written_at = message.timestamp().and_then(time::format).unwrap_or_default();
        for text in message.texts() {
            let mut reply = Reply::new(scope.clone(), &written_at, clock::local);
            reply.push(text);
            reply.finish();
            let activity = reply.parts().iter().rev().find_map(|part| match part {
                Part::Activity(activity @ Activity { state: State::Ready(document), .. }) => {
                    is_it(document).then_some(activity)
                }
                _ => None,
            });
            if let Some(activity) = activity {
                return store.activities().open(activity).await;
            }
        }
    }
    // It is from another lesson. The learner has worked with it, or the tutor would not know its name.
    let name = work::key(id);
    let texts = store.activities().texts([name.clone()]).await?;
    Ok(texts.get(&name).and_then(|text| Work::read(text)).filter(|work| is_it(&work.document)))
}

/// Keeps a changed plan with its history. Both are on the disk then, or none is.
/// False when they could not be written yet: the store keeps them and tries again.
async fn keep(store: &Store, mut plan: Work, next: Document, change: &Change, via: &str, now: i64) -> Result<bool> {
    let name = format!("keating:plan-revision-history:v1:{}", next.id);
    let texts = store.activities().texts([name.clone()]).await?;
    let entries = texts.get(&name).and_then(|text| json::parse(text).ok());
    let mut entries = entries.as_ref().and_then(Value::as_array).cloned().unwrap_or_default();
    entries.retain(|entry| entry["revision"].as_u64().is_some_and(|revision| revision < next.revision));
    entries.push(json!({
        "revision": next.revision,
        "previousRevision": plan.document.revision,
        "op": change.name(),
        "via": via,
        "summary": change.summary(&plan.document),
        "at": now,
        "before": plan.document.json(),
        "after": next.json(),
    }));
    entries.drain(..entries.len().saturating_sub(MOST_ENTRIES));
    plan.document = next.into();
    let texts = [(work::key(&plan.document.id), plan.json().to_string()), (name, Value::from(entries).to_string())];
    Ok(store.activities().set_all(texts).await.is_ok())
}

/// As they are saved: a newer version may have written some that this one cannot read.
fn saved_proposals(store: &Store) -> Vec<Value> {
    store.settings().get(PROPOSALS).unwrap_or_default()
}

async fn save_proposals(store: &Store, mut all: Vec<Value>) -> Result<()> {
    all.drain(..all.len().saturating_sub(MOST_PROPOSALS));
    store.settings().set(PROPOSALS, &all).await
}

/// A change that the tutor proposed, as it stands now.
pub fn proposal(store: &Store, id: &str) -> Option<Proposal> {
    let saved = saved_proposals(store).into_iter().find(|proposal| proposal["id"] == id)?;
    serde_json::from_value(saved).ok()
}

/// Every change that waits for the learner, the oldest first.
pub fn waiting(store: &Store) -> Vec<Proposal> {
    let saved = saved_proposals(store).into_iter().filter_map(|saved| serde_json::from_value(saved).ok());
    saved.filter(|proposal: &Proposal| proposal.status == Status::Pending).collect()
}

/// The learner agrees to a proposed change, or does not. A change that no
/// longer fits the plan is not forced into it, and becomes [`Status::Stale`].
/// Nothing when Keating does not know the proposal any more.
pub async fn settle(store: &Store, id: &str, agrees: bool) -> Result<Option<Status>> {
    let Some(proposal) = proposal(store, id) else { return Ok(None) };
    if proposal.status != Status::Pending {
        return Ok(Some(proposal.status));
    }
    let mut status = Status::Declined;
    if agrees {
        let plan = find(store, proposal.session_id.as_deref(), &proposal.document_id).await?;
        let now = clock::now();
        let next = plan.and_then(|plan| {
            let next = proposal.change.applied(&plan.document, &time::format(now).unwrap_or_default())?;
            Some((plan, next))
        });
        status = if next.is_some() { Status::Accepted } else { Status::Stale };
        if let Some((plan, next)) = next {
            keep(store, plan, next, &proposal.change, "accepted", now).await?;
        }
    }
    let mut all = saved_proposals(store);
    for saved in all.iter_mut().filter(|saved| saved["id"] == id) {
        saved["status"] = json!(status);
    }
    save_proposals(store, all).await?;
    Ok(Some(status))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use keating_contracts::activity::Deed;
    use keating_core::failure::told;
    use keating_store::fake::Memory;

    use super::*;

    const REPLY: &str = r#"Here is a way:

```openui id=way lifecycle=resumable
root = LearningSurface([limits], "Limits", "", "resumable")
limits = StudyPlan("limits", "Limits", [{id: "a", title: "Intuition"}, {id: "b", title: "Definition"}], "resumable")
```"#;

    fn done(plan: &Work) -> Vec<&str> {
        let Some(Node::StudyPlan(plan)) = plan.document.node("limits") else { panic!("no plan") };
        plan.all_items().filter(|item| item.is_done()).map(|item| item.id.as_str()).collect()
    }

    #[tokio::test]
    async fn a_plan_is_found_as_the_learner_left_it() {
        let (folder, memory) = (tempfile::tempdir().unwrap(), Arc::new(Memory::default()));
        let store = memory.store(folder.path());
        let lesson = json!({ "id": "lesson", "title": "Limits", "messages": [
            { "role": "user", "content": "How do I learn limits?", "timestamp": 1 },
            { "role": "assistant", "content": [{ "type": "text", "text": REPLY }], "timestamp": 2 },
        ] });
        store.sessions().save(serde_json::from_value(lesson).unwrap()).await.unwrap();

        // By the names that the tutor gave it. The learner has finished the first item.
        let plan = find(&store, Some("lesson"), "limits").await.unwrap().unwrap();
        assert_eq!(find(&store, Some("lesson"), "way").await.unwrap().unwrap().document.id, plan.document.id);
        assert!(find(&store, Some("lesson"), "ay").await.unwrap().is_none());
        let deed = Deed::CompletePlanItem { item_id: "a".to_owned(), completed: true };
        let plan = plan.after("limits", &deed, "2026-01-01T00:00:00.000Z", None).unwrap();
        store.activities().keep(&plan).await.unwrap();
        let change = Change::CompleteItem { item_id: "b".to_owned() };
        let outcome = revise(&store, "lesson", "limits", change).await.unwrap();
        let id = plan.document.id.clone();
        let revision = plan.document.revision + 1;
        assert_eq!(outcome, Outcome::Applied { document_id: id.clone(), revision, is_saved: true });

        // By the name of its document, from another lesson. What cannot be written now still counts.
        memory.refuse(Some(told("The disk is full.")));
        let change = Change::ExpandItem {
            item_id: "b".to_owned(),
            children: vec![Item::read(&json!({ "id": "c", "title": "Use it" })).unwrap()],
        };
        let outcome = revise(&store, "another", &id, change).await.unwrap();
        assert_eq!(outcome, Outcome::Applied { document_id: id.clone(), revision: revision + 1, is_saved: false });
        assert_eq!(done(&find(&store, Some("lesson"), &id).await.unwrap().unwrap()), ["a"]);
        assert!(find(&store, Some("another"), "limits").await.unwrap().is_none());
    }
}
