//! What the learner works towards: their goals with the steps to them, and the study plans that their lessons made.

use std::collections::HashSet;

use gpui::{Context, Entity, FontWeight, IntoElement, Render, Role, SharedString, Window, div, prelude::*};
use keating_contracts::learning::{goals::progress, plans::Plan};
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, chip, empty, glyph, heading, hint, icon, icon_button, meter,
    named, rem, words,
};
use serde_json::Value;

use crate::{GOALS, PLAN, desk::Desk, dues::date_in_words, parts, screen::show, talk};

const NO_GOALS: &str = "Tell your tutor in a lesson what you want to be able to do, and it will work out the steps with \
                        you. They stand here afterwards, with the one that comes next.";
const NO_PLANS: &str = "When a lesson gives you a study plan, it is listed here with how far you are in it.";
const FIRST_WORDS: &str = "I want to set a goal. I would like to be able to ";
const NOT_KEPT: &str = "This step could not be saved. Try it again.";

pub struct Goals {
    desk: Entity<Desk>,
    /// The goals of which every step is shown in full.
    opened: HashSet<String>,
}

fn text<'a>(record: &'a Value, field: &str) -> &'a str {
    record[field].as_str().unwrap_or_default().trim()
}

fn kind(step: &Value) -> &'static str {
    match text(step, "kind") {
        "practice" => "Practice",
        "project" => "Project",
        "milestone" => "Milestone",
        "reflection" => "Reflect",
        _ => "Concept",
    }
}

/// The state of a step in words, the state after it, and its sign.
fn state(step: &Value) -> (&'static str, &'static str, Glyph) {
    match text(step, "status") {
        "done" => ("done", "not_started", Glyph::Check),
        "in_progress" => ("in progress", "done", Glyph::Pen),
        _ if matches!(text(step, "kind"), "milestone" | "project") => ("not started", "in_progress", Glyph::Flag),
        _ => ("not started", "in_progress", Glyph::Ring),
    }
}

impl Goals {
    pub fn new(desk: Entity<Desk>, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        // A lesson can have proposed a change to a plan since the last look.
        desk.update(cx, |desk, cx| desk.read_again(cx));
        Self { desk, opened: HashSet::new() }
    }

    fn advance(&self, goal: &str, step: &str, status: &'static str, cx: &mut Context<Self>) {
        let (store, goal, step) = (cx.keating().store.clone(), goal.to_owned(), step.to_owned());
        let saving =
            work(async move { store.learning().at_once().set_goal_step(&goal, &step, status).await.map(drop) }, cx);
        let desk = self.desk.downgrade();
        cx.spawn(async move |_, cx| {
            if let Err(failure) = saving.await {
                desk.update(cx, |desk, cx| desk.complain(sentence(failure, NOT_KEPT), cx)).ok();
            }
        })
        .detach();
    }

