//! What a learner did in one document, as the web app keeps it in
//! `localStorage`: the document as it is now, a receipt for every deed, and the
//! deeds that the tutor still has to hear about. The Rust version of
//! `web/src/keating/openui/shared-actions.ts`.

use std::{fmt, sync::Arc};

use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::action::{Action, Deed};
use crate::{
    document::{Document, Node, Progress, citation::encoded},
    fields::{any_text, are_distinct, id, list, moment, one_of, record, whole, within},
    json,
    openui::{Activity, Header, State},
    time,
};

const MAX_RECEIPTS: usize = 1024;
/// Where versions before the shared documents kept notes and finished steps.
const OLD: &str = "keating:openui-state:v1:";
const NAME: &str = "keating:openui-shared-actions:v1:";

#[derive(Debug, Clone, PartialEq)]
pub struct Work {
    pub document: Arc<Document>,
    receipts: Vec<Receipt>,
    deliveries: Vec<Delivery>,
}

/// Proof that a deed was done and what became of the document.
#[derive(Debug, Clone, PartialEq)]
pub struct Receipt {
    json: Value,
    pub action: Action,
    pub state: ReceiptState,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReceiptState {
    Pending,
    Accepted,
    Completed,
    Rejected,
    Retryable,
}

/// A deed on its way to the tutor. It stays until the lesson has taken it, so
/// that no answer is lost when the app closes at the wrong moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Delivery(Value);

/// Why a deed was not done. Nothing has changed then, and the learner's work is still there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The answer is too long, or the activity has no such part, or is closed.
    DoesNotFit,
    /// The activity has more than a thousand answers.
    IsFull,
}

impl fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::DoesNotFit => {
                "This answer does not fit the activity as it is now. Your work is still here. Check it and try again."
            }
            Self::IsFull => {
                "This activity holds so many answers that it cannot take another one. Ask Keating for a new one."
            }
        })
    }
}

impl std::error::Error for Refusal {}

/// The name that the tutor gave to a lesson, out of the one of its document. Empty when they gave none.
fn given_name(document_id: &str) -> Option<&str> {
    let hash = document_id.strip_prefix("openui-")?;
    let after = hash.trim_start_matches(|letter: char| letter.is_ascii_digit() || letter.is_ascii_lowercase());
    (after.len() < hash.len()).then_some(after)
}

/// What a lesson asks and says, in whichever message it stands and whenever it was read.
fn content(document: &Value) -> String {
    let mut content = document.clone();
    for name in ["id", "createdAt", "updatedAt"] {
        content.as_object_mut().and_then(|fields| fields.shift_remove(name));
    }
    json::stable(&content)
}

/// Under which name the work in a document is kept.
pub fn key(document_id: &str) -> String {
    format!("{NAME}{}", encoded(document_id))
}

/// Saved work as this app keeps it, when the web app saved it in its short form.
/// Nothing for any other text, which stays as it is.
pub fn written_out(name: &str, text: &str) -> Option<String> {
    let saved = json::parse(text).ok().filter(|saved| name.starts_with(NAME) && saved["version"] == 2)?;
    in_full(&saved).map(|saved| json::text(&saved))
}

/// The web app has little room. In its version 2 it saves every document as what
/// differs from the lesson's current one, with a number for a node that is the
/// same as the one at that place there. This writes them all out, as version 1 did.
fn in_full(saved: &Value) -> Option<Value> {
    let current = saved["document"].as_object()?;
    let document = |short: &Value| {
        let mut whole = current.clone();
        whole.extend(short.as_object()?.iter().map(|(name, value)| (name.clone(), value.clone())));
        if let Some(nodes) = short.get("nodes") {
            let node = |node: &Value| match node.as_u64() {
                Some(place) => current.get("nodes")?.get(place as usize).cloned(),
                None => Some(node.clone()),
            };
            whole.insert("nodes".into(), nodes.as_array()?.iter().map(node).collect::<Option<Vec<_>>>()?.into());
        }
        for name in whole.shift_remove("without").iter().filter_map(Value::as_array).flatten() {
            whole.shift_remove(name.as_str()?);
        }
        Some(Value::from(whole))
    };
    let receipt = |receipt: &Value| {
        let action = Action::read(receipt["action"].clone())?;
        let mut whole = receipt.as_object()?.clone();
        whole.insert("schemaVersion".into(), 1.into());
        whole.insert("actionFingerprint".into(), action.fingerprint().into());
        if let Some(after) = whole.shift_remove("after") {
            whole.insert("result".into(), completed(&action, &document(&after)?));
        }
        Some(Value::from(whole))
    };
    let delivery = |delivery: &Value| {
        let mut whole = delivery.as_object()?.clone();
        let before = document(&whole.shift_remove("from")?)?;
        whole.insert("sourceDocument".into(), before);
        Some(Value::from(whole))
    };
    let receipts = saved["receipts"].as_array()?.iter().map(receipt).collect::<Option<Vec<_>>>()?;
    let deliveries = saved["deliveries"].as_array()?.iter().map(delivery).collect::<Option<Vec<_>>>()?;
    Some(json!({
        "version": 1,
        "document": current,
        "journal": journal(current.get("id")?, receipts),
        "deliveries": deliveries,
    }))
}

