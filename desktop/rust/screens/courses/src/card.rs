//! A course in the list.

use gpui::{AnyElement, App, base, div, prelude::*, relative};
use keating_contracts::course::{ListItem, Role};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, card, dress, icon, meter, rem};

use crate::{parts::sentences, screen::show};

/// The learner's role as the card says it.
pub fn role_name(role: Role) -> &'static str {
    match role {
        Role::Owner => "Owner",
        Role::Teacher => "Teacher",
        Role::Student => "Student",
        Role::Peer => "Peer",
    }
}

/// The card opens the course where the learner goes on. The first one stands out.
pub fn course_card(course: &ListItem, index: usize, cx: &App) -> AnyElement {
    let of = cx.colours();
    let people =
        if course.member_count == 1 { "1 person".to_owned() } else { format!("{} people", course.member_count) };
    let about = if course.description.is_empty() { "A shared course in progress." } else { &course.description };
    let (done, all) = (course.completed_lessons, course.lesson_count);
    let progress = format!("{done} of {all} lessons");
    let is_complete = all > 0 && done >= all && course.next_lesson.is_none();
    let next = match &course.next_lesson {
        Some(next) => format!("Continue · Lesson {} · {}", next.position, next.title),
        None => "Open course".to_owned(),
    };
    let role = role_name(course.role);
    let complete = if is_complete { "All lessons complete" } else { "" };
    let name = sentences([course.title.as_str(), role, &people, about, &progress, complete, &next]);
    let place = match &course.next_lesson {
        Some(next) => format!("{}/read/{}", course.id, next.id),
        None => course.id.clone(),
    };
    let review = format!("{}/review", course.id);
    let waiting = course.pending_submissions.filter(|waiting| *waiting > 0 && course.role.can_teach()).map(|waiting| {
        base::Button::new(("review", index))
            .accessibility_label(format!("{waiting} waiting on you in {}", course.title))
            .w_full()
            .flex()
            .items_center()
            .justify_between()
            .px(rem(0.7))
            .py(rem(0.4))
            .border_t_1()
            .border_color(of.line)
            .mono(0.5288, cx)
            .text_color(of.ink_soft)
            .cursor_pointer()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .on_click(move |_, window, cx| show(review.clone(), window, cx))
            .child(format!("{waiting} waiting on you"))
            .child(icon(Glyph::Right))
    });
    let head = div()
        .flex()
        .items_center()
        .gap(rem(0.38))
        .child(
            div()
                .framed(of.line)
                .bg(of.paper)
                .px(rem(0.34))
                .mono(0.4808, cx)
                .line_height(relative(1.6))
                .text_color(of.ink_soft)
                .child(role),
        )
        .child(div().ml_auto().mono(0.52, cx).text_color(of.ink_soft).child(people));
    let progress = div()
        .mt_auto()
        .pt(rem(0.48))
        .flex()
        .items_center()
        .gap(rem(0.38))
        .child(meter(format!("{} progress", course.title), done as f32, all as f32, of.green, cx))
        .child(div().flex_none().mono(0.52, cx).text_color(of.ink_soft).child(progress));
    let main = base::Button::new(("course", index))
        .accessibility_label(name)
        .w_full()
        .flex_1()
        .flex()
        .flex_col()
        .items_stretch()
        .gap(rem(0.44))
        .p(rem(0.7))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.inner_focus_line(of.green_deep))
        .on_click(move |_, window, cx| show(place.clone(), window, cx))
        .child(head)
        .child(
            div()
                .ui(1.05, cx)
                .font_weight(dress::SEMIBOLD)
                .line_height(relative(1.12))
                .line_clamp(3)
                .child(course.title.clone()),
        )
        .child(
            div()
                .ui(0.63, cx)
                .line_height(relative(1.45))
                .text_color(of.ink_soft)
                .line_clamp(4)
                .child(about.to_owned()),
        )
        .child(progress)
        .when(is_complete, |this| {
            this.child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.24))
                    .ui(0.6, cx)
                    .font_weight(dress::SEMIBOLD)
                    .child(icon(Glyph::Check))
                    .child("All lessons complete"),
            )
        })
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .gap(rem(0.4))
                .border_t_1()
                .border_color(of.line)
                .pt(rem(0.48))
                .ui(0.67, cx)
                .font_weight(dress::SEMIBOLD)
                .child(div().flex_1().min_w_0().line_height(relative(1.45)).truncate().child(next))
                .child(icon(Glyph::Right)),
        );
    let frame = if index == 0 { card().hard() } else { card() };
    frame.p_0().gap_0().child(main).children(waiting).into_any_element()
}
