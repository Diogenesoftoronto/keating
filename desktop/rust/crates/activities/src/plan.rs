//! A study plan: steps inside steps, each to be ticked off, and the next one to begin with.

use gpui::{
    AnyElement, Context, ElementId, EventEmitter, IntoElement, Render, SharedString, Window, div, prelude::*, relative,
};
use keating_contracts::{
    activity::Deed,
    document::{
        Document, Node,
        plan::{PlanItem, StudyPlan},
    },
    openui::Retention,
    text::collapse,
};
use keating_kit::{ActiveLook as _, Glyph, button, rem, still_prose};

use crate::{
    Act, Ask, Known, Working, frame,
    parts::{fact, kept, step},
};

pub struct PlanView {
    plan: StudyPlan,
    is_open: bool,
    /// It is there again when the lesson is opened another day.
    is_resumable: bool,
    is_saved: bool,
}

impl EventEmitter<Act> for PlanView {}
impl EventEmitter<Ask> for PlanView {}

impl PlanView {
    pub(crate) fn new(plan: StudyPlan, known: &Known) -> Self {
        Self {
            is_open: known.is_open(),
            is_resumable: known.work.document.retention != Some(Retention::Ephemeral),
            is_saved: known.is_saved(&plan.id),
            plan,
        }
    }

    fn title(&self) -> String {
        self.plan.title.clone().unwrap_or_else(|| PLAN.to_owned())
    }

    fn row(&self, item: &PlanItem, is_next: bool, cx: &mut Context<Self>) -> AnyElement {
        let (is_done, verb) = (item.is_done(), if item.is_done() { "Reopened" } else { "Completed" });
        let act = Act {
            node: self.plan.id.clone(),
            deed: Deed::CompletePlanItem { item_id: item.id.clone(), completed: !is_done },
            sentence: format!("{verb}: {}", item.title),
        };
        let view = cx.weak_entity();
        let name = |what: &str| ElementId::Name(format!("{what} {} {}", self.plan.id, item.id).into());
        let start = (self.is_open && is_next).then(|| {
            let ask = Ask(format!("Help me start this study plan step: {}", item.title));
            button(name("start"), "Start")
                .ghost()
                .small()
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(ask.clone())))
        });
        div()
            .flex()
            .items_center()
            .gap(rem(0.35))
            .border_t_1()
            .border_color(cx.colours().line_soft)
            .child(
                step(name("item"), item.title.clone())
                    .strong()
                    .detail(item.detail.clone())
                    .done(is_done)
                    .locked(!self.is_open)
                    .on_tick(move |_, cx| drop(view.update(cx, |_, cx| cx.emit(act.clone())))),
            )
            .children(item.estimated_minutes.map(|minutes| fact(format!("{minutes} min"), cx).flex_none()))
            .children(start)
            .into_any_element()
    }

    fn rows(&self, items: &[PlanItem], next: Option<&str>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut rows = Vec::new();
        for item in items {
            rows.push(self.row(item, next == Some(&item.id), cx));
            if !item.children.is_empty() {
                let inside = self.rows(&item.children, next, cx);
                rows.push(div().pl(rem(0.72)).children(inside).into_any_element());
            }
        }
        rows
    }
}

const PLAN: &str = "Study plan";

impl Working for PlanView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        if let Some(Node::StudyPlan(plan)) = known.work.document.node(&self.plan.id) {
            *self = Self::new(plan.clone(), known);
        }
        cx.notify();
    }
}

