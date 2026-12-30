//! While a codebase is being read: how far it is, and what went wrong.

use gpui::{App, Div, IntoElement, Role, div, prelude::*, relative};
use keating_frame::{Place, go};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, icon, meter, named, rem, words};

use crate::{
    data::{Stage, Step, StepState, Trouble},
    dress::title,
};

/// A card in the middle of the page.
fn page(cx: &App, card: impl IntoElement) -> Div {
    div().size_full().flex().items_center().justify_center().p(rem(1.0)).bg(cx.colours().paper_deep).child(card)
}

fn card(cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex()
        .flex_col()
        .gap(rem(0.77))
        .w(rem(26.0))
        .max_w_full()
        .px(rem(1.35))
        .py(rem(1.15))
        .border(gpui::px(1.5))
        .border_color(of.line_strong)
        .rounded(rem(0.24))
        .bg(of.paper)
        .raised(cx)
        .ui(0.673, cx)
        .line_height(relative(1.5))
}

/// Everything that is done with a repository, and where it is now.
pub(crate) fn steps(stage: &Stage, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let row = |(index, step): (usize, &Step)| {
        let is_now = step.state == StepState::Now;
        let name = match step.state {
            StepState::Done => format!("{}: done", step.doing),
            StepState::Now => format!("{}: now", step.doing),
            StepState::Later => step.doing.clone(),
        };
        let mark = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(rem(1.0))
            .rounded_full()
            .border_1()
            .border_color(if is_now { of.green_deep } else { of.line })
            .mono(0.4808, cx)
            .font_weight(dress::SEMIBOLD)
            .map(|this| match step.state {
                StepState::Done => this.text_color(of.green_deep).child(icon(Glyph::Check).size(12.0)),
                _ => this.child(format!("{}", index + 1)),
            });
        let how_far = step.done.zip(step.total).map(|(done, total)| {
            div().flex().pl(rem(1.43)).pt(rem(0.1)).child(meter(step.doing.clone(), done, total, of.green_deep, cx))
        });
        named(("step", index), Role::ListItem, name)
            .text_color(match step.state {
                StepState::Now => of.ink,
                StepState::Done => of.ink_soft,
                StepState::Later => of.ink_faint,
            })
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.43))
                    .child(mark)
                    .child(div().flex_1().min_w_0().child(step.doing.clone()))
                    .children(
                        step.note.clone().map(|note| div().mono(0.5048, cx).text_color(of.ink_faint).child(note)),
                    ),
            )
            .children(how_far)
    };
    named("steps", Role::Status, "How far it is")
        .flex()
        .flex_col()
        .gap(rem(0.34))
        .children(stage.steps.iter().enumerate().map(row))
        .children(stage.note.clone().map(|note| words(note).text_color(of.ink_soft)))
}

pub(crate) fn opening(
    name: &str,
    stage: &Stage,
    stop: impl Fn(&mut gpui::Window, &mut App) + 'static,
    cx: &App,
) -> Div {
    let doing = if stage.steps.iter().any(|step| step.state != StepState::Later) { "Reading" } else { "Opening" };
    let name = stage.name.as_deref().unwrap_or(name);
    let note = "The first time takes a few seconds. After that it opens from this device.";
    page(
        cx,
        card(cx)
            .child(title(2, format!("{doing} {name}"), 1.01, cx))
            .child(steps(stage, cx))
            .child(words(note).text_color(cx.colours().ink_soft))
            .child(div().flex().child(button("stop", "Stop").on_click(move |_, window, cx| stop(window, cx)))),
    )
}

pub(crate) fn failed(trouble: &Trouble, again: impl Fn(&mut gpui::Window, &mut App) + 'static, cx: &App) -> Div {
    let of = cx.colours();
    let folder = |(index, folder): (usize, &crate::data::Destination)| {
        let place = Place::new(crate::SCREEN.path, folder.link.clone());
        button(("folder", index), folder.name.clone())
            .glyph(Glyph::Folder)
            .on_click(move |_, window, cx| go(place.clone(), window, cx))
    };
    let folders = (!trouble.folders.is_empty())
        .then(|| div().flex().flex_wrap().gap(rem(0.3)).children(trouble.folders.iter().enumerate().map(folder)));
    let card = card(cx)
        .id("trouble")
        .role(Role::Alert)
        .child(title(2, trouble.title.clone(), 1.01, cx))
        .child(words(trouble.message.clone()).text_color(of.ink_soft))
        .children(folders)
        .child(
            div()
                .flex()
                .gap(rem(0.38))
                .when(trouble.retry, |this| {
                    let button = button("again", "Try again").primary().glyph(Glyph::Refresh);
                    this.child(button.on_click(move |_, window, cx| again(window, cx)))
                })
                .child(
                    button("all", "All codebases")
                        .on_click(|_, window, cx| go(Place::at(crate::SCREEN.path), window, cx)),
                ),
        );
    page(cx, card)
}