    fn goal(&self, goal: &Value, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (id, title) = (text(goal, "id").to_owned(), text(goal, "title").to_owned());
        let steps = goal["steps"].as_array().map_or(&[][..], Vec::as_slice);
        let far = progress(goal);
        let next = far.next_step.map(|step| text(step, "id"));
        let is_open = self.opened.contains(&id);
        let state = match text(goal, "status") {
            "completed" => Some("Done"),
            "paused" => Some("Paused"),
            _ => None,
        };
        let rows: Vec<_> = steps
            .iter()
            .enumerate()
            .map(|(index, step)| self.step(goal, step, index, next == Some(text(step, "id")), is_open, cx))
            .collect();
        let count = format!("{} of {} steps done", far.done, far.total);
        let more = (steps.len() > 1).then(|| {
            let label = if is_open { "Show less" } else { "Show every step in full" };
            button(SharedString::from(format!("steps of {id}")), label).ghost().small().on_click(cx.listener({
                let id = id.clone();
                move |this, _, _, cx| {
                    if !this.opened.remove(&id) {
                        this.opened.insert(id.clone());
                    }
                    cx.notify();
                }
            }))
        });
        let line = |label: &'static str, words: String| {
            (!words.is_empty()).then(|| keating_kit::words(format!("{label}{words}")).text_color(of.ink_soft))
        };
        named(SharedString::from(format!("goal {id}")), Role::Article, format!("Goal: {title}. {count}."))
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .p(rem(0.8))
            .framed(of.line)
            .bg(of.card)
            .child(
                div()
                    .group(glyph::HOST)
                    .flex()
                    .items_center()
                    .gap(rem(0.35))
                    .child(div().flex_none().text_color(of.green_deep).child(icon(Glyph::Target).size(17.0)))
                    .child(heading(2, title, cx).flex_1().min_w_0().ui(0.8, cx))
                    .children(state.map(|state| chip(SharedString::from(format!("state of {id}")), state))),
            )
            .children(line("", text(goal, "description").to_owned()))
            .children(line("Why: ", text(goal, "motivation").to_owned()))
            .children(line("By ", date_in_words(text(goal, "targetDate"))))
            .children((far.total > 0).then(|| {
                let (done, all) = (far.done as f32, far.total as f32);
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.5))
                    .child(meter(format!("Progress towards {}", text(goal, "title")), done, all, of.green, cx))
                    .child(words(count).flex_none().mono(0.5048, cx).text_color(of.ink_soft))
            }))
            .child(
                named(SharedString::from(format!("list of {id}")), Role::List, "Steps")
                    .flex()
                    .flex_col()
                    .children(rows),
            )
            .children(more.map(|more| div().flex().child(more)))
    }

    fn step(
        &self,
        goal: &Value,
        step: &Value,
        index: usize,
        is_next: bool,
        is_open: bool,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (goal_id, id, title) = (text(goal, "id"), text(step, "id"), text(step, "title"));
        let (state, after, sign) = state(step);
        let is_done = state == "done";
        let in_full = is_next || is_open;
        let mark = icon_button(
            SharedString::from(format!("mark {goal_id} {id}")),
            sign,
            format!("Mark step “{title}”, currently {state}"),
        )
        .small()
        .bordered()
        .pressed(is_done)
        .on_click(cx.listener({
            let (goal, step) = (goal_id.to_owned(), id.to_owned());
            move |this, _, _, cx| this.advance(&goal, &step, after, cx)
        }));
        let start = is_next.then(|| {
            let session = goal["sessionId"].as_str().map(str::to_owned);
            let ask = format!("Help me start this step of my goal “{}”: {title}", text(goal, "title"));
            let label = if state == "in progress" { "Go on" } else { "Start" };
            button(SharedString::from(format!("start {goal_id}")), label)
                .primary()
                .small()
                .after(Glyph::Right)
                .on_click(move |_, window, cx| talk::suggest(session.as_deref(), &ask, window, cx))
        });
        let description = Some(text(step, "description")).filter(|words| in_full && !words.is_empty());
        let criteria = step["successCriteria"].as_array().into_iter().flatten().filter_map(Value::as_str);
        let criteria: Vec<_> = criteria
            .filter(|_| in_full)
            .map(|criterion| {
                div()
                    .flex()
                    .items_start()
                    .gap(rem(0.25))
                    .child(
                        div().flex_none().mt(rem(0.1)).text_color(of.ink_faint).child(icon(Glyph::Target).size(12.0)),
                    )
                    .child(words(criterion.to_owned()).flex_1().min_w_0())
            })
            .collect();
        let said = [Some(title), is_next.then_some("Next"), Some(kind(step)), Some(state)];
        named(
            SharedString::from(format!("step {goal_id} {id}")),
            Role::ListItem,
            parts::sentences(said.into_iter().flatten()),
        )
        .aria_position_in_set(index + 1)
        .aria_size_of_set(goal["steps"].as_array().map_or(0, Vec::len))
        .flex()
        .items_start()
        .gap(rem(0.45))
        .py(rem(0.35))
        .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
        .child(mark)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(rem(0.15))
                .pt(rem(0.08))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap_x(rem(0.4))
                        .child(
                            words(format!("{}. {title}", index + 1))
                                .when(is_next, |this| this.font_weight(FontWeight::SEMIBOLD))
                                .when(is_done, |this| this.text_color(of.ink_soft)),
                        )
                        .child(hint(kind(step), cx))
                        .children((!is_next && state == "in progress").then(|| hint("In progress", cx)))
                        .children(is_next.then(|| {
                            let label = if state == "in progress" { "Next, in progress" } else { "Next" };
                            words(label).mono(0.5048, cx).text_color(of.green_deep)
                        })),
                )
                .children(description.map(|text| words(text.to_owned()).text_color(of.ink_soft)))
                .children((!criteria.is_empty()).then(|| {
                    div()
                        .ui(0.5769, cx)
                        .text_color(of.ink_soft)
                        .flex()
                        .flex_col()
                        .gap(rem(0.08))
                        .child(hint("You are there when", cx))
                        .children(criteria)
                })),
        )
        .children(start.map(|start| div().flex_none().child(start)))
    }

    fn plan(&self, plan: &Plan, index: usize, cx: &Context<Self>) -> Option<impl IntoElement + use<>> {
        let (of, desk) = (cx.colours(), self.desk.read(cx));
        let id = plan.work.document.id.clone();
        let title = plan_title(plan)?;
        let (done, all) = plan.progress();
        let waiting = desk.proposals.iter().filter(|proposal| proposal.document_id == id).count();
        let mut facts = vec![format!("{done} of {all} done")];
        facts.extend(plan.next().map(|next| format!("Next: {}", next.title)));
        facts.push(format!("Changed {}", parts::ago(plan.changed_at(), desk.now)));
        facts.extend(plan.session_title.iter().map(|title| format!("From “{title}”")));
        let asks = (waiting > 0).then(|| match waiting {
            1 => "1 proposed change waits for you".to_owned(),
            many => format!("{many} proposed changes wait for you"),
        });
        let said = [title.as_str()].into_iter().chain(asks.as_deref()).chain(facts.iter().map(String::as_str));
        let place = format!("{PLAN}/{id}");
        let open = button(SharedString::from(format!("open plan {id}")), "Open plan").line().small();
        let open = open.after(Glyph::Right).on_click(move |_, window, cx| show(place.clone(), window, cx));
        Some(
            named(SharedString::from(format!("plan {id}")), Role::ListItem, parts::sentences(said))
                .aria_position_in_set(index + 1)
                .aria_size_of_set(desk.plans.len())
                .group(glyph::HOST)
                .flex()
                .items_center()
                .gap(rem(0.8))
                .px(rem(0.8))
                .py(rem(0.5))
                .when(index > 0, |this| this.border_t_1().border_color(of.line_soft))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(rem(0.12))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(rem(0.3))
                                .child(div().flex_none().child(icon(Glyph::Route).size(16.0)))
                                .child(heading(3, title, cx).min_w_0().text_size(rem(0.7))),
                        )
                        .children(asks.map(|asks| words(asks).text_color(of.amber).font_weight(FontWeight::SEMIBOLD)))
                        .child(
                            div()
                                .ui(0.5529, cx)
                                .text_color(of.ink_soft)
                                .flex()
                                .flex_wrap()
                                .gap_x(rem(0.55))
                                .children(facts.into_iter().map(words)),
                        ),
                )
                .child(div().flex_none().child(open)),
        )
    }
}

