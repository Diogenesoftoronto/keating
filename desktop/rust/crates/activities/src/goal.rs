//! Steps towards a goal. A step that is done stays done.

use gpui::{Context, ElementId, EventEmitter, IntoElement, Render, Role, Window, div, prelude::*};
use keating_contracts::{
    activity::Deed,
    document::{Goal, Node, Progress},
};
use keating_kit::{ActiveLook as _, Glyph, named, rem};

use crate::{
    Act, Known, Working,
    parts::{part_title, step},
};

pub struct GoalView {
    goal: Goal,
    is_open: bool,
}

impl EventEmitter<Act> for GoalView {}

impl GoalView {
    pub(crate) fn new(goal: Goal, known: &Known) -> Self {
        Self { goal, is_open: known.is_open() }
    }
}

impl Working for GoalView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        if let Some(Node::Goal(goal)) = known.work.document.node(&self.goal.id) {
            self.goal = goal.clone();
        }
        self.is_open = known.is_open();
        cx.notify();
    }
}

impl Render for GoalView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (of, goal) = (cx.colours(), &self.goal);
        let done = goal.steps.iter().filter(|step| step.status == Progress::Done).count();
        let rows = goal.steps.iter().map(|part| {
            let is_done = part.status == Progress::Done;
            let act = Act {
                node: goal.id.clone(),
                deed: Deed::CompleteGoalStep { step_id: part.id.clone() },
                sentence: format!("Completed: {}", part.title),
            };
            let view = cx.weak_entity();
            div().flex().border_t_1().border_color(of.line_soft).when(is_done, |this| this.bg(of.wash)).child(
                step(ElementId::Name(format!("step {} {}", goal.id, part.id).into()), part.title.clone())
                    .done(is_done)
                    .locked(is_done || !self.is_open)
                    .on_tick(move |_, cx| drop(view.update(cx, |_, cx| cx.emit(act.clone())))),
            )
        });
        named(ElementId::Name(format!("goal {}", goal.id).into()), Role::Group, goal.title.clone())
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .child(part_title(
                Glyph::Checklist,
                goal.title.clone(),
                Some(format!("{done} of {} done", goal.steps.len())),
                cx,
            ))
            .child(div().flex().flex_col().border_b_1().border_color(of.line_soft).children(rows.collect::<Vec<_>>()))
    }
}