fn journal(document_id: &Value, receipts: Vec<Value>) -> Value {
    json!({
        "kind": "keating-ui-action-journal",
        "schemaVersion": 1,
        "documentId": document_id,
        "receipts": receipts,
    })
}

/// What a receipt says of a deed that was done.
fn completed(action: &Action, document: &Value) -> Value {
    json!({
        "schemaVersion": 1,
        "documentId": action.document_id,
        "sourceRevision": action.document_revision,
        "actionIdempotencyKey": action.key,
        "status": "completed",
        "documentLifecycle": document["lifecycle"],
        "resultingDocument": document,
    })
}

impl Work {
    /// Nothing done yet.
    pub fn new(document: Arc<Document>) -> Self {
        Self { document, receipts: vec![], deliveries: vec![] }
    }

    /// Goes on with an activity of a reply. `saved` looks up what is kept under
    /// a name: `work::key` for the names of the activity, and the older
    /// `keating:openui-state:v1:`. An activity that is not kept begins anew.
    ///
    /// Work that comes from an older place is newer than what is saved under
    /// `work::key(&work.document.id)`, so save it before anything else.
    pub fn open(activity: &Activity, saved: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let State::Ready(document) = &activity.state else { return None };
        if !activity.is_kept() {
            return Some(Self::new(document.clone()));
        }
        let Header { id, legacy_ids, revision, .. } = &activity.header;
        let is_new = saved(&key(&document.id)).is_none();
        let old = || {
            let mut names = std::iter::once(id).chain(legacy_ids);
            names.find_map(|name| {
                from_old_state(document, *revision, &activity.source, &saved(&format!("{OLD}{name}"))?)
            })
        };
        let old = if is_new && activity.is_program { old() } else { None };
        Some(old.unwrap_or_else(|| Self::resume(document.clone(), legacy_ids, saved)))
    }

    /// Goes on with the work in a document. `legacy_ids` are the names that it had before.
    ///
    /// Saved work counts when it is newer than the document in the message. With
    /// the same revision and other content, the tutor has written the activity
    /// anew, and the message wins.
    pub fn resume(document: Arc<Document>, legacy_ids: &[String], saved: impl Fn(&str) -> Option<String>) -> Self {
        let names = std::iter::once(&document.id).chain(legacy_ids);
        let found = names.filter_map(|name| {
            let work = Self::read(&saved(&key(name))?)?;
            if work.document.id == document.id {
                Some(work)
            } else {
                (work.document.id == *name).then(|| work.renamed(&document.id))?
            }
        });
        let is_newer = |work: &Self| {
            work.document.revision > document.revision
                || work.document.revision == document.revision
                    && json::stable(work.document.json()) == json::stable(document.json())
        };
        found.into_iter().find(is_newer).unwrap_or_else(|| Self::new(document.clone()))
    }

    /// Finds the work in a document when nothing is kept under any of its names. Until December 2026 the web app
    /// named a lesson that was just being written in a way that no later visit can work out again. `all` is the work
    /// that is kept, at least what went to this conversation, and `is_shown` tells for the name of a document whether
    /// a lesson with it is there. The work of that one belongs to it, not to another lesson that asks the same.
    pub fn stranded(document: &Document, session: &str, all: &[Self], is_shown: impl Fn(&str) -> bool) -> Option<Self> {
        let declared = given_name(&document.id)?;
        let is_of_lesson = |work: &&Self| {
            given_name(&work.document.id) == Some(declared) && work.sessions().any(|other| other == session)
        };
        let found: Vec<&Self> = all.iter().filter(is_of_lesson).collect();
        let begun = |work: &Self| work.receipts.first().map(|receipt| receipt.created_at.clone());
        let content = content(document.json());
        let lost = found.iter().filter(|work| {
            // The work and its copy under another name begin with the same deed. Then the lesson has it already.
            !is_shown(&work.document.id)
                && found.iter().filter(|other| begun(other) == begun(work)).count() == 1
                && work.deliveries.first().is_some_and(|first| self::content(&first.0["sourceDocument"]) == content)
        });
        let furthest =
            lost.reduce(|best, work| if work.document.revision > best.document.revision { work } else { best });
        furthest?.renamed(&document.id)
    }

