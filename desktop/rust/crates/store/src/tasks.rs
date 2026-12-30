//! Homework: what a learner writes in the tasks of their lessons, and what they
//! handed in.
//!
//! The web app has a database of its own for it, `keating-submissions`
//! (`web/src/submissions/local-store.ts`). Its stores are stores of the learner
//! here, `keating-submissions/<store>`, with the same names and values in them:
//!
//! - `tasks`: drafts and what was handed in, and the drafts of diagrams
//! - `files`: what is known of each file; the file itself lies beside the store, see `files`
//! - `outbox` and `uploads`: work on its way to a shared course, and the files of it that arrived
//!
//! When the learner wrote something else for the same round in both apps, the
//! later one counts. The other one is kept under its name with a `~` and a sum
//! behind it, and `Tasks::earlier` shows it.

use std::collections::BTreeMap;

use keating_contracts::{
    activity::{
        Deed, Receipt, TaskWork, Work,
        keep::{self, TaskDraft},
        work,
    },
    document::{Document, Node, task::Task},
    learning::homework::without_twins,
    message::Role,
    openui::{self, Part, Scope, State},
    text, time,
};
use keating_core::failure::{Result, told};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    activities::Activities,
    learning::{Clock, PREFIX, sum},
    sessions::Sessions,
    writer::{Change, Saving, Writer},
};

pub(crate) const TASKS: &str = "keating-submissions/tasks";
pub(crate) const OUTBOX: &str = "keating-submissions/outbox";
const NOT_READ: &str = "Your work in this task is saved, but this version of Keating cannot read it. Update Keating and \
                        open the lesson again.";

/// An entry of that database. The web app has its name beside it, here it is a part of it.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub id: String,
    pub value: Value,
    /// In milliseconds since 1970.
    pub changed_at: i64,
}

impl Entry {
    pub fn put(&self, store: &str) -> Result<Change> {
        Change::put(store.to_owned(), self.id.as_str(), self)
    }

    fn aside(&self) -> Self {
        Self { id: format!("{}~{}", self.id, sum(&self.value)), ..self.clone() }
    }
}

/// What there is of a learner's work in a task.
#[derive(Debug, Clone, PartialEq)]
pub enum Kept {
    Draft(TaskDraft),
    HandedIn { work: TaskWork, saved_at: String },
}

impl Kept {
    /// When it was saved, as the web app writes a moment.
    pub fn saved_at(&self) -> &str {
        match self {
            Self::Draft(draft) => &draft.saved_at,
            Self::HandedIn { saved_at, .. } => saved_at,
        }
    }

    fn read(saved: &Value) -> Option<Self> {
        match keep::read_handed_in(saved) {
            Some((work, saved_at)) => Some(Self::HandedIn { work, saved_at }),
            None => TaskDraft::deserialize(saved).ok().map(Self::Draft),
        }
    }
}

/// Work in a task from before: an earlier round of it, or another version of
/// this one, which the learner handed in before or wrote in the other app.
#[derive(Debug, Clone, PartialEq)]
pub struct Earlier {
    /// Counted from one.
    pub round: f64,
    /// Nothing when there is none on this device.
    pub work: Option<Kept>,
    /// What the tutor said next after it was handed in.
    pub reply: Option<Reply>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    /// Markdown, without the activities in it.
    pub text: String,
    /// In milliseconds since 1970.
    pub at: i64,
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Tasks {
    writer: Writer,
    sessions: Sessions,
    activities: Activities,
    clock: Clock,
}

impl Tasks {
    pub(crate) fn new(writer: Writer, sessions: Sessions, activities: Activities, clock: Clock) -> Self {
        Self { writer, sessions, activities, clock }
    }

    /// What the learner handed in for a round of a task, or else their draft.
    /// What they hand in comes here with the deed, through `Learning::take`.
    pub async fn open(&self, document_id: &str, node_id: &str, round: Option<f64>) -> Result<Option<Kept>> {
        for name in names(document_id, node_id, round) {
            if let Some(saved) = self.get(&name).await? {
                return Kept::read(&saved).map(Some).ok_or_else(|| told(NOT_READ));
            }
        }
        Ok(None)
    }

