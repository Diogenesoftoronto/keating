//! What a teacher sees of the learners of a course: how far each of them is, and the work that waits for a word.

use std::collections::HashMap;

use gpui::{AnyElement, Context, Entity, IntoElement, Render, SharedString, Window, div, prelude::*, relative};
use keating_contracts::course::{Handing, Review, TeacherAccess, View, change::Change};
use keating_frame::day_or_time;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Status, button, card, checkbox, dress, empty, eyebrow, heading, hint, meter,
    named, rem, status_dot, still_prose, words,
};
use serde_json::{Value, json};

use crate::{
    desk::Desk,
    form::{Form, lines, save},
};

pub struct ReviewPage {
    desk: Entity<Desk>,
    course: String,
    only_waiting: bool,
    feedback: HashMap<String, Entity<Form>>,
    /// Its feedback is being saved.
    saving: Option<String>,
}

/// A piece of work, for a lesson or for an assignment.
struct Work {
    id: String,
    is_assignment: bool,
    account: String,
    title: String,
    status: Option<Handing>,
    answer: String,
    updated_at: String,
    review: Option<Review>,
}

impl Work {
    fn is_reviewed(&self) -> bool {
        self.review.as_ref().is_some_and(|review| review.status == "reviewed")
    }
}

fn lesson_work(view: &View) -> Vec<Work> {
    let theirs = view.course.submissions.iter().filter(|work| work.account_id != view.viewer.account_id);
    let work = theirs.map(|work| Work {
        id: work.id.clone(),
        is_assignment: false,
        account: work.account_id.clone(),
        title: view.course.lesson(&work.lesson_id).map_or("Lesson", |lesson| &lesson.title).to_owned(),
        status: None,
        answer: work.answer.clone(),
        updated_at: work.updated_at.clone(),
        review: work.review.clone(),
    });
    work.collect()
}

fn assignment_work(view: &View) -> Vec<Work> {
    let theirs = view.course.assignment_submissions.iter().filter(|work| work.account_id != view.viewer.account_id);
    let work = theirs.map(|work| {
        let assignment = view.course.assignments.iter().find(|one| one.id == work.assignment_id);
        Work {
            id: work.id.clone(),
            is_assignment: true,
            account: work.account_id.clone(),
            title: assignment.map_or("Assignment", |assignment| &assignment.title).to_owned(),
            status: Some(work.status),
            answer: work.answer.clone(),
            updated_at: work.updated_at.clone(),
            review: work.review.clone(),
        }
    });
    work.collect()
}

fn feedback_on(view: &View, id: &str, is_assignment: bool) -> Option<String> {
    let review = if is_assignment {
        view.course.assignment_submissions.iter().find(|work| work.id == id)?.review.as_ref()
    } else {
        view.course.submissions.iter().find(|work| work.id == id)?.review.as_ref()
    };
    Some(review.map(|review| review.feedback.clone()).unwrap_or_default())
}

impl ReviewPage {
    pub fn new(desk: Entity<Desk>, course: &str, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self { desk, course: course.to_owned(), only_waiting: true, feedback: HashMap::new(), saving: None }
    }

