//! One study plan: its steps as the lesson shows them, what the tutor would change, and what was changed before.

use gpui::{
    AnyElement, AppContext as _, Context, Entity, FontWeight, IntoElement, Render, Role, SharedString, Subscription,
    Window, div, prelude::*,
};
use keating_activities::{Act, Activity, Ask, Known};
use keating_contracts::{
    document::{Document, Node, plan::PlanItem},
    learning::plans::{self, Change, Plan},
};
use keating_frame::{ActiveKeating as _, Place, go, leave, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, empty, glyph, heading, hint, icon, icon_button, named, rem,
    warning, words,
};
use keating_tutor::plans::{self as changes, Proposal, Status};

use crate::{
    GOALS, SCREEN,
    behind::{Behind, BehindEvent},
    desk::Desk,
    dues::day_and_time,
    goals::plan_title,
    parts, talk,
};

const GONE: &str = "The lesson that made this plan does not have it any more, so nothing can be ticked off here. You can \
                    still read it.";
const NOT_YET: &str = "The lesson of this plan is still being opened. Try it again in a moment.";
const NOT_DECIDED: &str = "Your answer could not be saved. Try it again.";

pub struct PlanPage {
    desk: Entity<Desk>,
    /// The name of the document with the plan.
    id: String,
    behind: Option<Entity<Behind>>,
    activity: Option<Entity<Activity>>,
    /// The revision that the activity shows.
    revision: u64,
    /// The proposal that is being answered.
    deciding: Option<String>,
    shows_before: bool,
    _watching: Vec<Subscription>,
}

impl PlanPage {
    pub fn new(desk: Entity<Desk>, id: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // A lesson can have changed the plan since the last look.
        desk.update(cx, |desk, cx| desk.read_again(cx));
        let watching = vec![cx.observe_in(&desk, window, |this, _, window, cx| {
            this.follow(window, cx);
            cx.notify();
        })];
        let mut this = Self {
            desk,
            id,
            behind: None,
            activity: None,
            revision: 0,
            deciding: None,
            shows_before: false,
            _watching: watching,
        };
        this.follow(window, cx);
        this
    }

