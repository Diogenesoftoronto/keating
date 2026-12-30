//! Small things that the pages of the course and of practice share.

use gpui::{
    AnyElement, App, ClickEvent, Div, FontWeight, Hsla, IntoElement, PathBuilder, Role, SharedString, Stateful, Window,
    base, canvas, div, point, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Named, dress, icon, named, rem};
use keating_screen_codebases::{
    Go,
    blocks::{self, LineOf, Page},
    dress::{Reading as _, way},
    inline::plain,
};

use crate::data::{Came, Mark, Up};

/// The widest that a page of the course gets, and what stays free at its sides.
pub(crate) const WIDEST: f32 = 35.0;
pub(crate) const SIDE: f32 = 1.2;

/// How wide a page is at this moment, in the web app's rem.
pub(crate) fn room(window: &Window, taken: f32, most: f32) -> f32 {
    let whole = f32::from(window.viewport_size().width) / f32::from(rem(1.0).to_pixels(window.rem_size()));
    (whole - taken).min(most) - 2.0 * SIDE
}

/// What the page asks, written with the pen.
pub(crate) fn prompt(md: &str, cx: &App) -> Named {
    let look = cx.look();
    let weight = match () {
        () if look.choices.dyslexia_font => FontWeight::BOLD,
        () if look.choices.high_contrast => FontWeight::SEMIBOLD,
        () => FontWeight::NORMAL,
    };
    named("prompt", Role::Heading, plain(md))
        .aria_level(3)
        .font_family(look.fonts.margin.clone())
        .font_weight(weight)
        .text_size(rem(0.8173))
        .line_height(relative(1.38))
        .child(LineOf(md.to_owned()))
}

/// A sentence in small soft letters.
pub(crate) fn soft(md: &str, web: f32, cx: &App) -> Div {
    div().ui(web, cx).line_height(relative(1.5)).text_color(cx.colours().ink_soft).child(LineOf(md.to_owned()))
}

pub(crate) fn faint(md: &str, cx: &App) -> Div {
    soft(md, 0.5769, cx).text_color(cx.colours().ink_faint)
}

/// The same, found by a screen reader as a remark of its own.
pub(crate) fn remark(id: &'static str, md: &str, cx: &App) -> Named {
    named(id, Role::Label, plain(md))
        .ui(0.5769, cx)
        .line_height(relative(1.5))
        .text_color(cx.colours().ink_faint)
        .child(LineOf(md.to_owned()))
}

/// Something to know before the questions, in a dashed frame.
pub(crate) fn brief(id: &'static str, md: &str, role: Role, cx: &App) -> Named {
    let of = cx.colours();
    named(id, role, plain(md))
        .px(rem(0.58))
        .py(rem(0.43))
        .border_1()
        .border_dashed()
        .border_color(of.line)
        .rounded(rem(0.1923))
        .ui(0.625, cx)
        .line_height(relative(1.5))
        .text_color(of.ink_soft)
        .child(LineOf(md.to_owned()))
}

/// Words that do something, in the middle of others.
pub(crate) fn link(
    id: impl Into<SharedString>,
    md: &str,
    act: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    cx: &App,
) -> base::Button {
    let of = cx.colours();
    base::Button::new(id.into())
        .accessibility_label(plain(md))
        .role(Role::Link)
        .justify_start()
        .text_left()
        .min_w_0()
        .underline()
        .text_color(of.green_deep)
        .text_decoration_color(of.green_deep.opacity(0.4))
        .cursor_pointer()
        .hover(|style| style.text_decoration_color(of.green_deep))
        .focus_visible(|style| style.focus_line(cx))
        .on_click(act)
        .child(LineOf(md.to_owned()))
}

/// The same for words that lead somewhere.
pub(crate) fn leads(id: impl Into<SharedString>, md: &str, address: &str, go: &Go, cx: &App) -> base::Button {
    let (go, address) = (go.clone(), address.to_owned());
    link(id, md, move |_, window, cx| go(&address, window, cx), cx)
}

/// A row as wide as its place that leads somewhere.
pub(crate) fn row(id: impl Into<SharedString>, name: String, address: &str, go: &Go, cx: &App) -> base::Button {
    let (go, address) = (go.clone(), address.to_owned());
    way(id.into(), name, cx).w_full().on_click(move |_, window, cx| go(&address, window, cx))
}

/// The way up from a page, in small letters above it.
pub(crate) fn up(to: &Up, go: &Go, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let (go, address) = (go.clone(), to.go.clone());
    base::Button::new("up")
        .accessibility_label(plain(&to.md))
        .flex()
        .items_center()
        .gap(rem(0.24))
        .py(rem(0.14))
        .ui(0.5769, cx)
        .font_weight(dress::MEDIUM)
        .line_height(relative(1.4))
        .text_color(of.ink_soft)
        .cursor_pointer()
        .hover(|style| style.text_color(of.green_deep).underline())
        .focus_visible(|style| style.focus_line(cx))
        .on_click(move |_, window, cx| go(&address, window, cx))
        .child(icon(Glyph::Left).size(12.0))
        .child(LineOf(to.md.clone()))
}

/// Where the learner is, at the right of the head, with a mark for each step.
pub(crate) fn head(way_up: Option<AnyElement>, place: &str, marks: &[Mark], cx: &App) -> Div {
    div()
        .flex()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap_x(rem(1.0))
        .gap_y(rem(0.24))
        .children(way_up)
        .child(
            div()
                .flex()
                .items_center()
                .gap(rem(0.48))
                .child(keating_kit::eyebrow(plain(place), cx).role(Role::Status))
                .child(bars(marks, cx)),
        )
}