    fn save(&mut self, id: String, is_assignment: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(form) = self.feedback.get(&id).cloned() else { return };
        let of = id.clone();
        let make = move |_: &View, fields: &Value| {
            let feedback = fields["text"].as_str()?.to_owned();
            let (submission_id, status) = (of.clone(), "reviewed".to_owned());
            Some(match is_assignment {
                true => Change::ReviewAssignment { submission_id, status, feedback },
                false => Change::Review { submission_id, status, feedback },
            })
        };
        self.saving = Some(id);
        let saving = save(&form, make, window, cx);
        cx.spawn(async move |this, cx| {
            saving.await;
            this.update(cx, |page, cx| {
                page.saving = None;
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn roster(&self, view: &View, cx: &Context<Self>) -> AnyElement {
        let of = cx.colours();
        let learners: Vec<_> = view.course.members.iter().filter(|member| !member.role.can_teach()).collect();
        let all = view.course.lessons().count();
        let part = div().flex().flex_col().gap(rem(0.4)).child(eyebrow(format!("Roster · {}", learners.len()), cx));
        if learners.is_empty() {
            return part.child(empty("No learners have joined yet.").glyph(Glyph::People)).into_any_element();
        }
        let rows = learners.into_iter().map(|member| {
            let done = &member.progress.completed_lesson_ids;
            let done = view.course.lessons().filter(|lesson| done.contains(&lesson.id)).count();
            let (status, access) = match member.teacher_access {
                TeacherAccess::Full => (Status::Good, "Granted"),
                TeacherAccess::Requested => (Status::Attention, "Requested"),
                TeacherAccess::Private => (Status::Idle, "Private"),
            };
            let is_seen = member.teacher_access == TeacherAccess::Full;
            named(
                SharedString::from(format!("learner {}", member.account_id)),
                gpui::Role::Row,
                format!("{}, access {access}", member.display_name),
            )
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.6))
            .py(rem(0.35))
            .border_t_1()
            .border_color(of.line_soft)
            .child(words(member.display_name.clone()).w(rem(8.0)).font_weight(dress::SEMIBOLD))
            .child(div().w(rem(6.5)).flex().items_center().gap(rem(0.3)).when(is_seen, |this| {
                this.child(meter(format!("Progress of {}", member.display_name), done as f32, all as f32, of.green, cx))
                    .child(hint(format!("{done} of {all}"), cx))
            }))
            .child(div().w(rem(5.0)).flex().items_center().gap(rem(0.3)).child(status_dot(status, cx)).child(access))
            .when(is_seen, |this| {
                this.child(hint(format!("Active {}", day_or_time(&member.progress.last_active_at)), cx))
            })
        });
        part.children(rows.collect::<Vec<_>>()).into_any_element()
    }

    fn work(&mut self, view: &View, work: Work, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let name = view.course.member(&work.account).map_or("Learner", |member| &member.display_name).to_owned();
        let form = self.feedback.entry(work.id.clone()).or_insert_with(|| {
            let (id, is_assignment) = (work.id.clone(), work.is_assignment);
            let read = move |view: &View| Some(json!({ "text": feedback_on(view, &id, is_assignment)? }));
            Form::new(&self.desk, &self.course, format!("feedback:{}", work.id), read, window, cx)
        });
        let form = form.clone();
        let status = match work.status {
            Some(Handing::Draft) => "draft · ",
            Some(Handing::Submitted) => "submitted · ",
            None => "",
        };
        let state = work.review.as_ref().map_or("needs review", |review| review.status.as_str());
        let placeholder = match work.is_assignment {
            true => "Assignment feedback…",
            false => "What is working, then what is missing…",
        };
        let label = format!("Feedback for {name}");
        let (quarrel, field) = form.update(cx, |form, cx| {
            let shape = lines(placeholder, 2, 10);
            (form.quarrel("This feedback", cx), form.field("text", label, shape, window, cx))
        });
        let is_saving = self.saving.as_ref() == Some(&work.id);
        let (id, is_assignment) = (work.id.clone(), work.is_assignment);
        let id_of = |what: &str| SharedString::from(format!("{what} {}", work.id));
        card()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.4))
                    .child(words(format!("{name} · {}", work.title)).flex_1().font_weight(dress::SEMIBOLD))
                    .child(hint(format!("{status}{state}"), cx))
                    .child(hint(day_or_time(&work.updated_at), cx)),
            )
            .child(div().pl(rem(0.5)).border_l_2().border_color(of.line).child(still_prose(
                id_of("work"),
                work.answer.clone(),
                cx,
            )))
            .child(field)
            .children(quarrel)
            .child(
                div().flex().justify_end().child(
                    button(id_of("reviewed"), if is_saving { "Saving…" } else { "Mark reviewed" })
                        .primary()
                        .disabled(is_saving)
                        .on_click(
                            cx.listener(move |page, _, window, cx| page.save(id.clone(), is_assignment, window, cx)),
                        ),
                ),
            )
            .into_any_element()
    }
}

impl Render for ReviewPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(view) = self.desk.read(cx).view(&self.course).cloned() else { return div() };
        let only = self.only_waiting;
        let wanted = |work: Vec<Work>| work.into_iter().filter(|one| !only || !one.is_reviewed()).collect::<Vec<_>>();
        let (lessons, assignments) = (wanted(lesson_work(&view)), wanted(assignment_work(&view)));
        let roster = self.roster(&view, cx);
        let toggle = cx.listener(|page, is_on: &bool, _, cx| {
            page.only_waiting = *is_on;
            cx.notify();
        });
        let part = |title: String, nothing: &'static str, cards: Vec<AnyElement>, cx: &Context<Self>| {
            let is_empty = cards.is_empty();
            div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .child(eyebrow(title, cx))
                .children(cards)
                .when(is_empty, |this| this.child(empty(nothing)))
        };
        let count = (lessons.len(), assignments.len());
        let lessons: Vec<_> = lessons.into_iter().map(|work| self.work(&view, work, window, cx)).collect();
        let assignments: Vec<_> = assignments.into_iter().map(|work| self.work(&view, work, window, cx)).collect();
        let (no_lessons, no_assignments) = match only {
            true => ("Nothing is waiting on you.", "No assignment drafts are waiting."),
            false => (
                "Approved learner work appears here. Private work stays hidden until a learner grants access.",
                "No assignment submissions yet.",
            ),
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(1.2))
            .ui(0.625, cx)
            .line_height(relative(1.45))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_end()
                    .gap(rem(0.6))
                    .child(
                        div()
                            .flex_1()
                            .min_w(rem(12.0))
                            .child(eyebrow("Review", cx))
                            .child(heading(2, "Many learners, one clear view.", cx).text_size(rem(1.0))),
                    )
                    .child(checkbox("only-waiting", "Only work awaiting review", only, move |is_on, window, cx| {
                        toggle(&is_on, window, cx);
                    })),
            )
            .child(roster)
            .child(part(format!("Lesson work · {}", count.0), no_lessons, lessons, cx))
            .child(part(format!("Assignment submissions · {}", count.1), no_assignments, assignments, cx))
    }
}