    /// The conversations in which the learner did it.
    pub fn sessions(&self) -> impl Iterator<Item = &str> {
        self.deliveries.iter().map(Delivery::session_id)
    }

    pub fn read(saved: &str) -> Option<Self> {
        let mut saved = json::parse(saved).ok()?;
        if saved["version"] == 2 {
            saved = in_full(&saved)?;
        }
        if saved["version"] != 1 {
            return None;
        }
        let document = Document::read(saved["document"].clone())?;
        let receipts = record(&saved["journal"], |fields| {
            fields.is("kind", "keating-ui-action-journal")?;
            fields.get("schemaVersion", within(1, 1))?;
            fields.is("documentId", &document.id)?;
            fields.get("receipts", list(MAX_RECEIPTS, |receipt| Receipt::read(receipt.clone())))
        })?;
        let is_whole = receipts.iter().all(|receipt| receipt.action.document_id == document.id)
            && are_distinct(receipts.iter().map(|receipt| &receipt.action.key));
        let deliveries = saved["deliveries"].as_array().into_iter().flatten().cloned().map(Delivery).collect();
        is_whole.then(|| Self { document: document.into(), receipts, deliveries })
    }

    /// The work as it is saved under `work::key(&work.document.id)`.
    pub fn json(&self) -> Value {
        json!({
            "version": 1,
            "document": self.document.json(),
            "journal": journal(
                &self.document.id.as_str().into(),
                self.receipts.iter().map(|receipt| receipt.json.clone()).collect(),
            ),
            "deliveries": self.deliveries.iter().map(|delivery| &delivery.0).collect::<Vec<_>>(),
        })
    }

    pub fn receipts(&self) -> &[Receipt] {
        &self.receipts
    }

    /// The last deed on this node that `wanted` accepts. A card shows its answer from it.
    pub fn done<'a>(&'a self, node_id: &'a str, wanted: impl Fn(&Deed) -> bool + 'a) -> Option<&'a Receipt> {
        self.receipts.iter().rev().find(move |receipt| {
            receipt.state == ReceiptState::Completed
                && receipt.action.node_id == node_id
                && wanted(&receipt.action.deed)
        })
    }

    /// The work after one more deed. Save it before the learner sees that it
    /// worked, and only then put it in the place of this one.
    ///
    /// `tutor` names the session and the sentence with which the tutor hears of
    /// it. `now` is written as `time::format` writes it.
    pub fn after(&self, node_id: &str, deed: &Deed, now: &str, tutor: Option<(&str, &str)>) -> Result<Self, Refusal> {
        let before = &*self.document;
        let action =
            Action::new(before, node_id, deed).filter(|action| action.fits(before)).ok_or(Refusal::DoesNotFit)?;
        if self.receipts.len() >= MAX_RECEIPTS {
            return Err(Refusal::IsFull);
        }
        let document = changed(before, &action, now).ok_or(Refusal::DoesNotFit)?;
        let receipt = Receipt::read(json!({
            "schemaVersion": 1,
            "action": action.json(),
            "actionFingerprint": action.fingerprint(),
            "state": "completed",
            "createdAt": now,
            "updatedAt": now,
            "result": completed(&action, document.json()),
        }));
        let mut work = self.clone();
        work.deliveries.extend(tutor.map(|(session_id, sentence)| {
            Delivery(json!({
                "id": format!("{}-{}", action.document_id, action.key),
                "sessionId": session_id,
                "humanFriendlyMessage": sentence,
                "sourceDocument": before.json(),
                "state": "pending",
                "createdAt": now,
            }))
        }));
        work.receipts.push(receipt.ok_or(Refusal::DoesNotFit)?);
        work.document = document.into();
        Ok(work)
    }

    /// What the tutor still has to hear about, in the order in which it happened.
    pub fn waiting(&self) -> impl Iterator<Item = (&Delivery, &Receipt)> {
        self.deliveries.iter().filter(|delivery| delivery.0["state"] == "pending").filter_map(|delivery| {
            let is_its = |receipt: &&Receipt| delivery.id() == receipt.id();
            Some((delivery, self.receipts.iter().find(is_its)?))
        })
    }

    /// The work after the lesson has taken a delivery, or nothing when it was not waiting.
    pub fn delivered(&self, delivery_id: &str, now: &str) -> Option<Self> {
        let mut work = self.clone();
        let delivery = work.deliveries.iter_mut().find(|delivery| delivery.id() == delivery_id)?;
        if delivery.0["state"] != "pending" {
            return None;
        }
        delivery.0["state"] = "acknowledged".into();
        delivery.0["acknowledgedAt"] = now.into();
        Some(work)
    }

    /// The same work under the new name of its document.
    fn renamed(&self, document_id: &str) -> Option<Self> {
        let rename = |document: &Value| {
            let mut document = document.clone();
            document["id"] = document_id.into();
            document
        };
        let receipt = |receipt: &Receipt| {
            let action = receipt.action.renamed(document_id)?;
            let mut json = receipt.json.clone();
            json["action"] = action.json().clone();
            json["actionFingerprint"] = action.fingerprint().into();
            if let Some(result) = json.get_mut("result") {
                result["documentId"] = document_id.into();
                result["actionIdempotencyKey"] = action.key.into();
                if let Some(document) = result.get_mut("resultingDocument") {
                    *document = rename(document);
                }
            }
            Receipt::read(json)
        };
        let delivery = |delivery: &Delivery| {
            let mut json = delivery.0.clone();
            json["id"] = delivery.id().replacen(&self.document.id, document_id, 1).into();
            json["sourceDocument"] = rename(&json["sourceDocument"]);
            Delivery(json)
        };
        Some(Self {
            document: Document::read(rename(self.document.json()))?.into(),
            receipts: self.receipts.iter().map(receipt).collect::<Option<_>>()?,
            deliveries: self.deliveries.iter().map(delivery).collect(),
        })
    }
}

