//! What became of a study plan: which of its items came, went, got another
//! name or moved on between two revisions. The rules of
//! `web/src/keating/plan-revision-history.ts`.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use crate::{
    activity::Work,
    document::{Document, Node, Progress, StudyPlan, plan::PlanItem},
    json, time,
};

/// Under which name the changes of a plan are kept.
pub fn history_key(document_id: &str) -> String {
    format!("keating:plan-revision-history:v1:{document_id}")
}

/// One change that the tutor made, or that the learner agreed to. What the learner ticks off is none.
#[derive(Debug, Clone)]
pub struct Change {
    pub revision: u64,
    pub summary: String,
    pub was_agreed: bool,
    pub at: i64,
    /// The plan before it.
    pub before: Document,
}

/// Oldest first. One that this version cannot read is left out.
pub fn read_history(saved: &str) -> Vec<Change> {
    let entries = json::parse(saved).ok();
    let read = |entry: &Value| {
        Some(Change {
            revision: entry["revision"].as_u64()?,
            summary: entry["summary"].as_str()?.to_owned(),
            was_agreed: match entry["via"].as_str()? {
                "accepted" => true,
                "autonomous" => false,
                _ => return None,
            },
            at: entry["at"].as_f64()? as i64,
            before: Document::read(entry["before"].clone())?,
        })
    };
    entries.as_ref().and_then(Value::as_array).into_iter().flatten().filter_map(read).collect()
}

/// A study plan that a lesson gave the learner, as it is now.
#[derive(Debug, Clone)]
pub struct Plan {
    pub session: String,
    pub session_title: Option<String>,
    pub presented_at: i64,
    /// The activity it is a part of, with what the learner ticked off.
    pub work: Work,
    /// Oldest first.
    pub changes: Vec<Change>,
}

impl Plan {
    /// The plan itself. A lesson shows one at a time.
    pub fn plan(&self) -> Option<&StudyPlan> {
        self.work.document.nodes.iter().find_map(|node| match node {
            Node::StudyPlan(plan) if !plan.items.is_empty() => Some(plan),
            _ => None,
        })
    }

    pub fn changed_at(&self) -> i64 {
        time::parse(&self.work.document.updated_at).unwrap_or(0).max(self.presented_at)
    }

    /// How many of the steps are done, and how many there are.
    pub fn progress(&self) -> (usize, usize) {
        let steps = leaves(&self.work.document);
        steps.fold((0, 0), |(done, all), step| (done + usize::from(step.is_done()), all + 1))
    }

    /// The first step that is not done.
    pub fn next(&self) -> Option<&PlanItem> {
        leaves(&self.work.document).find(|step| !step.is_done())
    }
}

/// The plans that have items, the one that changed last first. When the tutor wrote a plan again in its lesson, only
/// the last one counts.
pub fn newest(mut plans: Vec<Plan>) -> Vec<Plan> {
    plans.retain(|plan| plan.plan().is_some());
    plans.sort_by_key(|plan| std::cmp::Reverse(plan.presented_at));
    let mut known = HashSet::new();
    plans.retain(|plan| plan.plan().is_some_and(|node| known.insert((plan.session.clone(), node.id.clone()))));
    plans.sort_by_key(|plan| std::cmp::Reverse(plan.changed_at()));
    plans
}

pub fn status_label(status: Option<Progress>) -> &'static str {
    match status {
        None | Some(Progress::NotStarted) => "Not started",
        Some(Progress::InProgress) => "In progress",
        Some(Progress::Done) => "Done",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Named {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Renamed {
    pub id: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Moved {
    pub id: String,
    pub title: String,
    pub from: &'static str,
    pub to: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub previous_revision: u64,
    pub current_revision: u64,
    pub added: Vec<Named>,
    pub removed: Vec<Named>,
    pub retitled: Vec<Renamed>,
    pub status_changed: Vec<Moved>,
    /// No item differs.
    pub unchanged: bool,
}

/// Every item of the plans in a document, each before the items inside it.
pub fn items(document: &Document) -> impl Iterator<Item = &PlanItem> {
    let plans =
        document.nodes.iter().filter_map(|node| if let Node::StudyPlan(plan) = node { Some(plan) } else { None });
    plans.flat_map(|plan| plan.all_items())
}

pub fn compare(previous: &Document, current: &Document) -> Comparison {
    let named = |item: &PlanItem| Named { id: item.id.clone(), title: item.title.clone() };
    let only_in = |one: &Document, other: &Document| {
        items(one).filter(|item| items(other).all(|known| known.id != item.id)).map(named).collect::<Vec<_>>()
    };
    let (added, removed) = (only_in(current, previous), only_in(previous, current));
    let (mut retitled, mut status_changed) = (Vec::new(), Vec::new());
    for item in items(current) {
        let Some(old) = items(previous).find(|old| old.id == item.id) else { continue };
        if old.title != item.title {
            retitled.push(Renamed { id: item.id.clone(), from: old.title.clone(), to: item.title.clone() });
        }
        let (from, to) = (status_label(old.status), status_label(item.status));
        if from != to {
            status_changed.push(Moved { id: item.id.clone(), title: item.title.clone(), from, to });
        }
    }
    Comparison {
        previous_revision: previous.revision,
        current_revision: current.revision,
        unchanged: added.is_empty() && removed.is_empty() && retitled.is_empty() && status_changed.is_empty(),
        added,
        removed,
        retitled,
        status_changed,
    }
}

/// The items without others inside them: what there is to do.
pub fn leaves(document: &Document) -> impl Iterator<Item = &PlanItem> {
    items(document).filter(|item| item.children.is_empty())
}
