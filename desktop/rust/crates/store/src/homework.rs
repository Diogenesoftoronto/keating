//! The work that lessons gave the learner, and the plans that they follow, gathered from everywhere they leave a trace.

use std::collections::{BTreeMap, HashMap};

use keating_contracts::{
    activity::{
        Deed,
        keep::{TaskDraft, read_handed_in, task_draft_key, task_key},
    },
    document::{Document, Node, Task},
    learning::{
        homework::{self, Assignment, Evidence, Said},
        plans::{self, Plan},
    },
    message::{Message, Role},
    openui::{self, LocalClock},
};
use keating_core::failure::{Failure, Result};
use serde::Deserialize as _;
use serde_json::Value;

use crate::{Store, join_all, shown::Shown};

fn tasks(document: &Document) -> impl Iterator<Item = &Task> {
    document.nodes.iter().filter_map(|node| if let Node::Task(task) = node { Some(task) } else { None })
}

impl Store {
    /// Every task that the learner was given in a lesson that is still there, and where it stands. What needs them
    /// first comes first. `local` reads the times that a tutor wrote as the learner's own.
    pub async fn homework(&self, local: LocalClock) -> Result<Vec<Assignment>> {
        self.assignments(self.shown("task", local).await?).await
    }

    /// The tasks in these activities, and where they stand.
    pub(crate) async fn assignments(&self, shown: Vec<Shown>) -> Result<Vec<Assignment>> {
        if shown.is_empty() {
            return Ok(Vec::new());
        }
        let saved = self.tasks().all().await?;
        let evidence: Vec<_> = shown.into_iter().filter_map(|shown| evidence(shown, &saved)).collect();
        let was_handed_in = |entry: &&Evidence| {
            let is_work = |deed: &Deed| matches!(deed, Deed::SubmitTask(_));
            !entry.handed_in.is_empty()
                || tasks(&entry.work.document).any(|task| entry.work.done(&task.id, is_work).is_some())
        };
        // A lesson can be long, so it is read only when there can be an answer in it.
        let mut wanted: Vec<_> = evidence.iter().filter(was_handed_in).map(|entry| &entry.session).collect();
        wanted.sort();
        wanted.dedup();
        let reading =
            wanted.into_iter().map(|id| async move { Ok::<_, Failure>((id.clone(), self.sessions().read(id).await?)) });
        let mut said = HashMap::new();
        for lesson in join_all(reading.collect()).await {
            if let (id, Some(session)) = lesson? {
                said.insert(id, session.messages().iter().filter_map(answer).collect());
            }
        }
        Ok(homework::assignments(&evidence, &said, self.learning().now()))
    }

    /// The study plans of the lessons that are still there, as they are now, the one that changed last first.
    pub async fn plans(&self, local: LocalClock) -> Result<Vec<Plan>> {
        let shown = self.shown("study-plan", local).await?;
        let names = shown.iter().map(|shown| plans::history_key(&shown.id));
        let texts = self.activities().texts(names.collect::<Vec<_>>()).await?;
        let plan = |shown: Shown| {
            let changes = texts.get(&plans::history_key(&shown.id));
            Some(Plan {
                session: shown.session,
                session_title: shown.title,
                presented_at: shown.at,
                changes: changes.map(|saved| plans::read_history(saved)).unwrap_or_default(),
                work: shown.work?,
            })
        };
        Ok(plans::newest(shown.into_iter().filter_map(plan).collect()))
    }
}

/// What the learner has not handed in through the activity itself, or not handed in at all.
fn evidence(shown: Shown, saved: &BTreeMap<String, Value>) -> Option<Evidence> {
    let work = shown.work?;
    let document = &work.document;
    let (mut handed_in, mut drafts) = (HashMap::new(), HashMap::new());
    for task in tasks(document) {
        let done = saved.get(&task_key(&document.id, &task.id, task.round)).and_then(read_handed_in);
        handed_in.extend(done.map(|done| (task.id.clone(), done)));
        let draft = saved.get(&task_draft_key(&document.id, &task.id, task.round));
        drafts.extend(draft.and_then(|draft| Some((task.id.clone(), TaskDraft::deserialize(draft).ok()?))));
    }
    Some(Evidence {
        session: shown.session,
        session_title: shown.title,
        presented_at: shown.at,
        work,
        handed_in,
        drafts,
    })
}

/// What the tutor said, to be read as an answer to the learner's work.
fn answer(message: &Message) -> Option<Said> {
    let at = message.timestamp().filter(|_| message.role() == Role::Assistant)?;
    let text = message.texts().map(openui::prose).collect::<Vec<_>>().join("\n\n").trim().to_owned();
    (!text.is_empty()).then_some(Said { text, at })
}