    /// Keeps a draft; the time in it is set here. Every version takes space on
    /// the disk for ever, so wait until the learner pauses.
    pub fn keep(&self, document_id: &str, node_id: &str, round: Option<f64>, draft: TaskDraft) -> Saving {
        let saved_at = time::format((self.clock)()).unwrap_or_default();
        self.put(&keep::task_draft_key(document_id, node_id, round), &TaskDraft { saved_at, ..draft })
    }

    /// An entry by its name, for example the draft of a diagram: see `diagram::draft_key`.
    pub async fn get(&self, name: &str) -> Result<Option<Value>> {
        Ok(self.writer.read(TASKS, name).await?.map(|entry: Entry| entry.value))
    }

    pub fn put(&self, name: &str, value: &impl Serialize) -> Saving {
        let value = serde_json::to_value(value).expect("the work in a task is JSON");
        let entry = Entry { id: name.to_owned(), value, changed_at: (self.clock)() };
        entry.put(TASKS).map_or_else(|failure| Saving::settled(Err(failure)), |change| self.writer.write(vec![change]))
    }

    /// Everything from before in this task, the oldest round first. `session` is the conversation with the task.
    pub async fn earlier(&self, session: &str, document_id: &str, task: &Task) -> Result<Vec<Earlier>> {
        let saved = self.all().await?;
        let this = number(task);
        let (given, replies) = if this > 1.0 { self.given(session, task).await? } else { Default::default() };
        let entry = |round: f64, work: Option<Kept>| {
            let at = if let Some(Kept::HandedIn { saved_at, .. }) = &work { time::parse(saved_at) } else { None };
            let reply = at.and_then(|at| replies.iter().find(|reply| reply.at > at)).cloned();
            Earlier { round, work, reply }
        };
        let mut earlier = Vec::new();
        for (document, other, receipt) in given.iter().filter_map(|work| of_task(work, task)) {
            if number(other) < this && document.id != document_id {
                let (kept, asides) = versions(&saved, &document.id, other);
                earlier.push(entry(number(other), receipt.or(kept)));
                earlier.extend(asides.into_iter().map(|kept| entry(number(other), Some(kept))));
            }
        }
        // The tutor can have given a round twice. One in which nothing was done matters only when there is no other.
        earlier.sort_by(|left, right| {
            let empty = |entry: &Earlier| entry.work.is_none();
            left.round.total_cmp(&right.round).then(empty(left).cmp(&empty(right)))
        });
        earlier.dedup_by(|later, first| later.round == first.round && later.work.is_none());
        let (_, asides) = versions(&saved, document_id, task);
        earlier.extend(asides.into_iter().map(|kept| entry(this, Some(kept))));
        Ok(earlier)
    }

