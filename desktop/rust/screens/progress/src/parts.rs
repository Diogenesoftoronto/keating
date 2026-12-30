//! Small pieces that the pages of this screen share.

use gpui::{AnyElement, App, Div, Entity, SharedString, Stateful, Window, div, prelude::*, px, relative};
use keating_contracts::{number::shown, session::SessionSummary};
use keating_frame::{Place, everywhere, go};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Named, app_bar, button, card, chart_title, choice, loading_block, rem, tabs,
    warning, words,
};

use crate::{RESULTS, TEACHING, desk::Desk, screen::show};

/// `1 lesson`, `1,200 lessons`.
pub fn count(count: usize, thing: &str) -> String {
    let ending = if count == 1 { "" } else { "s" };
    format!("{} {thing}{ending}", whole(count as f64))
}

/// `1,200`
pub fn whole(number: f64) -> String {
    shown(number, 0)
}

pub fn percent(share: f64) -> String {
    format!("{}%", keating_contracts::number::round(share * 100.0))
}

/// Whether there is room for one card in a row only.
pub fn is_narrow(window: &Window, cx: &App) -> bool {
    window.viewport_size().width < px(860.0 * cx.look().scale())
}

/// The part of a page that scrolls. It opens where the learner left it.
pub fn page(name: &str, desk: &Entity<Desk>, cx: &mut App) -> Column {
    let scroll = desk.update(cx, |desk, _| desk.scroll(name));
    let ground = div().id(SharedString::from(format!("page {name}"))).flex_1().min_h_0();
    let column = div()
        .w_full()
        .max_w(rem(58.0))
        .mx_auto()
        .flex()
        .flex_col()
        .gap(rem(0.577))
        .px(rem(1.0))
        .pt(rem(0.7))
        .pb(rem(1.6))
        .ui(0.625, cx)
        .line_height(relative(1.45));
    Column { ground: ground.overflow_y_scroll().track_scroll(&scroll), column }
}

/// A page's column in the middle of the window.
#[derive(IntoElement)]
pub struct Column {
    ground: Stateful<Div>,
    column: Div,
}

impl gpui::ParentElement for Column {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.column.extend(children);
    }
}

impl gpui::RenderOnce for Column {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        self.ground.child(self.column)
    }
}

/// Two cards beside each other, or below each other where there is no room. The numbers say how wide each is.
pub fn pair(is_narrow: bool, left: (f32, AnyElement), right: (f32, AnyElement)) -> Div {
    let row = div().flex().gap(rem(0.577));
    if is_narrow {
        return row.flex_col().child(left.1).child(right.1);
    }
    let part = |(share, content): (f32, AnyElement)| {
        div().flex().flex_col().min_w_0().flex_grow(share).flex_basis(px(0.0)).child(content)
    };
    row.child(part(left)).child(part(right))
}

/// A card with a title. What does not follow the chosen period says so.
pub fn section(title: &'static str, is_of_all_time: bool, cx: &App) -> keating_kit::surface::Card {
    let whole = is_of_all_time.then(|| words("Covers all time").mono(0.5, cx).text_color(cx.colours().ink_soft));
    card().flex_1().child(
        div()
            .flex()
            .items_center()
            .justify_between()
            .gap(rem(0.4))
            .child(chart_title(title, cx).flex_1().min_w_0())
            .children(whole),
    )
}

/// A quiet sentence under a title or a chart.
pub fn caption(remark: impl Into<SharedString>, cx: &App) -> Named {
    words(remark).ui(0.54, cx).line_height(relative(1.4)).text_color(cx.colours().ink_soft)
}

/// What stands on a page as long as the learner's records are not there.
pub fn not_read(desk: &Entity<Desk>, cx: &App) -> Option<AnyElement> {
    let read = desk.read(cx);
    if let Some(failure) = &read.failure {
        let desk = desk.clone();
        let again = button("again", "Try again").glyph(Glyph::Refresh).on_click(move |_, _, cx| {
            desk.update(cx, |desk, cx| desk.read_again(cx));
        });
        let part = div().flex().flex_col().items_start().gap(rem(0.5));
        return Some(part.child(warning(failure.clone(), cx)).child(again).into_any_element());
    }
    (!read.is_read).then(|| loading_block("Loading your records", cx).into_any_element())
}

pub fn title(session: &SessionSummary) -> SharedString {
    if session.title().is_empty() { "Untitled lesson".into() } else { session.title().to_owned().into() }
}

/// Opens a lesson where it belongs: beside what it is about, or on its own.
pub fn open_lesson(id: &str, desk: &Entity<Desk>, window: &mut Window, cx: &mut App) {
    let home = desk.read(cx).sessions.iter().find(|session| session.id() == id).and_then(SessionSummary::home);
    let place = home.and_then(|home| Place::of_lesson(&home, id, cx));
    go(place.unwrap_or_else(|| Place::new("lesson", id.to_owned())), window, cx);
}

/// Whether this lesson can still be opened.
pub fn is_there(id: &str, desk: &Entity<Desk>, cx: &App) -> bool {
    desk.read(cx).sessions.iter().any(|session| session.id() == id)
}

/// The bar of this screen, and the way between its parts.
pub fn head(chosen: &'static str, cx: &mut App) -> Div {
    let bar = app_bar("Learning").subtitle("From the lessons on this computer").child(
        button("coming-up", "Coming up")
            .ghost()
            .small()
            .glyph(Glyph::Calendar)
            .on_click(|_, window, cx| go(Place::at("review"), window, cx)),
    );
    let parts = [choice("", "Activity"), choice(RESULTS, "What you showed"), choice(TEACHING, "How Keating teaches")];
    let tabs = tabs("progress parts", "Parts of Learning", parts, chosen, show);
    div()
        .flex_none()
        .flex()
        .flex_col()
        .child(bar.child(everywhere(cx)))
        .child(div().flex_none().bg(cx.colours().paper).child(tabs))
}

/// One name out of several sentences, for a screen reader.
pub fn sentences<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
    let mut name = String::new();
    for part in parts.into_iter().map(str::trim).filter(|part| !part.is_empty()) {
        name.push_str(match name.chars().last() {
            None => "",
            Some('.' | '?' | '!' | '…' | ':') => " ",
            Some(_) => ". ",
        });
        name.push_str(part);
    }
    name
}
