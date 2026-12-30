//! What Keating made for the learner in one lesson.

use std::sync::Arc;

use keating_contracts::{
    document::Node,
    learning::materials::{self, Material, Saved, SavedKind},
    openui::LocalClock,
};
use keating_core::failure::{Failure, Result};
use serde_json::Value;

use crate::{Store, join_all, shown::Shown};

impl Store {
    /// Everything that a lesson left to come back to, in the order of the list beside the chat. Each of them has all
    /// that it takes to show it. It is worth reading again when `Learning::changes` counts on. `local` reads the
    /// times that a tutor wrote as the learner's own.
    pub async fn materials(&self, session: &str, local: LocalClock) -> Result<Vec<Material>> {
        let is_its = |record: &Value| record["sessionId"] == session;
        let is_part = |record: &Value| is_its(record) && record["component"].as_str().is_some_and(materials::is_listed);
        let saved = SavedKind::ALL.map(|kind| async move {
            let records = self.learning().some(kind.store(), is_its).await?;
            Ok::<Vec<_>, Failure>(records.into_iter().map(|record| Saved { kind, record }).collect())
        });
        let (shown, saved) = tokio::join!(self.shown_where(is_part, local), join_all(saved.into()));
        let (shown, saved) = (shown?, saved.into_iter().collect::<Result<Vec<_>>>()?);
        let has_task = |shown: &&Shown| {
            shown.work.as_ref().is_some_and(|work| work.document.nodes.iter().any(|node| matches!(node, Node::Task(_))))
        };
        let tasks = self.assignments(shown.iter().filter(has_task).cloned().collect()).await?;
        let parts = shown.into_iter().flat_map(|shown| {
            let work = shown.work.map(Arc::new);
            shown.parts.into_iter().map(move |part| materials::Shown {
                document: shown.id.clone(),
                node: part.node,
                component: part.component,
                at: part.at,
                written: shown.written.clone(),
                work: work.clone(),
            })
        });
        Ok(materials::gather(&parts.collect::<Vec<_>>(), &tasks, saved.concat()))
    }
}