impl Receipt {
    fn read(json: Value) -> Option<Self> {
        let (receipt, updated_at) = record(&json, |fields| {
            fields.get("schemaVersion", within(1, 1))?;
            let receipt = Self {
                json: Value::Null,
                action: fields.get("action", |action| Action::read(action.clone()))?,
                state: fields.get("state", one_of)?,
                created_at: fields.get("createdAt", moment)?,
            };
            fields.is("actionFingerprint", &receipt.action.fingerprint())?;
            let updated_at = fields.get("updatedAt", moment)?;
            let result = fields.raw("result");
            let is_settled = result.is_some_and(|result| is_result_of(result, &receipt.action, receipt.state));
            (if receipt.state == ReceiptState::Pending { result.is_none() } else { is_settled })
                .then_some((receipt, updated_at))
        })?;
        (time::parse(&updated_at) >= time::parse(&receipt.created_at)).then_some(Self { json, ..receipt })
    }

    /// The name of the deed in its lesson. The learner's message is called `openui:` and this.
    pub fn id(&self) -> String {
        format!("{}-{}", self.action.document_id, self.action.key)
    }

    pub fn json(&self) -> &Value {
        &self.json
    }
}

/// Whether a result belongs to an action and says no more than it may.
fn is_result_of(result: &Value, action: &Action, state: ReceiptState) -> bool {
    let read = record(result, |fields| {
        fields.get("schemaVersion", within(1, 1))?;
        let is_its = fields.get("documentId", id)? == action.document_id
            && fields.get("sourceRevision", whole)? == action.document_revision
            && fields.get("actionIdempotencyKey", id)? == action.key
            && fields.get("status", one_of::<ReceiptState>)? == state;
        let lifecycle = fields.raw("documentLifecycle")?;
        fields.maybe("message", any_text(4096))?;
        let pause = fields.maybe("retryAfterMs", whole)?;
        let document = fields.maybe("resultingDocument", |document| Document::read(document.clone()))?;
        let is_whole = match state {
            ReceiptState::Completed => document.is_some_and(|document| {
                document.id == action.document_id
                    && document.revision > action.document_revision
                    && *lifecycle == serde_json::to_value(document.lifecycle).unwrap_or_default()
            }),
            _ => document.is_none() && one_of::<crate::document::Lifecycle>(lifecycle).is_some(),
        };
        Some(is_its && is_whole && pause.is_some() == (state == ReceiptState::Retryable))
    });
    read == Some(true)
}

impl Delivery {
    pub fn id(&self) -> &str {
        self.0["id"].as_str().unwrap_or_default()
    }

    pub fn session_id(&self) -> &str {
        self.0["sessionId"].as_str().unwrap_or_default()
    }

