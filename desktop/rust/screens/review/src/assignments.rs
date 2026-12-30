//! The list of work that lessons gave the learner: what is open first, and what they handed in below it.

use gpui::{Context, Entity, IntoElement, Render, Role, SharedString, Window, div, prelude::*, relative};
use keating_contracts::{
    document::task::TaskKind,
    learning::homework::{Assignment, Status},
};
use keating_kit::{
    ActiveLook as _, Colours, Dress as _, Glyph, button, dress, empty, glyph, heading, icon, named, rem, words,
};

use crate::{
    ASSIGNMENT,
    desk::Desk,
    dues::{day_and_time, describe_due},
    parts,
    screen::show,
};

/// So many of the handed-in ones are shown at first.
const SHOWN: usize = 6;

/// What the parts of a kind of task are called.
pub struct Names {
    pub kind: &'static str,
    /// The steps, where they are counted.
    pub noun: &'static str,
    /// The heading above the steps.
    pub items: &'static str,
    /// The button that hands the work in.
    pub verb: &'static str,
    /// The heading above what it is judged by.
    pub criteria: &'static str,
    pub glyph: Glyph,
    pub items_glyph: Glyph,
    pub submit_glyph: Glyph,
}

pub fn names(kind: TaskKind) -> Names {
    let names = |kind, noun, items, verb, [glyph, items_glyph, submit_glyph]: [Glyph; 3]| Names {
        kind,
        noun,
        items,
        verb,
        criteria: "Judged on",
        glyph,
        items_glyph,
        submit_glyph,
    };
    match kind {
        TaskKind::Assignment => names(
            "Assignment",
            "steps",
            "Steps",
            "Submit assignment",
            [Glyph::Checklist, Glyph::Checklist, Glyph::Send],
        ),
        TaskKind::Practice => names(
            "Practice",
            "exercises",
            "Exercises",
            "Log this session",
            [Glyph::Checklist, Glyph::Checklist, Glyph::Check],
        ),
        TaskKind::Draft => {
            names("Draft", "steps", "Steps", "Submit draft", [Glyph::Doc, Glyph::Checklist, Glyph::Send])
        }
        TaskKind::Fieldwork => names(
            "Fieldwork",
            "protocol steps",
            "Collection protocol",
            "Record findings",
            [Glyph::Globe, Glyph::Checklist, Glyph::Save],
        ),
        TaskKind::Connect => Names {
            criteria: "Keep in mind",
            ..names(
                "Connect",
                "ways to share",
                "Ways to share it",
                "Share what happened",
                [Glyph::People, Glyph::Share, Glyph::Send],
            )
        },
        TaskKind::Person => Names {
            criteria: "Sources",
            ..names(
                "Person brief",
                "questions",
                "Questions to ask",
                "Save what you learned",
                [Glyph::Person, Glyph::Help, Glyph::Send],
            )
        },
    }
}

/// The one next step.
fn next_step(entry: &Assignment) -> &'static str {
    match entry.status {
        Status::NotStarted if entry.is_not_yet_open => "Read the brief",
        Status::NotStarted => "Start",
        Status::InProgress => "Continue",
        Status::FeedbackReceived => "Read feedback",
        Status::Submitted | Status::Done => "Look at it",
    }
}

/// What a learner wants to know of a task before they open it.
pub fn facts(entry: &Assignment, now: i64) -> Vec<(Option<Glyph>, String, bool)> {
    let names = names(entry.task.kind);
    let due = describe_due(entry.due_at, now);
    let mut facts = Vec::new();
    if entry.is_overdue {
        facts.push((Some(Glyph::Calendar), format!("{due}. You can still hand it in."), true));
    } else {
        facts.push((Some(Glyph::Calendar), due, false));
    }
    if let Some(from) = entry.available_from.filter(|_| entry.is_not_yet_open) {
        facts.push((None, format!("Opens {}", day_and_time(from)), false));
    }
    let mark = match entry.status {
        Status::FeedbackReceived => Glyph::Message,
        Status::Done => Glyph::Check,
        _ => Glyph::Checklist,
    };
    facts.push((Some(mark), entry.status.label().to_owned(), false));
    let total = entry.task.items.as_ref().map_or(0, Vec::len);
    if total > 0 {
        facts.push((None, format!("{} of {total} {} done", entry.done.len(), names.noun), false));
    }
    if entry.draft.is_some() {
        facts.push((None, "Draft saved on this device".to_owned(), false));
    }
    if entry.round > 1.0 {
        facts.push((None, format!("Round {}", entry.round), false));
    }
    if let Some(minutes) = entry.task.estimated_minutes {
        facts.push((None, format!("About {minutes} minutes"), false));
    }
    if let Some(title) = &entry.session_title {
        facts.push((None, format!("From “{title}”"), false));
    }
    facts
}

