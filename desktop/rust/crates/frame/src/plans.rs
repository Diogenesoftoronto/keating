//! Changes of a study plan that the tutor proposes, when the learner wants to be asked first.

use gpui::{App, SharedString, Task};
use keating_contracts::openui::tags::{self, TagKind};
use keating_core::failure::Result;
pub use keating_tutor::plans::{Change, Item, Proposal, Status};
use serde::Deserialize as _;

use crate::{ActiveKeating as _, Lessons, ToolUse, work};

/// The change that the tutor proposed with this tool, if it did.
pub fn proposed(tool: &ToolUse) -> Option<Proposal> {
    let mut found = tool.result.as_ref()?.texts().flat_map(tags::split).filter_map(|part| match part {
        tags::Part::Tag(tag) if tag.kind == TagKind::PlanRevision => tag.data(),
        _ => None,
    });
    Proposal::deserialize(&found.next()?).ok()
}

/// How a proposal stands now. The lesson has it as it stood when the tutor made it.
pub fn status(proposal: &Proposal, cx: &App) -> Status {
    keating_tutor::plans::proposal(&cx.keating().store, &proposal.id).map_or(proposal.status, |saved| saved.status)
}

/// The title of the step that a change is about. Its name stands for it while the plan is not open.
pub fn about(proposal: &Proposal, cx: &App) -> SharedString {
    let plan = Lessons::exercises(&proposal.document_id, cx).find_map(|exercise| exercise.read(cx).work().cloned());
    let name = match &proposal.change {
        Change::CompleteItem { item_id } | Change::ExpandItem { item_id, .. } => item_id,
        Change::InsertPrerequisite { before_item_id, .. } => before_item_id,
    };
    plan.map_or_else(|| name.clone(), |plan| proposal.change.about(&plan.document).to_owned()).into()
}

/// The learner agrees, or does not. A plan that is open shows the change at once.
pub fn settle(proposal: &Proposal, agrees: bool, cx: &mut App) -> Task<Result<Status>> {
    let (store, id, plan) = (cx.keating().store.clone(), proposal.id.clone(), proposal.document_id.clone());
    let settling = work(async move { keating_tutor::plans::settle(&store, &id, agrees).await }, cx);
    cx.spawn(async move |cx| {
        let status = settling.await?;
        cx.update(|cx| Lessons::read_again(&plan, cx));
        // One that Keating does not know any more can change nothing.
        Ok(status.unwrap_or(Status::Stale))
    })
}