/// A short bar for each step. What is hollow was not done.
pub(crate) fn bars(marks: &[Mark], cx: &App) -> Div {
    let of = cx.colours();
    let bar = |mark: &Mark| {
        let ground = |colour: Hsla| div().h_full().bg(colour);
        let inside = match mark.result {
            None => ground(of.line).w_full(),
            Some(Came::Read) => ground(of.ink_faint).w_full(),
            Some(Came::Alone) => ground(of.green_deep).w_full(),
            Some(Came::Help) => {
                div().flex().size_full().child(ground(of.green_deep).w_1_2()).child(ground(of.line).w_1_2())
            }
            Some(Came::Missed) => div()
                .flex()
                .gap(px(2.0))
                .size_full()
                .overflow_hidden()
                .children((0..5).map(|_| ground(of.red).flex_none().w(px(3.0)))),
        };
        div()
            .flex_none()
            .w(rem(0.72))
            .h(rem(if mark.now { 0.3846 } else { 0.1923 }))
            .rounded(px(1.0))
            .when(mark.now, |this| this.border(px(1.5)).border_color(of.ink))
            .child(inside)
    };
    div().flex().items_center().gap(rem(0.1923)).children(marks.iter().map(bar))
}

/// A small sign for what a step came to. Hollow: not done. Grey: seen. Half: with help. Full: alone. Struck through:
/// missed.
pub(crate) fn dot(mark: &Mark, cx: &App) -> AnyElement {
    let of = cx.colours();
    let circle = |edge: Hsla| {
        div()
            .relative()
            .flex_none()
            .size(rem(0.5529))
            .rounded_full()
            .border(px(1.5))
            .border_color(edge)
            .overflow_hidden()
    };
    let sign = match mark.result {
        None => circle(of.ink_faint),
        Some(Came::Read) => circle(of.ink_faint).bg(of.ink_faint),
        Some(Came::Alone) => circle(of.green_deep).bg(of.green_deep),
        Some(Came::Help) => {
            circle(of.green_deep).child(div().absolute().left_0().top_0().h_full().w_1_2().bg(of.green_deep))
        }
        Some(Came::Missed) => circle(of.red).child(
            canvas(
                |_, _, _| (),
                move |bounds, (), window, _| {
                    let mut line = PathBuilder::stroke(px(1.5));
                    line.move_to(point(bounds.left(), bounds.bottom()));
                    line.line_to(point(bounds.right(), bounds.top()));
                    if let Ok(line) = line.build() {
                        window.paint_path(line, of.red);
                    }
                },
            )
            .absolute()
            .size_full(),
        ),
    };
    match &mark.words {
        Some(says) => {
            named(SharedString::from(format!("mark {says}")), Role::Image, says.clone()).child(sign).into_any_element()
        }
        None => sign.into_any_element(),
    }
}

/// The number of a unit in a circle, or a sign in its place.
pub(crate) fn counter(inside: AnyElement, web: f32, look: Look, cx: &App) -> Div {
    let of = cx.colours();
    let (edge, ground, ink) = match look {
        Look::Plain => (of.line, of.paper, of.ink_soft),
        Look::Done => (of.green_deep, of.wash, of.green_deep),
        Look::Here => (of.ink, of.ink, of.paper),
    };
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(rem(web))
        .rounded_full()
        .border_1()
        .border_color(edge)
        .bg(ground)
        .text_color(ink)
        .mono(web * 0.46, cx)
        .font_weight(dress::SEMIBOLD)
        .child(inside)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Look {
    Plain,
    Done,
    Here,
}

/// The width of a page of the course, in the middle of its column, with everything on it from top to bottom.
pub(crate) fn sheet_of_paper(id: &'static str, name: String, gap: f32) -> (Div, Named) {
    let page = named(id, Role::Article, name)
        .w_full()
        .max_w(rem(WIDEST))
        .px(rem(SIDE))
        .pt(rem(1.1))
        .pb(rem(3.5))
        .flex()
        .flex_col()
        .gap(rem(gap));
    (div().flex().justify_center().w_full(), page)
}

/// A title in the middle of a page.
pub(crate) fn part(name: &'static str, cx: &App) -> Named {
    keating_kit::heading(3, name, cx).ui(0.7692, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.35))
}

/// Buttons in a row that breaks when there is no room.
pub(crate) fn doors() -> Div {
    div().flex().flex_wrap().items_center().gap(rem(0.3846))
}

/// A place that shows a page and scrolls. It starts again at its top when another page comes.
pub(crate) fn scroller(id: &'static str, scroll: &gpui::ScrollHandle) -> Stateful<Div> {
    div().id(id).size_full().overflow_y_scroll().track_scroll(scroll)
}

/// A title in the typeface for reading, with code in it.
pub(crate) fn title(id: &'static str, level: usize, md: &str, web: f32, cx: &App) -> Named {
    named(id, Role::Heading, plain(md))
        .aria_level(level)
        .reading(web, cx)
        .font_weight(dress::SEMIBOLD)
        .line_height(relative(1.27))
        .child(LineOf(md.to_owned()))
}

/// What is said about an answer: Markdown that can be selected, with links.
pub(crate) fn told(md: &str, page: &Page, cx: &App) -> base::TextView {
    blocks::text(md, page, cx).ui(0.673, cx).line_height(relative(1.5))
}