/// What a plan is called: its own title, or that of what it is a part of.
pub fn plan_title(plan: &Plan) -> Option<String> {
    let node = plan.plan()?;
    let titles = [node.title.as_deref(), plan.work.document.title.as_deref()];
    let title = titles.into_iter().flatten().map(str::trim).find(|title| !title.is_empty());
    Some(title.unwrap_or("Study plan").to_owned())
}

impl Render for Goals {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = parts::page(GOALS, &self.desk, cx);
        let page = match parts::not_read(&self.desk, cx) {
            Some(waiting) => page.child(waiting),
            None => {
                let desk = self.desk.read(cx);
                let goals: Vec<_> = desk.goals.iter().map(|goal| self.goal(goal, cx).into_any_element()).collect();
                let plans: Vec<_> =
                    desk.plans.iter().enumerate().filter_map(|(index, plan)| self.plan(plan, index, cx)).collect();
                let set = button("set-goal", if goals.is_empty() { "Set a goal" } else { "Set another goal" })
                    .glyph(Glyph::Target)
                    .on_click(|_, window, cx| talk::suggest(None, FIRST_WORDS, window, cx));
                let has_goals = !goals.is_empty();
                page.children((!has_goals).then(|| empty("No goals yet").glyph(Glyph::Target).sentence(NO_GOALS)))
                    .children(goals)
                    .child(div().flex().when(!has_goals, |this| this.justify_center()).child(set))
                    .child(
                        parts::panel(cx)
                            .child(
                                div()
                                    .px(rem(0.8))
                                    .py(rem(0.6))
                                    .border_b_1()
                                    .border_color(cx.colours().line)
                                    .child(heading(2, "Study plans", cx).ui(0.8, cx)),
                            )
                            .child(if plans.is_empty() {
                                words(NO_PLANS).p(rem(0.8)).text_color(cx.colours().ink_soft).into_any_element()
                            } else {
                                named("plans", Role::List, "Study plans").children(plans).into_any_element()
                            }),
                    )
            }
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar("Coming up"))
            .child(parts::tabs(GOALS, &self.desk, cx))
            .child(page)
            .children(parts::notice(&self.desk, cx))
    }
}