/// The facts as they stand under a title.
pub fn facts_row(facts: Vec<(Option<Glyph>, String, bool)>, of: Colours) -> impl IntoElement + use<> {
    let (ink, soft) = (of.ink, of.ink_soft);
    div().flex().flex_wrap().gap_x(rem(0.55)).gap_y(rem(0.1)).text_color(soft).children(facts.into_iter().map(
        move |(glyph, fact, is_pressing)| {
            words(fact)
                .flex()
                .items_center()
                .gap(rem(0.18))
                .when(is_pressing, |this| this.text_color(ink).font_weight(dress::SEMIBOLD))
                .map(|this| match glyph {
                    // The words go behind the drawing.
                    Some(glyph) => this.flex_row_reverse().child(icon(glyph).size(13.0)),
                    None => this,
                })
        },
    ))
}

pub struct Assignments {
    desk: Entity<Desk>,
    shows_all: bool,
}

impl Assignments {
    pub fn new(desk: Entity<Desk>, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self { desk, shows_all: false }
    }

    fn list(&self, name: &'static str, entries: &[&Assignment], cx: &Context<Self>) -> impl IntoElement + use<> {
        let (of, now, total) = (cx.colours(), self.desk.read(cx).now, entries.len());
        let rows = entries.iter().enumerate().map(|(index, entry)| {
            let facts = facts(entry, now);
            let names = names(entry.task.kind);
            let said = [names.kind, entry.task.title.as_str(), entry.ask.as_str()];
            let label = parts::sentences(said.into_iter().chain(facts.iter().map(|(_, fact, _)| fact.as_str())));
            let step = next_step(entry);
            let place = format!("{ASSIGNMENT}/{}", entry.key);
            let open = button(SharedString::from(format!("open {}", entry.key)), step)
                .line()
                .small()
                .after(Glyph::Right)
                .on_click(move |_, window, cx| show(place.clone(), window, cx));
            named(SharedString::from(format!("assignment {}", entry.key)), Role::ListItem, label)
                .aria_position_in_set(index + 1)
                .aria_size_of_set(total)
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
                                .child(div().flex_none().child(icon(names.glyph).size(16.0)))
                                .child(heading(3, entry.task.title.clone(), cx).min_w_0().text_size(rem(0.7)))
                                .child(div().flex_none().mono(0.4808, cx).text_color(of.ink_soft).child(names.kind)),
                        )
                        .children((!entry.ask.is_empty()).then(|| div().line_clamp(2).child(entry.ask.clone())))
                        .child(div().ui(0.5529, cx).child(facts_row(facts, of))),
                )
                .child(div().flex_none().child(open))
        });
        named(name, Role::List, name).flex().flex_col().children(rows.collect::<Vec<_>>())
    }
}

const NONE: &str = "When your tutor sets homework in a session (an assignment, a practice set, a draft or fieldwork), it \
                    is listed here so you can come back to it without searching your chats. You can also ask for one: \
                    “Give me an assignment on this.”";

impl Render for Assignments {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let homework = &self.desk.read(cx).homework;
        let open: Vec<_> = homework.iter().filter(|entry| entry.status.is_open()).collect();
        let mut handed_in: Vec<_> = homework.iter().filter(|entry| entry.handed_in.is_some()).collect();
        handed_in.sort_by_key(|entry| std::cmp::Reverse(entry.last_activity_at));
        let more = handed_in.len().saturating_sub(SHOWN);
        if !self.shows_all {
            handed_in.truncate(SHOWN);
        }
        parts::panel(cx)
            .child(
                div()
                    .p(rem(0.8))
                    .border_b_1()
                    .border_color(of.line)
                    .child(heading(2, "Open assignments", cx).ui(0.8, cx))
                    .child(
                        words(
                            "Homework your tutor gave you in a session. Do it here, step by step, and hand it in when \
                             you are ready.",
                        )
                        .max_w(rem(34.0))
                        .line_height(relative(1.45))
                        .text_color(of.ink_soft),
                    ),
            )
            .child(if open.is_empty() {
                div().p(rem(0.55)).child(empty("No open assignments").sentence(NONE)).into_any_element()
            } else {
                self.list("Assignments to do", &open, cx).into_any_element()
            })
            .children((!handed_in.is_empty()).then(|| {
                div()
                    .border_t_1()
                    .border_color(of.line)
                    .pt(rem(0.5))
                    .child(heading(3, "Handed in", cx).px(rem(0.8)).text_size(rem(0.7)))
                    .child(self.list("Handed-in assignments", &handed_in, cx))
            }))
            .children((more > 0 && !self.shows_all).then(|| {
                let all = button("all-handed-in", format!("Show {more} more")).ghost().small();
                div().px(rem(0.6)).pb(rem(0.5)).child(all.on_click(cx.listener(|this, _, _, cx| {
                    this.shows_all = true;
                    cx.notify();
                })))
            }))
    }
}
