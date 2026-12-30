//! The outline of a course at the left: its modules and lessons in order, which of them are done, and what lies on
//! its shelf.

use gpui::{AnyElement, App, IntoElement, Role, WeakEntity, base, div, prelude::*, px, relative};
use keating_contracts::course::View;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, empty, eyebrow, hint, icon, named, rem};

use crate::workspace::{Page, Section, Workspace};

/// `lesson` is the one that is open. `page` decides where a press on another one leads.
pub fn outline(
    view: &View,
    lesson: Option<&str>,
    page: &Page,
    workspace: &WeakEntity<Workspace>,
    cx: &App,
) -> AnyElement {
    let of = cx.colours();
    let (done, all) = view.progress();
    let is_reading = !matches!(page, Page::Build(_));
    let head = div()
        .flex()
        .items_center()
        .gap(rem(0.4))
        .child(eyebrow("Course outline", cx).text_color(of.ink_soft).flex_1())
        .child(
            named("done", Role::Label, format!("{done} of {all} lessons complete"))
                .framed(of.line)
                .px(rem(0.3))
                .mono(0.5, cx)
                .line_height(relative(1.6))
                .child(format!("{done}/{all}")),
        );
    let mut number = 0;
    let modules = view.course.modules.iter().enumerate().map(|(index, module)| {
        let rows = module.lessons.iter().map(|one| {
            number += 1;
            let is_done = view.is_done(&one.id);
            let is_here = lesson == Some(one.id.as_str());
            let state = if is_done { "complete" } else { "not complete" };
            let (go, id) = (workspace.clone(), one.id.clone());
            base::Button::new(gpui::ElementId::Name(format!("lesson {}", one.id).into()))
                .accessibility_label(format!("Lesson {number}: {}, {state}", one.title))
                .aria_selected(is_here)
                .w_full()
                .flex()
                .items_start()
                .gap(rem(0.34))
                .min_h(rem(1.25))
                .px(rem(0.34))
                .py(rem(0.2))
                .rounded(rem(0.1923))
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .when(is_here, |this| this.bg(of.wash).font_weight(dress::SEMIBOLD))
                .on_click(move |_, window, cx| {
                    go.update(cx, |workspace, cx| workspace.show_lesson(&id, window, cx)).ok();
                })
                .child(
                    div()
                        .flex_none()
                        .w(rem(0.7))
                        .pt(px(1.0))
                        .mono(0.5, cx)
                        .text_color(of.ink_faint)
                        .child(number.to_string()),
                )
                .child(
                    div()
                        .flex_none()
                        .mt(rem(0.14))
                        .size(rem(0.52))
                        .flex()
                        .items_center()
                        .justify_center()
                        .border_1()
                        .border_color(if is_done { of.green_deep } else { of.line_strong })
                        .rounded(px(2.0))
                        .when(is_done, |this| {
                            this.bg(of.green_deep)
                                .text_color(of.paper)
                                .child(icon(Glyph::Check).size(9.0).inverse(true))
                        }),
                )
                .child(div().flex_1().min_w_0().line_height(relative(1.35)).child(one.title.clone()))
        });
        let rows: Vec<_> = rows.collect();
        let is_empty = rows.is_empty();
        named(gpui::ElementId::Name(format!("module {}", module.id).into()), Role::Group, module.title.clone())
            .flex()
            .flex_col()
            .gap(rem(0.05))
            .child(
                div()
                    .px(rem(0.34))
                    .pb(rem(0.15))
                    .mono(0.52, cx)
                    .font_weight(dress::SEMIBOLD)
                    .line_height(relative(1.4))
                    .text_color(of.ink_soft)
                    .child(format!("{} · {}", index + 1, module.title)),
            )
            .children(rows)
            .when(is_empty, |this| this.child(hint("No lessons yet", cx).px(rem(0.34))))
    });
    let modules: Vec<_> = modules.collect();
    let nothing = modules
        .is_empty()
        .then(|| empty("No modules yet.").sentence("A blank course is valid. Add the outline when it is clear."));
    let shelf = [
        ("Documents", view.course.materials.len(), Section::Documents),
        ("Assignments", view.course.assignments.len(), Section::Assignments),
        ("Artifacts", view.course.artifacts.len(), Section::Artifacts),
        ("Cards", view.course.cards.len(), Section::Cards),
    ];
    let can = |section| match section {
        Section::Cards => view.permissions.can_edit_deck,
        _ => view.permissions.can_edit_course,
    };
    let shelf = shelf.into_iter().map(|(label, count, section)| {
        let row = |this: gpui::Div| {
            this.flex()
                .justify_between()
                .w_full()
                .px(rem(0.34))
                .line_height(relative(1.7))
                .child(label)
                .child(div().mono(0.53, cx).text_color(of.ink_soft).child(count.to_string()))
        };
        if is_reading || !can(section) {
            return named(label, Role::Label, format!("{label}: {count}")).child(row(div())).into_any_element();
        }
        let go = workspace.clone();
        base::Button::new(label)
            .accessibility_label(format!("{label}: {count}"))
            .w_full()
            .rounded(rem(0.1923))
            .cursor_pointer()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .on_click(move |_, window, cx| {
                go.update(cx, |workspace, cx| workspace.turn_to(Page::Build(section), window, cx)).ok();
            })
            .child(row(div()))
            .into_any_element()
    });
    let shelf: Vec<_> = shelf.collect();
    named("outline", Role::Navigation, "Course outline")
        .flex()
        .flex_col()
        .gap(rem(0.75))
        .ui(0.6, cx)
        .child(head)
        .children(modules)
        .children(nothing)
        .child(
            div()
                .flex()
                .flex_col()
                .pt(rem(0.6))
                .border_t_1()
                .border_color(of.line)
                .child(eyebrow("Course shelf", cx).text_color(of.ink_soft).pb(rem(0.2)))
                .children(shelf),
        )
        .into_any_element()
}
