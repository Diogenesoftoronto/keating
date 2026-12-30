//! The work that lessons gave the learner, and the plans that they follow, gathered from everywhere they leave a trace.

use std::collections::HashMap;

use keating_contracts::{
    activity::{
        Deed,
        keep::{read_handed_in, task_draft_key, task_key},
    },
    document::{Document, Node, Task},
    json,
    learning::{
        homework::{self, Assignment, Evidence, Said},
        plans::{self, Plan},
    },
    message::{Message, Role},
    openui::{self, LocalClock},
};
use keating_core::failure::{Failure, Result};
use serde::Deserialize as _;

use crate::{Store, join_all, shown::Shown};

fn tasks(document: &Document) -> impl Iterator<Item = &Task> {
    document.nodes.iter().filter_map(|node| if let Node::Task(task) = node { Some(task) } else { None })
}

impl Store {
    /// Every task that the learner was given in a lesson that is still there, and where it stands. What needs them
    /// first comes first. `local` reads the times that a tutor wrote as the learner's own.
    pub async fn homework(&self, local: LocalClock) -> Result<Vec<Assignment>> {
        let reading = self.shown("task", local).await?.into_iter().map(|shown| self.evidence(shown));
        let evidence = join_all(reading.collect()).await.into_iter().collect::<Result<Vec<_>>>()?;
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
        let names = shown.iter().map(|shown| plans::history_key(&shown.work.document.id));
        let texts = self.activities().texts(names.collect::<Vec<_>>()).await?;
        let plan = |shown: Shown| {
            let changes = texts.get(&plans::history_key(&shown.work.document.id));
            Plan {
                session: shown.session,
                session_title: shown.title,
                presented_at: shown.at,
                changes: changes.map(|saved| plans::read_history(saved)).unwrap_or_default(),
                work: shown.work,
            }
        };
        Ok(plans::newest(shown.into_iter().map(plan).collect()))
    }

    /// What the learner has not handed in through the activity itself, or not handed in at all.
    async fn evidence(&self, shown: Shown) -> Result<Evidence> {
        let document = &shown.work.document;
        let names = tasks(document)
            .flat_map(|task| [task_key, task_draft_key].map(|key| key(&document.id, &task.id, task.round)));
        let texts = self.activities().texts(names.collect::<Vec<_>>()).await?;
        let read = |name: String| json::parse(texts.get(&name)?).ok();
        let (mut handed_in, mut drafts) = (HashMap::new(), HashMap::new());
        for task in tasks(document) {
            let saved = read(task_key(&document.id, &task.id, task.round));
            handed_in.extend(saved.and_then(|saved| Some((task.id.clone(), read_handed_in(&saved)?))));
            let draft = read(task_draft_key(&document.id, &task.id, task.round));
            drafts.extend(draft.and_then(|draft| Some((task.id.clone(), <_>::deserialize(&draft).ok()?))));
        }
        Ok(Evidence {
            session: shown.session,
            session_title: shown.title,
            presented_at: shown.at,
            work: shown.work,
            handed_in,
            drafts,
        })
    }
}

/// What the tutor said, to be read as an answer to the learner's work.
fn answer(message: &Message) -> Option<Said> {
    let at = message.timestamp().filter(|_| message.role() == Role::Assistant)?;
    let text = message.texts().map(openui::prose).collect::<Vec<_>>().join("\n\n").trim().to_owned();
    (!text.is_empty()).then_some(Said { text, at })
}