    /// Every document of a conversation with this task, the oldest first, and what the tutor said in it.
    async fn given(&self, session: &str, task: &Task) -> Result<(Vec<Work>, Vec<Reply>)> {
        // The Electron app wrote down what it showed. A reply that was written anew is not in the conversation any more.
        let shown = format!("{PREFIX}openui-presentations");
        let (conversation, shown) =
            tokio::try_join!(self.sessions.read(session), self.writer.read_all::<Value>(&shown))?;
        let (mut given, mut replies) = (Vec::new(), Vec::new());
        let messages = conversation.iter().flat_map(|conversation| conversation.messages()).enumerate();
        for (index, message) in messages.filter(|(_, message)| message.role() == Role::Assistant) {
            let at = message.timestamp();
            let mut said = Vec::new();
            for text in message.texts() {
                // Only when a task is due depends on the clock of the learner, and nobody asks for that here.
                let written_at = at.and_then(time::format).unwrap_or_default();
                let mut reply = openui::Reply::new(Scope::reply(session, index, at), written_at, |wall| wall);
                reply.push(text);
                reply.finish();
                for part in reply.parts() {
                    match part {
                        Part::Text(text) => {
                            said.extend(Some(text::trim(text).to_owned()).filter(|text| !text.is_empty()))
                        }
                        Part::Activity(activity) => {
                            if let State::Ready(document) = &activity.state
                                && node(document, task).is_some()
                                && let Some(work) = self.activities.open(activity).await?
                            {
                                given.push((at.unwrap_or_default(), work));
                            }
                        }
                        Part::Tag { .. } => {}
                    }
                }
            }
            if let (Some(at), false) = (at, said.is_empty()) {
                replies.push(Reply { text: said.join("\n\n"), at });
            }
        }
        let is_it = |record: &Value| {
            record["sessionId"] == session && record["component"] == "task" && record["nodeId"] == *task.id
        };
        for record in without_twins(shown.into_iter().filter(is_it).collect()) {
            let Some(id) = record["documentId"].as_str() else { continue };
            if given.iter().any(|(_, work)| work.document.id == id) {
                continue;
            }
            let texts = self.activities.texts([work::key(id)]).await?;
            let saved = |name: &str| texts.get(name).cloned();
            let work = match Document::read(record["document"].clone()) {
                Some(document) => Some(Work::resume(document.into(), &[], saved)),
                None => saved(&work::key(id)).and_then(|text| Work::read(&text)),
            };
            given.extend(work.map(|work| (record["createdAt"].as_f64().unwrap_or_default() as i64, work)));
        }
        given.sort_by_key(|(at, _)| *at);
        replies.sort_by_key(|reply| reply.at);
        Ok((given.into_iter().map(|(_, work)| work).collect(), replies))
    }

    /// Every entry by its name.
    pub(crate) async fn all(&self) -> Result<BTreeMap<String, Value>> {
        let entries: Vec<Entry> = self.writer.read_all(TASKS).await?;
        Ok(entries.into_iter().map(|entry| (entry.id, entry.value)).collect())
    }