impl Render for PlanView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let steps = self.plan.all_items().filter(|item| item.children.is_empty());
        let (done, left): (Vec<_>, Vec<_>) = steps.partition(|item| item.is_done());
        let (count, next) = (done.len() + left.len(), left.first().map(|item| item.id.clone()));
        let done = done.len();
        let title = self.title();
        let overview = self.plan.overview.clone().filter(|overview| !overview.trim().is_empty()).map(|overview| {
            let id = SharedString::from(format!("overview {}", self.plan.id));
            still_prose(id, overview, cx).text_size(rem(0.6)).line_height(relative(1.5))
        });
        let save = if self.is_saved {
            kept("Saved to Materials", cx).into_any_element()
        } else {
            let act = Act { node: self.plan.id.clone(), deed: Deed::SaveArtifact, sentence: format!("Saved {title}") };
            button("save plan", "Save to Materials")
                .primary()
                .small()
                .disabled(!self.is_open)
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(act.clone())))
                .into_any_element()
        };
        let rows = self.rows(&self.plan.items, next.as_deref(), cx);
        frame(Glyph::Route, PLAN)
            .title(title)
            .tool(fact(format!("{done} of {count}"), cx))
            .children(overview)
            .child(div().flex().flex_col().children(rows))
            .footer(fact(if self.is_resumable { "Resumable plan" } else { "Kept in this session" }, cx))
            .footer(div().flex_1())
            .footer(save)
    }
}

/// Whether the title and the description of a document say the same as the one plan in it. The plan's frame shows
/// them already then. The rule of `web/src/keating/openui/plan-frame-copy.ts`.
pub(crate) fn repeats(document: &Document) -> (bool, bool) {
    let mut plans = document.nodes.iter().filter_map(|node| match node {
        Node::StudyPlan(plan) if !plan.items.is_empty() => Some(plan),
        _ => None,
    });
    let (Some(plan), None) = (plans.next(), plans.next()) else { return (false, false) };
    let title = plan_title(document.title.as_deref().unwrap_or_default());
    let description = collapse(document.description.as_deref().unwrap_or_default());
    (
        !title.is_empty() && title == plan_title(plan.title.as_deref().unwrap_or(PLAN)),
        !description.is_empty() && description == collapse(plan.overview.as_deref().unwrap_or_default()),
    )
}

/// A title without the words that say it is a plan.
fn plan_title(title: &str) -> String {
    let title = collapse(title).to_lowercase();
    let mut rest = title.as_str();
    for start in ["study plan", "lesson plan"] {
        if let Some(after) = rest.strip_prefix(start) {
            let after = after.strip_prefix(" for").unwrap_or(after);
            let cut = [":", "—"].iter().find_map(|mark| after.trim_start().strip_prefix(mark)).map(str::trim_start);
            let cut = cut.or_else(|| [" – ", " - ", " "].iter().find_map(|mark| after.strip_prefix(mark)));
            rest = cut.unwrap_or(rest);
            break;
        }
    }
    for end in ["study plan", "lesson plan"] {
        if let Some(before) = rest.strip_suffix(end) {
            let cut = [":", "–", "—"].iter().find_map(|mark| before.trim_end().strip_suffix(mark)).map(str::trim_end);
            let cut = cut.or_else(|| [" - ", " "].iter().find_map(|mark| before.strip_suffix(mark)));
            rest = cut.unwrap_or(rest);
            break;
        }
    }
    rest.to_owned()
}

#[cfg(test)]
mod tests {
    use super::plan_title;

    /// The answers of the web app's rule to the same titles.
    #[test]
    fn a_title_without_the_word_plan() {
        for (title, rest) in [
            ("Study plan: Tides", "tides"),
            ("Study plan for: Tides", "tides"),
            ("Lesson plan for Tides", "tides"),
            ("Study plan — Tides", "tides"),
            ("Study Plan – Tides", "tides"),
            ("Study plan - Tides", "tides"),
            ("Tides  Study Plan", "tides"),
            ("Tides: study plan", "tides"),
            ("Tides - lesson plan", "tides"),
            ("Study plan", "study plan"),
            ("Study plans of the past", "study plans of the past"),
            ("Tides", "tides"),
            ("", ""),
        ] {
            assert_eq!(plan_title(title), rest, "{title}");
        }
    }
}
