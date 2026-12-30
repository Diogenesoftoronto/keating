//! A change of a study plan that the tutor proposes. The learner accepts it, or the plan stays as it is.

use gpui::{
    App, AsyncApp, Context, IntoElement, Render, Role, SharedString, WeakEntity, Window, div, prelude::*, relative,
};
use keating_activities::frame;
use keating_frame::{
    plans::{self, Change, Proposal, Status},
    sentence,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, named, rem, warning};

pub(crate) struct PlanChange {
    proposal: Proposal,
    /// The step that it is about, by its title.
    about: SharedString,
    status: Status,
    is_busy: bool,
    trouble: Option<SharedString>,
}

impl PlanChange {
    pub(crate) fn new(proposal: Proposal, cx: &App) -> Self {
        let (about, status) = (plans::about(&proposal, cx), plans::status(&proposal, cx));
        Self { proposal, about, status, is_busy: false, trouble: None }
    }

    fn settle(&mut self, agrees: bool, cx: &mut Context<Self>) {
        (self.is_busy, self.trouble) = (true, None);
        let settling = plans::settle(&self.proposal, agrees, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx: &mut AsyncApp| {
            let settled = settling.await;
            this.update(cx, |this, cx| {
                this.is_busy = false;
                match settled {
                    Ok(status) => this.status = status,
                    Err(failure) => {
                        this.trouble = Some(sentence(failure, "This could not be saved. The plan is unchanged."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn title(&self) -> String {
        let about = &self.about;
        match &self.proposal.change {
            Change::CompleteItem { .. } => format!("Mark “{about}” as done"),
            Change::InsertPrerequisite { .. } => format!("Add a prerequisite before “{about}”"),
            Change::ExpandItem { children, .. } => format!("Split “{about}” into {} steps", children.len()),
        }
    }
}

impl Render for PlanChange {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let items =
            self.proposal.change.items().iter().map(|item| {
                div()
                    .flex()
                    .flex_col()
                    .py(rem(0.24))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .child(div().ui(0.6, cx).line_height(relative(1.45)).child(item.title.clone()))
                    .children(item.detail.clone().map(|detail| {
                        div().mono(0.5, cx).line_height(relative(1.5)).text_color(of.ink_soft).child(detail)
                    }))
            });
        let items: Vec<_> = items.collect();
        let card = frame(Glyph::Tree, "Proposed plan change")
            .title(self.title())
            .children((!items.is_empty()).then(|| div().flex().flex_col().children(items)))
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)));
        let said = match self.status {
            Status::Pending => {
                let answer = |id: &'static str, label, agrees, cx: &mut Context<Self>| {
                    let answer = button(id, label).small().disabled(self.is_busy);
                    answer.on_click(cx.listener(move |this, _, _, cx| this.settle(agrees, cx)))
                };
                return card
                    .footer(div().flex_1())
                    .footer(answer("decline", "Decline", false, cx).ghost())
                    .footer(answer("accept", "Accept", true, cx).primary().glyph(Glyph::Check));
            }
            Status::Accepted => "Accepted. The plan is updated.",
            Status::Declined => "Declined. The plan is unchanged.",
            Status::Stale => "The plan changed since this was proposed, so it no longer applies.",
        };
        card.footer(named("settled", Role::Status, said).mono(0.5, cx).text_color(of.ink_soft).child(said))
    }
}