    /// What the learner did, in a sentence.
    pub fn sentence(&self) -> &str {
        self.0["humanFriendlyMessage"].as_str().unwrap_or_default()
    }

    /// The document as the learner had it when they did this.
    pub fn document(&self) -> Option<Document> {
        Document::read(self.0["sourceDocument"].clone())
    }
}

/// The document after a deed. Most deeds change only its revision.
fn changed(document: &Document, action: &Action, now: &str) -> Option<Document> {
    let place = document.nodes.iter().position(|node| node.id() == action.node_id);
    let mut json = document.json().clone();
    json["revision"] = (document.revision + 1).into();
    // An activity that was dated ahead of this device keeps its order in time.
    if time::parse(now)? >= time::parse(&document.updated_at)? {
        json["updatedAt"] = now.into();
    }
    if action.deed == Deed::Retry {
        json["lifecycle"] = "ready".into();
    }
    if let Some(place) = place {
        change(&mut json["nodes"][place], &document.nodes[place], &action.deed);
    }
    Document::read(json)
}

fn change(json: &mut Value, node: &Node, deed: &Deed) {
    let done = |is_done: bool| Value::from(if is_done { "done" } else { "not_started" });
    match (deed, node) {
        (Deed::CompleteGoalStep { step_id }, Node::Goal(goal)) => {
            for (place, step) in goal.steps.iter().enumerate().filter(|(_, step)| step.id == *step_id) {
                debug_assert_ne!(step.status, Progress::Done);
                json["steps"][place]["status"] = done(true);
            }
            if goal.steps.iter().all(|step| step.id == *step_id || step.status == Progress::Done) {
                json["status"] = "completed".into();
            }
        }
        (Deed::CompletePlanItem { item_id, completed }, Node::StudyPlan(_)) => {
            set_status(&mut json["items"], item_id, &done(*completed));
        }
        (Deed::UpdateNotes { value }, Node::Notes(_)) => json["value"] = value.as_str().into(),
        (Deed::CompleteTaskItem { item_id, completed, note }, Node::Task(_)) => {
            let items = json["items"].as_array_mut().into_iter().flatten();
            for item in items.filter(|item| item["id"] == *item_id) {
                item["status"] = done(*completed);
                if let Some(note) = note.as_ref().filter(|note| !note.is_empty()) {
                    item["note"] = note.as_str().into();
                }
            }
        }
        _ => {}
    }
}

fn set_status(items: &mut Value, item_id: &str, status: &Value) {
    for item in items.as_array_mut().into_iter().flatten() {
        if item["id"] == item_id {
            item["status"] = status.clone();
        }
        if let Some(children) = item.get_mut("children") {
            set_status(children, item_id, status);
        }
    }
}

/// Brings over notes and finished steps from before. The Rust version of
/// `web/src/keating/openui/source-state.ts`. `source` is the program between the
/// fences. Nothing when there is nothing to bring over.
fn from_old_state(document: &Document, revision: u64, source: &str, saved: &str) -> Option<Work> {
    let saved = json::parse(saved).ok()?;
    let updated_at = saved["updatedAt"].as_f64()?;
    let is_for_this = saved["version"] == 1
        || saved["version"] == 2
            && saved["documentRevision"] == revision
            && saved["sourceHash"] == crate::text::hash(source);
    let state = saved["state"].as_object().filter(|_| is_for_this)?;
    let mut json = document.json().clone();
    for (place, node) in document.nodes.iter().enumerate() {
        let place = &mut json["nodes"][place];
        match node {
            Node::Notes(notes) => {
                if let Some(value) = state.get(&notes.id).filter(|value| value.is_string()) {
                    place["value"] = value.clone();
                }
            }
            Node::StudyPlan(plan) => {
                if let Some(progress) = state.get(&format!("{}:progress", plan.id)).and_then(Value::as_object) {
                    finish(&mut place["items"], progress);
                }
            }
            _ => {}
        }
    }
    if json == *document.json() {
        return None;
    }
    json["revision"] = (document.revision + 1).into();
    json["updatedAt"] = time::format((updated_at as i64).max(time::parse(&document.created_at)?))?.into();
    Some(Work::new(Document::read(json)?.into()))
}

/// Marks the steps that are done. A step with others inside it is only as done as they are.
fn finish(items: &mut Value, progress: &Map<String, Value>) {
    for item in items.as_array_mut().into_iter().flatten() {
        if let Some(children) = item.get_mut("children") {
            finish(children, progress);
        } else if item["id"].as_str().and_then(|id| progress.get(id)) == Some(&true.into()) {
            item["status"] = "done".into();
        }
    }
}