    /// Takes over an entry of another app. `last` is the sum of what that one
    /// had the last time. Gives nothing when there is nothing new in it.
    pub(crate) async fn take(&self, store: &str, theirs: &Entry, last: Option<&str>) -> Result<Option<Saving>> {
        if store == TASKS && self.get(&theirs.aside().id).await?.is_some() {
            return Ok(None);
        }
        let joined = if store == TASKS { joined } else { joined_delivery };
        let change = |ours| joined(ours, theirs, last).iter().map(|entry| entry.put(store)).collect();
        self.writer.change(store, &theirs.id, change).await
    }
}

/// What a learner hands in with this deed, as an entry beside the deed.
pub(crate) async fn handed_in(writer: &Writer, receipt: &Receipt) -> Result<Vec<Change>> {
    let (action, at) = (&receipt.action, &receipt.created_at);
    let Deed::SubmitTask(work) = &action.deed else { return Ok(Vec::new()) };
    let entry = Entry {
        id: keep::task_key(&action.document_id, &action.node_id, work.round),
        value: keep::handed_in(&action.node_id, work, at),
        changed_at: time::parse(at).unwrap_or_default(),
    };
    let known = writer.read(TASKS, &entry.id).await?;
    joined(known, &entry, None).iter().map(|entry| entry.put(TASKS)).collect()
}

/// Whether an entry of `tasks` is work. The others say which account of the courses a learner had before.
pub(crate) fn is_work(name: &str) -> bool {
    name.starts_with("[\"")
}

/// What is saved of a task when another app has something under the same name.
fn joined(ours: Option<Entry>, theirs: &Entry, last: Option<&str>) -> Vec<Entry> {
    let is_blank = |entry: &Entry| TaskDraft::deserialize(&entry.value).is_ok_and(|draft| draft.is_blank());
    if is_blank(theirs) {
        return Vec::new();
    }
    let Some(ours) = ours.filter(|ours| !is_blank(ours)) else { return vec![theirs.clone()] };
    let saved_at = |entry: &Entry| entry.value["savedAt"].as_str().and_then(time::parse);
    let content = |entry: &Entry| {
        let mut content = entry.value.clone();
        content.as_object_mut().and_then(|fields| fields.shift_remove("savedAt"));
        content
    };
    if content(&ours) == content(theirs) {
        Vec::new()
    } else if last == Some(&*sum(&ours.value)) {
        // Nobody changed it here since then, so the learner went on with it there.
        vec![theirs.clone()]
    } else if saved_at(theirs) > saved_at(&ours) {
        vec![ours.aside(), theirs.clone()]
    } else {
        vec![theirs.aside()]
    }
}

/// The same for work on its way to a course. That it arrived counts more than that it waits.
fn joined_delivery(ours: Option<Entry>, theirs: &Entry, last: Option<&str>) -> Vec<Entry> {
    let has_arrived = |entry: &Entry| entry.value["state"] == "delivered";
    let is_newer = |ours: Entry| last == Some(&*sum(&ours.value)) || has_arrived(theirs) && !has_arrived(&ours);
    if ours.is_none_or(is_newer) { vec![theirs.clone()] } else { Vec::new() }
}

/// The names of what was handed in for a round, and of its draft.
fn names(document_id: &str, node_id: &str, round: Option<f64>) -> [String; 2] {
    [keep::task_key(document_id, node_id, round), keep::task_draft_key(document_id, node_id, round)]
}

/// What `Tasks::open` finds for a round, and what was put aside for it.
fn versions(saved: &BTreeMap<String, Value>, document_id: &str, task: &Task) -> (Option<Kept>, Vec<Kept>) {
    let names = names(document_id, &task.id, task.round);
    let kept = names.iter().find_map(|name| saved.get(name)).and_then(Kept::read);
    let asides = names.map(|name| format!("{name}~")).into_iter().flat_map(|start| {
        let entries = saved.range(start.clone()..).take_while(move |(name, _)| name.starts_with(&start));
        entries.filter_map(|(_, value)| Kept::read(value))
    });
    let mut asides: Vec<_> = asides.collect();
    asides.sort_by_key(|kept| time::parse(kept.saved_at()));
    (kept, asides)
}

/// The same task in another document.
fn node<'a>(document: &'a Document, task: &Task) -> Option<&'a Task> {
    match document.node(&task.id)? {
        Node::Task(other) if other.kind == task.kind => Some(other),
        _ => None,
    }
}

/// The same task in a document that the learner worked in, with what they handed in there.
fn of_task<'a>(work: &'a Work, task: &Task) -> Option<(&'a Document, &'a Task, Option<Kept>)> {
    let other = node(&work.document, task)?;
    let is_its = |deed: &Deed| matches!(deed, Deed::SubmitTask(work) if work.round == other.round);
    let handed_in = work.done(&other.id, is_its).and_then(|receipt| match &receipt.action.deed {
        Deed::SubmitTask(work) => Some(Kept::HandedIn { work: work.clone(), saved_at: receipt.created_at.clone() }),
        _ => None,
    });
    Some((&work.document, other, handed_in))
}

fn number(task: &Task) -> f64 {
    task.round.unwrap_or(1.0)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn work_that_arrived_at_a_course_does_not_go_back_to_waiting() {
        let entry = |state: &str, submission: &str| {
            let value = json!({ "state": state, "operation": { "content": submission } });
            Entry { id: "first".to_owned(), value, changed_at: 1 }
        };
        let (waiting, changed, arrived) = (entry("pending", "a"), entry("pending", "b"), entry("delivered", "a"));
        let taken = |ours: Option<&Entry>, theirs: &Entry, last: Option<&Entry>| {
            let last = last.map(|entry| sum(&entry.value));
            let joined = joined_delivery(ours.cloned(), theirs, last.as_deref());
            assert!(joined.is_empty() || joined == [theirs.clone()]);
            !joined.is_empty()
        };
        assert!(taken(None, &waiting, None));
        assert!(taken(Some(&waiting), &arrived, None));
        assert!(taken(Some(&waiting), &changed, Some(&waiting)), "it was changed only there");
        assert!(!taken(Some(&changed), &waiting, None));
        assert!(!taken(Some(&arrived), &waiting, None));
    }
}
