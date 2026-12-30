//! Where a learner writes in a course: the answer to a lesson's question, the notes of a lesson, the work for an
//! assignment.

use gpui::{App, Context, Entity, IntoElement, Render, Window, div, prelude::*, relative};
use keating_contracts::{
    course::{Assignment, AssignmentSubmission, Handing, Review, Submission, View, change::Change},
    time,
};
use keating_frame::{ActiveKeating as _, day_or_time, due};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, button, card, checkbox, dress, eyebrow, heading, hint, icon,
    rem, still_prose, words,
};
use keating_store::courses::part;
use serde_json::{Value, json};

use crate::{
    desk::Desk,
    form::{Form, lines, save},
};

/// What a teacher wrote about the learner's work.
fn review(review: &Review, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let feedback = review.feedback.trim();
    let says = if feedback.is_empty() { "Reviewed without a written note." } else { feedback };
    div()
        .flex()
        .flex_col()
        .gap(rem(0.2))
        .pt(rem(0.5))
        .border_t_1()
        .border_color(of.line)
        .child(eyebrow(format!("Teacher review · {}", review.status), cx))
        .child(words(says.to_owned()).ui(0.6, cx).line_height(relative(1.5)))
}

/// Whether other people are in the course, who could see something.
fn has_others(view: &View) -> bool {
    view.course.members.len() > 1
}

/// The question at the end of a lesson, and the learner's answer.
pub struct Answer {
    desk: Entity<Desk>,
    course: String,
    lesson: String,
    exercise: String,
    form: Entity<Form>,
    is_saving: bool,
}

fn answer_of<'a>(view: &'a View, exercise: &str) -> Option<&'a Submission> {
    let mine = |work: &&Submission| work.exercise_id == exercise && work.account_id == view.viewer.account_id;
    view.course.submissions.iter().find(mine)
}