    fn entry<'a>(&self, cx: &'a gpui::App) -> Option<&'a Plan> {
        self.desk.read(cx).plans.iter().find(|plan| plan.work.document.id == self.id)
    }

    /// Shows the plan as it is saved now, whoever changed it.
    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(plan) = self.entry(cx).cloned() else { return };
        let revision = plan.work.document.revision;
        if let Some(behind) = &self.behind {
            behind.update(cx, |behind, cx| behind.catch_up(revision, cx));
            return;
        }
        let known = Known { work: plan.work.clone(), grades: Vec::new(), session: plan.session.clone() };
        let activity = cx.new(|cx| Activity::new(known, window, cx));
        let behind = cx.new(|cx| Behind::new(&plan.session, self.id.clone(), GONE, cx));
        self._watching.extend([
            cx.subscribe(&activity, |this, _, act: &Act, cx| this.act(act.clone(), cx)),
            cx.subscribe_in(&activity, window, |this, _, ask: &Ask, window, cx| {
                let session = this.entry(cx).map(|plan| plan.session.clone());
                talk::suggest(session.as_deref(), &ask.0, window, cx);
            }),
            cx.observe(&behind, |this, _, cx| {
                this.take(false, cx);
                cx.notify();
            }),
            cx.subscribe(&behind, |this, _, event: &BehindEvent, cx| this.hear(event, cx)),
        ]);
        (self.activity, self.behind, self.revision) = (Some(activity), Some(behind), revision);
    }

    /// Gives the activity what the lesson has.
    fn take(&mut self, is_new: bool, cx: &mut Context<Self>) {
        let work = self.behind.as_ref().and_then(|behind| behind.read(cx).work(cx)).cloned();
        let session = self.entry(cx).map(|plan| plan.session.clone()).unwrap_or_default();
        let (Some(work), Some(activity)) = (work, &self.activity) else { return };
        if is_new || work.document.revision > self.revision {
            self.revision = work.document.revision;
            activity.update(cx, |activity, cx| activity.take(Known { work, grades: Vec::new(), session }, cx));
        }
    }

    fn act(&mut self, act: Act, cx: &mut Context<Self>) {
        let Some((behind, activity)) = self.behind.clone().zip(self.activity.clone()) else { return };
        if behind.read(cx).work(cx).is_none() {
            let reason = behind.read(cx).trouble().cloned().unwrap_or_else(|| NOT_YET.into());
            activity.update(cx, |activity, cx| activity.refuse(reason, cx));
            return;
        }
        behind.update(cx, |behind, cx| behind.act(act.node, act.deed, act.sentence, cx));
    }

    fn hear(&mut self, event: &BehindEvent, cx: &mut Context<Self>) {
        match event {
            BehindEvent::Kept => self.take(true, cx),
            BehindEvent::Refused => {
                let reason = self.behind.as_ref().and_then(|behind| behind.read(cx).trouble().cloned());
                if let Some((reason, activity)) = reason.zip(self.activity.as_ref()) {
                    activity.update(cx, |activity, cx| activity.refuse(reason, cx));
                }
            }
            BehindEvent::Answered => {}
        }
        self.desk.update(cx, |desk, cx| desk.read_again(cx));
    }

    fn decide(&mut self, id: String, agrees: bool, cx: &mut Context<Self>) {
        let store = cx.keating().store.clone();
        self.deciding = Some(id.clone());
        let settling = work(async move { changes::settle(&store, &id, agrees).await }, cx);
        cx.spawn(async move |this, cx| {
            let settled = settling.await;
            this.update(cx, |this, cx| {
                this.deciding = None;
                this.desk.update(cx, |desk, cx| {
                    match settled {
                        Ok(Some(Status::Accepted)) => desk.say("Accepted. The plan is updated.", cx),
                        Ok(Some(Status::Declined)) => desk.say("Declined. The plan is unchanged.", cx),
                        Ok(_) => {
                            desk.complain("The plan changed since this was proposed, so it no longer applies.", cx);
                        }
                        Err(failure) => desk.complain(sentence(failure, NOT_DECIDED), cx),
                    }
                    desk.read_again(cx);
                });
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn proposal(&self, plan: &Plan, proposal: &Proposal, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let title = proposal.change.about(&plan.work.document);
        let items = proposal.change.items();
        let asks = match &proposal.change {
            changes::Change::CompleteItem { .. } => format!("Mark “{title}” as done"),
            changes::Change::InsertPrerequisite { .. } => format!("Add a prerequisite before “{title}”"),
            changes::Change::ExpandItem { .. } => format!("Split “{title}” into {}", parts::count(items.len(), "step")),
        };
        let is_busy = self.deciding.is_some();
        let answer = |label: &'static str, agrees: bool| {
            let id = proposal.id.clone();
            button(SharedString::from(format!("{label} {id}")), label)
                .small()
                .disabled(is_busy)
                .on_click(cx.listener(move |this, _, _, cx| this.decide(id.clone(), agrees, cx)))
        };
        named(
            SharedString::from(format!("proposal {}", proposal.id)),
            Role::Group,
            format!("Proposed plan change: {asks}"),
        )
        .group(glyph::HOST)
        .flex()
        .flex_col()
        .gap(rem(0.3))
        .p(rem(0.8))
        .border_l_2()
        .border_color(of.amber)
        .bg(of.wash)
        .child(
            div()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .child(icon(Glyph::Tree).size(14.0))
                .child(hint("Proposed plan change", cx)),
        )
        .child(heading(2, asks, cx).ui(0.7, cx))
        .children(items.iter().map(|item| {
            let detail = item.detail.clone().map(|detail| words(detail).text_color(of.ink_soft));
            line(Glyph::Plus, item.title.clone(), cx).children(detail)
        }))
        .child(
            div()
                .flex()
                .gap(rem(0.4))
                .child(answer("Accept", true).primary().glyph(Glyph::Check))
                .child(answer("Decline", false).ghost().glyph(Glyph::X)),
        )
    }

    fn changes(&self, plan: &Plan, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let panel = parts::panel(cx).p(rem(0.8)).gap(rem(0.45)).child(
            div()
                .group(glyph::HOST)
                .flex()
                .items_center()
                .gap(rem(0.25))
                .child(icon(Glyph::Clock).size(14.0))
                .child(heading(2, "What changed", cx).ui(0.7, cx)),
        );
        let Some(last) = plan.changes.last() else {
            let none = "No earlier revision yet. Changes Keating makes to this plan, or that you accept, will be listed \
                        here.";
            return panel.child(words(none).text_color(of.ink_soft));
        };
        let entries = plan.changes.iter().rev().enumerate().map(|(index, change)| self.change(change, index, plan, cx));
        let entries: Vec<_> = entries.collect();
        let label = if self.shows_before { "Hide the plan before" } else { "Show the plan as it was before" };
        let before =
            button("before", label).ghost().small().glyph(Glyph::Eye).on_click(cx.listener(|this, _, _, cx| {
                this.shows_before = !this.shows_before;
                cx.notify();
            }));
        panel
            .child(named("changes", Role::List, "Changes, newest first").flex().flex_col().children(entries))
            .child(difference(last, &plan.work.document, cx))
            .child(div().flex().child(before))
            .children(self.shows_before.then(|| {
                let label = format!("The plan before the last change, revision {}", last.before.revision);
                let items = last.before.nodes.iter().filter_map(|node| match node {
                    Node::StudyPlan(plan) => Some(rows(&plan.items, 0, cx)),
                    _ => None,
                });
                named("plan-before", Role::Group, label).pl(rem(0.8)).children(items.flatten().collect::<Vec<_>>())
            }))
    }

    fn change(&self, change: &Change, index: usize, plan: &Plan, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let who = if change.was_agreed { "Accepted by you" } else { "Changed by Keating" };
        let when = day_and_time(change.at);
        named(
            SharedString::from(format!("change {}", change.revision)),
            Role::ListItem,
            parts::sentences([change.summary.as_str(), who, when.as_str()]),
        )
        .aria_position_in_set(index + 1)
        .aria_size_of_set(plan.changes.len())
        .flex()
        .flex_wrap()
        .items_center()
        .gap_x(rem(0.5))
        .py(rem(0.25))
        .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
        .child(words(change.summary.clone()).font_weight(FontWeight::MEDIUM))
        .child(hint(format!("{who}, {when}"), cx))
    }
}

/// How the plan now differs from the one before its last change.
fn difference(last: &Change, now: &Document, cx: &gpui::App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let differs = plans::compare(&last.before, now);
    let added = differs.added.iter().map(|item| (Glyph::Plus, item.title.clone())).collect();
    let removed = differs.removed.iter().map(|item| (Glyph::Minus, item.title.clone())).collect();
    let renamed = differs.retitled.iter().map(|item| (Glyph::Edit, format!("“{}” is now “{}”", item.from, item.to)));
    let moved = differs.status_changed.iter();
    let moved = moved.map(|item| {
        (Glyph::Right, format!("{}: from {} to {}", item.title, item.from.to_lowercase(), item.to.to_lowercase()))
    });
    let groups: [(&str, Vec<(Glyph, String)>); 4] =
        [("Added", added), ("Removed", removed), ("Renamed", renamed.collect()), ("Progress", moved.collect())];
    let groups = groups.into_iter().filter(|(_, entries)| !entries.is_empty()).map(|(title, entries)| {
        named(SharedString::from(format!("difference {title}")), Role::Group, title)
            .flex()
            .flex_col()
            .gap(rem(0.08))
            .child(hint(title, cx))
            .children(entries.into_iter().map(|(sign, entry)| line(sign, entry, cx)))
    });
    let groups: Vec<_> = groups.collect();
    div()
        .flex()
        .flex_col()
        .gap(rem(0.35))
        .pt(rem(0.4))
        .border_t_1()
        .border_color(of.line_soft)
        .child(heading(3, "Now, compared with before the last change", cx).text_size(rem(0.625)))
        .children(differs.unchanged.then(|| words("No step differs.").text_color(of.ink_soft)))
        .children(groups)
}

fn line(sign: Glyph, entry: String, cx: &gpui::App) -> gpui::Div {
    div()
        .flex()
        .items_start()
        .gap(rem(0.3))
        .child(div().flex_none().mt(rem(0.1)).text_color(cx.colours().ink_soft).child(icon(sign).size(13.0)))
        .child(words(entry).min_w_0())
}

/// The steps of a plan that nobody can work with any more.
fn rows(items: &[PlanItem], depth: usize, cx: &gpui::App) -> Vec<AnyElement> {
    let row = |item: &PlanItem| {
        let sign = if item.is_done() { Glyph::Check } else { Glyph::Ring };
        let entry = format!("{} ({})", item.title, plans::status_label(item.status).to_lowercase());
        let this = line(sign, entry, cx).pl(rem(0.72 * depth as f32)).into_any_element();
        [this].into_iter().chain(rows(&item.children, depth + 1, cx))
    };
    items.iter().flat_map(row).collect()
}

impl Render for PlanPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let plan = self.entry(cx).cloned();
        let title = plan.as_ref().and_then(plan_title);
        let bar = match title {
            Some(title) => app_bar("Study plan").subtitle(title),
            None => app_bar("Study plan"),
        };
        let bar = bar.start(
            icon_button("back", Glyph::Left, "Back to your goals")
                .on_click(|_, window, cx| leave(Place::new(SCREEN.path, GOALS), window, cx)),
        );
        let page = parts::page(&format!("plan {}", self.id), &self.desk, cx).for_reading();
        let page = match (parts::not_read(&self.desk, cx), plan) {
            (Some(waiting), _) => page.child(waiting),
            (None, None) => page.child(
                empty("This plan is gone")
                    .sentence("Its lesson was removed, and the plan with it. Everything else is one step back."),
            ),
            (None, Some(plan)) => {
                let desk = self.desk.read(cx);
                let proposals = desk.proposals.iter().filter(|proposal| proposal.document_id == self.id);
                let proposals: Vec<_> = proposals.map(|proposal| self.proposal(&plan, proposal, cx)).collect();
                let trouble = self.behind.as_ref().and_then(|behind| behind.read(cx).trouble().cloned());
                let session = plan.session.clone();
                let open = button("open-lesson", "Open in session").line().glyph(Glyph::Message);
                let open = open.on_click(move |_, window, cx| go(Place::new("lesson", session.clone()), window, cx));
                let from = plan.session_title.as_ref().map(|title| hint(format!("From “{title}”"), cx));
                page.children(proposals)
                    .children(self.activity.clone())
                    .children(trouble.map(|trouble| warning(trouble, cx)))
                    .child(div().flex().items_center().gap(rem(0.5)).child(open).children(from))
                    .child(self.changes(&plan, cx))
            }
        };
        div().size_full().flex().flex_col().child(bar).child(page).children(parts::notice(&self.desk, cx))
    }
}
