//! What Keating is doing while the learner waits for a paper, and why one did not open.

use std::path::PathBuf;

use gpui::{App, Div, ExternalPaths, IntoElement, Role, Window, div, prelude::*, px, relative};
use keating_frame::{Place, browse, go};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, icon, meter, named, rem, words};

use crate::{
    PATH,
    open::{DROP, dropped},
    paper::{Failure, Received, Stage},
    parts::Reading as _,
};

const STEPS: [&str; 3] = ["Finding the paper", "Fetching the file", "Working out its parts"];

fn megabytes(bytes: f64) -> String {
    format!("{:.1} MB", bytes / 1_000_000.0)
}

/// A card in the middle of a page that has nothing else.
fn middle(content: impl IntoElement, cx: &App) -> Div {
    let of = cx.colours();
    div().size_full().flex().items_center().justify_center().p(rem(1.0)).bg(of.paper_deep).child(
        div()
            .w_full()
            .max_w(rem(27.0))
            .px(rem(1.35))
            .py(rem(1.15))
            .border(px(1.5))
            .border_color(of.line_strong)
            .rounded(rem(0.24))
            .bg(of.paper)
            .raised(cx)
            .ui(0.673, cx)
            .line_height(relative(1.5))
            .child(content),
    )
}

fn title(says: String, cx: &App) -> impl IntoElement {
    named("title", Role::Heading, says.clone()).aria_level(2).reading_title(1.01, cx).child(says)
}

pub(crate) fn opening(name: &str, stage: &Stage, cx: &App) -> Div {
    let of = cx.colours();
    let (at, note, share) = match stage {
        Stage::Looking => (0, None, None),
        Stage::Fetching { received: None } => (1, None, None),
        Stage::Fetching { received: Some(Received { bytes, of }) } => {
            let whole = of.map(|of| format!(" of {}", megabytes(of))).unwrap_or_default();
            (1, Some(megabytes(*bytes) + &whole), of.map(|of| (*bytes as f32, of as f32)))
        }
        Stage::Reading { page, pages } => {
            (2, Some(format!("page {page} of {pages}")), Some((*page as f32, *pages as f32)))
        }
    };
    let steps = STEPS.iter().enumerate().map(|(index, doing)| {
        let (is_done, is_now) = (index < at, index == at);
        let dot = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(rem(1.0))
            .rounded_full()
            .border_1()
            .mono(0.4808, cx)
            .font_weight(SEMIBOLD)
            .map(|dot| match () {
                () if is_done => dot
                    .border_color(of.green_deep)
                    .text_color(of.green_deep)
                    .child(icon(Glyph::Check).size(12.0).label("Done")),
                () if is_now => dot.border_color(of.ink).bg(of.ink).text_color(of.paper).child((index + 1).to_string()),
                () => dot.border_color(of.line).child((index + 1).to_string()),
            });
        let row = div()
            .flex()
            .items_center()
            .gap(rem(0.43))
            .child(dot)
            .child(words(*doing).flex_1().when(is_now, |this| this.font_weight(SEMIBOLD)))
            .children(note.clone().filter(|_| is_now).map(|note| words(note).mono(0.5048, cx)));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .text_color(if is_now { of.ink } else { of.ink_faint })
            .child(row)
            .children(
                share.filter(|_| is_now).map(|(done, whole)| {
                    div().pl(rem(1.43)).child(meter(*doing, done, whole.max(1.0), of.green_deep, cx))
                }),
            )
    });
    let content = div()
        .flex()
        .flex_col()
        .gap(rem(0.77))
        .child(title(format!("Opening {name}"), cx))
        .child(named("steps", Role::Status, STEPS[at]).flex().flex_col().gap(rem(0.34)).children(steps))
        .child(words("The file stays on this computer, so the next time it opens at once.").text_color(of.ink_soft));
    middle(content, cx)
}

type Act = Box<dyn Fn(&mut Window, &mut App)>;
type Take = Box<dyn Fn(PathBuf, &mut Window, &mut App)>;

/// Every way there is to open it all the same.
pub(crate) struct Ways {
    pub again: Act,
    /// The learner agrees that this site is asked for the file.
    pub allow: Act,
    pub choose: Act,
    pub take: Take,
}

pub(crate) fn failed(failure: &Failure, ways: Ways, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let wash = of.wash;
    let asks = failure.problem == "ask";
    let host = failure.host.clone().unwrap_or_default();
    let source = failure.source.clone();
    let Ways { again, allow, choose, take } = ways;
    let has_first = asks || failure.retry;
    let own = button("choose", "Choose the PDF").glyph(Glyph::Doc);
    let own = if has_first { own } else { own.primary() };
    let actions = div()
        .flex()
        .flex_wrap()
        .gap(rem(0.3846))
        .children(asks.then(|| {
            button("fetch", format!("Fetch it from {host}"))
                .primary()
                .glyph(Glyph::Down)
                .on_click(move |_, window, cx| allow(window, cx))
        }))
        .children((failure.retry && !asks).then(|| {
            button("again", "Try again")
                .primary()
                .glyph(Glyph::Refresh)
                .on_click(move |_, window, cx| again(window, cx))
        }))
        .child(own.on_click(move |_, window, cx| choose(window, cx)))
        .children(source.clone().filter(|_| !asks).map(|source| {
            button("page", "Open its page").glyph(Glyph::Ext).on_click(move |_, _, cx| browse(&source, cx))
        }))
        .child(button("all", "All papers").ghost().on_click(|_, window, cx| go(Place::at(PATH), window, cx)));
    let says =
        named("failure", if asks { Role::Group } else { Role::Alert }, failure.title.clone())
            .flex()
            .flex_col()
            .gap(rem(0.77))
            .child(title(failure.title.to_string(), cx))
            .child(words(failure.message.clone()).text_color(of.ink_soft))
            .children(source.filter(|_| asks).map(|source| {
                words(format!("Keating will ask {host} for this file: {source}")).text_color(of.ink_soft)
            }))
            .child(actions);
    middle(says, cx)
        .id("failure-page")
        .group(DROP)
        .drag_over::<ExternalPaths>(move |style, _, _, _| style.bg(wash))
        .on_drop(move |paths: &ExternalPaths, window, cx| {
            if let Some(file) = dropped(paths) {
                take(file, window, cx);
            }
        })
}