impl Answer {
    pub fn new(
        desk: &Entity<Desk>,
        course: &str,
        lesson: &str,
        exercise: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe(desk, |_, _, cx| cx.notify()).detach();
        let of = exercise.to_owned();
        let read = move |view: &View| {
            let known = answer_of(view, &of);
            Some(json!({
                "text": known.map_or("", |work| &work.answer),
                "shared": known.is_some_and(|work| work.shared_with_peers),
            }))
        };
        let form = Form::new(desk, course, format!("answer:{exercise}"), read, window, cx);
        cx.observe(&form, |_, _, cx| cx.notify()).detach();
        let [course, lesson, exercise] = [course, lesson, exercise].map(str::to_owned);
        Self { desk: desk.clone(), course, lesson, exercise, form, is_saving: false }
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.form.read(cx).is_empty("text") || self.is_saving {
            return;
        }
        let (lesson, exercise, new) = (self.lesson.clone(), self.exercise.clone(), part("submission"));
        let make = move |view: &View, fields: &Value| {
            let known = answer_of(view, &exercise);
            Some(Change::Answer {
                submission_id: known.map_or_else(|| new.clone(), |work| work.id.clone()),
                lesson_id: lesson.clone(),
                exercise_id: exercise.clone(),
                answer: fields["text"].as_str()?.to_owned(),
                shared_with_peers: fields["shared"] == true,
            })
        };
        self.is_saving = true;
        let saving = save(&self.form, make, window, cx);
        cx.spawn(async move |this, cx| {
            saving.await;
            this.update(cx, |answer, cx| {
                answer.is_saving = false;
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for Answer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let Some(view) = self.desk.read(cx).view(&self.course).cloned() else { return div() };
        let Some(exercise) = view.course.lesson(&self.lesson).and_then(|lesson| lesson.exercise.as_ref()) else {
            return div();
        };
        let known = answer_of(&view, &self.exercise);
        let form = self.form.read(cx);
        let (is_empty, is_changed) = (form.is_empty("text"), form.is_changed());
        let (shared, is_disputed) = (form.is_on("shared"), form.is_disputed());
        let mut audience = vec!["You"];
        if view.viewer.teacher_access == keating_contracts::course::TeacherAccess::Full {
            audience.push("teachers");
        }
        if shared {
            audience.push("peers");
        }
        let sharing = has_others(&view).then(|| {
            let form = self.form.clone();
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.6))
                .child(checkbox("share-answer", "Share with peers", shared, move |is_shared, _, cx| {
                    form.update(cx, |form, cx| form.set("shared", is_shared, cx));
                }))
                .child(hint(format!("Visible after saving · {}", audience.join(", ")), cx))
        });
        let stands = match known {
            _ if self.is_saving => "Saving…".to_owned(),
            Some(_) if is_changed => "Changed since you saved it".to_owned(),
            Some(work) => format!("Saved {}", day_or_time(&work.updated_at)),
            None if is_changed => "Draft · kept on this computer".to_owned(),
            None => String::new(),
        };
        let placeholder = exercise.placeholder.clone().unwrap_or_default();
        let (quarrel, field) = self.form.update(cx, |form, cx| {
            let shape = lines("Write your answer here…", 4, 16);
            (form.quarrel("This answer", cx), form.field("text", "Exercise answer", shape, window, cx).bare())
        });
        let rubric = (!exercise.rubric.is_empty() && known.is_some()).then(|| {
            div().flex().flex_col().gap(rem(0.2)).child(eyebrow("What a good answer has", cx)).children(
                exercise.rubric.iter().map(|point| {
                    let row = div().flex().gap(rem(0.35)).child(div().text_color(of.ink_faint).child("·"));
                    row.child(words(point.clone()).ui(0.6, cx).line_height(relative(1.45)))
                }),
            )
        });
        div().child(
            card()
                .child(eyebrow("Worked exercise", cx))
                .child(still_prose("exercise", exercise.prompt.clone(), cx))
                .when(!placeholder.trim().is_empty(), |this| this.child(hint(placeholder, cx)))
                .child(field)
                .children(quarrel)
                .children(sharing)
                .children(rubric)
                .children(known.and_then(|work| work.review.as_ref()).map(|given| review(given, cx)))
                .child(
                    div().flex().items_center().gap(rem(0.5)).child(hint(stands, cx).flex_1().min_w_0().aloud()).child(
                        button("save-answer", "Save work")
                            .primary()
                            .glyph(Glyph::Save)
                            .disabled(is_empty || self.is_saving || !is_changed || is_disputed)
                            .on_click(cx.listener(|answer, _, window, cx| answer.save(window, cx))),
                    ),
                ),
        )
    }
}

/// The notes of a lesson.
pub struct Margin {
    desk: Entity<Desk>,
    course: String,
    lesson: String,
    form: Entity<Form>,
    is_saving: bool,
}

fn note_id(lesson: &str) -> String {
    keating_contracts::text::cut(&format!("note_{lesson}"), 96).to_owned()
}

impl Margin {
    pub fn new(desk: &Entity<Desk>, course: &str, lesson: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(desk, |_, _, cx| cx.notify()).detach();
        let of = lesson.to_owned();
        let read = move |view: &View| {
            let note = view.course.shared_notes.iter().find(|note| note.lesson_id == of);
            Some(json!({ "text": note.map_or("", |note| &note.text) }))
        };
        let form = Form::new(desk, course, format!("note:{lesson}"), read, window, cx);
        cx.observe(&form, |_, _, cx| cx.notify()).detach();
        let [course, lesson] = [course, lesson].map(str::to_owned);
        Self { desk: desk.clone(), course, lesson, form, is_saving: false }
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let lesson = self.lesson.clone();
        let make = move |view: &View, fields: &Value| {
            let known = view.course.shared_notes.iter().find(|note| note.lesson_id == lesson);
            Some(Change::Note {
                note_id: known.map_or_else(|| note_id(&lesson), |note| note.id.clone()),
                title: match known {
                    Some(note) => note.title.clone(),
                    None => format!("{} notes", view.course.lesson(&lesson)?.title),
                },
                lesson_id: lesson.clone(),
                text: fields["text"].as_str()?.to_owned(),
                base_version: known.map_or(0, |note| note.version),
            })
        };
        self.is_saving = true;
        let saving = save(&self.form, make, window, cx);
        cx.spawn(async move |this, cx| {
            saving.await;
            this.update(cx, |margin, cx| {
                margin.is_saving = false;
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

impl Render for Margin {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(view) = self.desk.read(cx).view(&self.course).cloned() else { return div() };
        let note = view.course.shared_notes.iter().find(|note| note.lesson_id == self.lesson);
        let is_shared = has_others(&view);
        let (name, title) = match is_shared {
            true => ("Shared notes", "The margin everyone can write in."),
            false => ("Notes", "The margin you can write in."),
        };
        let above = match note {
            Some(note) if is_shared => format!("{name} · version {}", note.version),
            _ => name.to_owned(),
        };
        let form = self.form.read(cx);
        let (is_changed, is_disputed) = (form.is_changed(), form.is_disputed());
        let stands = match note {
            _ if self.is_saving => "Saving…".to_owned(),
            Some(_) if is_changed => "Changed since you saved them".to_owned(),
            Some(note) => format!("Saved {}", day_or_time(&note.updated_at)),
            None if is_changed => "Draft · kept on this computer".to_owned(),
            None => String::new(),
        };
        let (quarrel, field) = self.form.update(cx, |form, cx| {
            let shape = lines("Add a definition, question, or useful example…", 4, 24);
            (form.quarrel("These notes", cx), form.field("text", "Notes on this lesson", shape, window, cx).bare())
        });
        let of = cx.colours();
        div().child(
            card()
                .child(
                    div()
                        .flex()
                        .justify_between()
                        .child(div().child(eyebrow(above, cx)).child(heading(3, title, cx)))
                        .child(div().text_color(of.ink_soft).child(icon(Glyph::Note).size(20.0))),
                )
                .child(field)
                .children(quarrel)
                .child(
                    div().flex().items_center().gap(rem(0.5)).child(hint(stands, cx).flex_1().min_w_0().aloud()).child(
                        button("save-notes", if is_shared { "Save shared notes" } else { "Save notes" })
                            .line()
                            .disabled(self.is_saving || !is_changed || is_disputed)
                            .on_click(cx.listener(|margin, _, window, cx| margin.save(window, cx))),
                    ),
                ),
        )
    }
}

/// An assignment of the course, with what the learner writes for it.
pub struct HandIn {
    desk: Entity<Desk>,
    course: String,
    assignment: String,
    form: Entity<Form>,
    is_saving: bool,
}

pub fn work_for<'a>(view: &'a View, assignment: &str) -> Option<&'a AssignmentSubmission> {
    let mine =
        |work: &&AssignmentSubmission| work.assignment_id == assignment && work.account_id == view.viewer.account_id;
    view.course.assignment_submissions.iter().find(mine)
}

impl HandIn {
    pub fn new(
        desk: &Entity<Desk>,
        course: &str,
        assignment: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe(desk, |_, _, cx| cx.notify()).detach();
        let of = assignment.to_owned();
        let read = move |view: &View| {
            let known = work_for(view, &of);
            Some(json!({
                "text": known.map_or("", |work| &work.answer),
                "shared": known.is_some_and(|work| work.shared_with_peers),
            }))
        };
        let form = Form::new(desk, course, format!("work:{assignment}"), read, window, cx);
        cx.observe(&form, |_, _, cx| cx.notify()).detach();
        let [course, assignment] = [course, assignment].map(str::to_owned);
        Self { desk: desk.clone(), course, assignment, form, is_saving: false }
    }

    fn save(&mut self, status: Handing, window: &mut Window, cx: &mut Context<Self>) {
        let (assignment, new) = (self.assignment.clone(), part("assignment_submission"));
        let make = move |view: &View, fields: &Value| {
            let known = work_for(view, &assignment);
            Some(Change::HandIn {
                submission_id: known.map_or_else(|| new.clone(), |work| work.id.clone()),
                assignment_id: assignment.clone(),
                answer: fields["text"].as_str()?.to_owned(),
                attachments: known.and_then(|work| work.attachments.clone()),
                status,
                shared_with_peers: fields["shared"] == true,
                base_version: known.map_or(0, |work| work.version),
            })
        };
        self.is_saving = true;
        let saving = save(&self.form, make, window, cx);
        cx.spawn(async move |this, cx| {
            saving.await;
            this.update(cx, |work, cx| {
                work.is_saving = false;
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }
}

/// When an assignment is due, by the learner's own clock.
pub fn due_words(assignment: &Assignment, now: i64) -> String {
    match assignment.due_at.as_deref().and_then(time::parse) {
        Some(at) => due(at, now),
        None => "No fixed due date".to_owned(),
    }
}

fn hours(hours: f64) -> String {
    if hours == 1.0 { "1 estimated hour".to_owned() } else { format!("{hours} estimated hours") }
}

impl Render for HandIn {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let Some(view) = self.desk.read(cx).view(&self.course).cloned() else { return div() };
        let Some(assignment) = view.course.assignments.iter().find(|one| one.id == self.assignment) else {
            return div();
        };
        let known = work_for(&view, &self.assignment);
        let now = cx.keating().store.learning().now();
        let opens = assignment.available_from.as_deref().and_then(time::parse).filter(|opens| *opens > now);
        let form = self.form.read(cx);
        let (is_empty, is_changed) = (form.is_empty("text"), form.is_changed());
        let (shared, is_disputed) = (form.is_on("shared"), form.is_disputed());
        let is_handed_in = known.is_some_and(|work| work.status == Handing::Submitted);
        let kind = if assignment.lesson_id.is_none() { "Course assignment" } else { "Long-range assignment" };
        let status = known.map_or("", |work| match work.status {
            Handing::Draft => " · draft",
            Handing::Submitted => " · submitted",
        });
        let steps: Vec<(String, Option<String>)> = match &assignment.task_items {
            Some(items) if !items.is_empty() => {
                items.iter().map(|step| (step.title.clone(), step.detail.clone())).collect()
            }
            _ => assignment.deliverables.iter().map(|line| (line.clone(), None)).collect(),
        };
        let steps = steps.into_iter().enumerate().map(|(index, (title, detail))| {
            div()
                .flex()
                .gap(rem(0.4))
                .child(
                    div()
                        .flex_none()
                        .w(rem(0.8))
                        .mono(0.55, cx)
                        .text_color(of.ink_soft)
                        .child(format!("{}.", index + 1)),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(words(title).font_weight(dress::SEMIBOLD))
                        .children(detail.filter(|detail| !detail.trim().is_empty()).map(words)),
                )
        });
        let steps: Vec<_> = steps.collect();
        let rubric = (!assignment.rubric.is_empty()).then(|| {
            div().flex().flex_col().gap(rem(0.2)).child(eyebrow("What counts", cx)).children(
                assignment.rubric.iter().map(|point| {
                    let row = div().flex().gap(rem(0.35)).child(div().text_color(of.ink_faint).child("·"));
                    row.child(words(point.clone()))
                }),
            )
        });
        let sharing = has_others(&view).then(|| {
            let form = self.form.clone();
            checkbox(
                gpui::SharedString::from(format!("share {}", self.assignment)),
                "Share submission with peers",
                shared,
                move |is_shared, _, cx| form.update(cx, |form, cx| form.set("shared", is_shared, cx)),
            )
        });
        let attached = known.and_then(|work| work.attachments.as_ref()).map_or(0, Vec::len);
        let stands = match known {
            _ if self.is_saving => "Saving…".to_owned(),
            Some(_) if is_changed => "Changed since you saved it".to_owned(),
            Some(work) if is_handed_in => format!("Submitted {}", day_or_time(&work.updated_at)),
            Some(work) => format!("Draft saved {}", day_or_time(&work.updated_at)),
            None if is_changed => "Draft · kept on this computer".to_owned(),
            None => String::new(),
        };
        let label = format!("Your work for {}", assignment.title);
        let (quarrel, field) = self.form.update(cx, |form, cx| {
            let shape = lines("Keep the draft here as the work develops…", 6, 24);
            (form.quarrel("This work", cx), form.field("text", label, shape, window, cx).bare())
        });
        let id = |name: &str| gpui::SharedString::from(format!("{name} {}", self.assignment));
        let has_brief = !assignment.brief.trim().is_empty();
        div().child(
            card()
                .child(eyebrow(format!("{kind}{status}"), cx))
                .child(heading(3, assignment.title.clone(), cx).ui(0.8, cx))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap(rem(0.7))
                        .mono(0.55, cx)
                        .line_height(relative(1.45))
                        .text_color(of.ink_soft)
                        .child(words(due_words(assignment, now)))
                        .children(assignment.estimated_hours.map(|amount| words(hours(amount))))
                        .children(assignment.target_words.map(|amount| words(format!("About {amount} words")))),
                )
                .when(has_brief, |this| this.child(still_prose(id("brief"), assignment.brief.clone(), cx)))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(rem(0.25))
                        .ui(0.625, cx)
                        .line_height(relative(1.45))
                        .children(steps)
                        .children(rubric),
                )
                .child(field)
                .children(quarrel)
                .when(attached > 0, |this| {
                    let files = crate::parts::count(attached, "file");
                    this.child(hint(format!("{files} added in the web app stay with this work."), cx))
                })
                .children(sharing)
                .children(
                    opens.map(|opens| {
                        hint(format!("It can be submitted from {}.", keating_frame::day_and_time(opens)), cx)
                    }),
                )
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.4))
                        .child(hint(stands, cx).flex_1().min_w(rem(5.0)).aloud())
                        .child(
                            button(id("save-draft"), "Save draft")
                                .line()
                                .disabled(self.is_saving || !is_changed || is_empty || is_disputed)
                                .on_click(cx.listener(|work, _, window, cx| work.save(Handing::Draft, window, cx))),
                        )
                        .child(
                            button(id("submit"), if is_handed_in { "Submit again" } else { "Submit" })
                                .primary()
                                .glyph(Glyph::Checklist)
                                .disabled(
                                    self.is_saving
                                        || is_empty
                                        || opens.is_some()
                                        || is_disputed
                                        || (is_handed_in && !is_changed),
                                )
                                .on_click(cx.listener(|work, _, window, cx| work.save(Handing::Submitted, window, cx))),
                        ),
                )
                .children(known.and_then(|work| work.review.as_ref()).map(|given| review(given, cx))),
        )
    }
}
