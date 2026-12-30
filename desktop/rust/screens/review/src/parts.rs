//! Small pieces that the pages of this screen share.

use gpui::{AnyElement, App, Div, Entity, ExternalPaths, Role, Stateful, div, prelude::*, relative};
use keating_contracts::learning::{
    anki::thousands,
    cards::{Card, NEVER_DUE},
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Named, button, choice, icon, icon_button, loading_block, named, rem,
    tabs as kit_tabs, warning,
};

use crate::{DECKS, GOALS, desk::Desk, screen::show, transfer};

/// `1 card`, `1,200 cards`.
pub fn count(count: usize, thing: &str) -> String {
    let ending = if count == 1 { "" } else { "s" };
    format!("{} {thing}{ending}", thousands(count))
}

/// The part of a page that scrolls. It opens where the learner left it.
pub fn page(name: &str, desk: &Entity<Desk>, cx: &mut App) -> Column {
    let scroll = desk.update(cx, |desk, _| desk.scroll(name));
    let ground = div().id(gpui::SharedString::from(format!("page {name}"))).flex_1().min_h_0();
    let column = div()
        .w_full()
        .max_w(rem(58.0))
        .mx_auto()
        .flex()
        .flex_col()
        .gap(rem(0.85))
        .px(rem(1.0))
        .pt(rem(0.8))
        .pb(rem(2.0))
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

impl Column {
    /// Narrower, for a page that is mostly text.
    pub fn for_reading(mut self) -> Self {
        self.column = self.column.max_w(rem(44.0));
        self
    }
}

impl gpui::ParentElement for Column {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.column.extend(children);
    }
}

impl gpui::RenderOnce for Column {
    fn render(self, _: &mut gpui::Window, _: &mut App) -> impl IntoElement {
        self.ground.child(self.column)
    }
}

/// A frame around one part of the page.
pub fn panel(cx: &App) -> Div {
    let of = cx.colours();
    div().flex().flex_col().min_w_0().framed(of.line).bg(of.card)
}

/// What stands on a page as long as the learner's records are not there.
pub fn not_read(desk: &Entity<Desk>, cx: &App) -> Option<AnyElement> {
    let read = desk.read(cx);
    if let Some(failure) = &read.failure {
        let desk = desk.clone();
        let again = button("again", "Reload queue").glyph(Glyph::Refresh).on_click(move |_, _, cx| {
            desk.update(cx, |desk, cx| desk.read_again(cx));
        });
        let part = div().flex().flex_col().items_start().gap(rem(0.5));
        return Some(part.child(warning(failure.clone(), cx)).child(again).into_any_element());
    }
    (!read.is_read).then(|| loading_block("Loading your review queue", cx).into_any_element())
}

/// What came of the last thing the learner did, along the bottom of the window.
pub fn notice(desk: &Entity<Desk>, cx: &App) -> Option<Named> {
    let (notice, of) = (desk.read(cx).notice.clone()?, cx.colours());
    let (role, colour, glyph) = if notice.is_problem {
        (Role::Alert, of.amber, Glyph::Alert)
    } else {
        (Role::Status, of.green_deep, Glyph::Check)
    };
    let desk = desk.clone();
    let dismiss = icon_button("dismiss", Glyph::X, "Dismiss").small().on_click(move |_, _, cx| {
        desk.update(cx, |desk, cx| {
            desk.notice = None;
            cx.notify();
        });
    });
    Some(
        named("notice", role, notice.words.clone())
            .flex_none()
            .flex()
            .items_center()
            .gap(rem(0.34))
            .px(rem(1.0))
            .py(rem(0.35))
            .border_t_1()
            .border_color(of.line)
            .bg(of.paper)
            .ui(0.5769, cx)
            .child(div().flex_none().text_color(colour).child(icon(glyph)))
            .child(div().flex_1().min_w_0().child(notice.words))
            .child(dismiss),
    )
}

/// How long ago something was, in days.
pub fn ago(then: i64, now: i64) -> String {
    match (now - then) / 86_400_000 {
        ..=0 => "today".to_owned(),
        1 => "yesterday".to_owned(),
        days => format!("{days} days ago"),
    }
}

/// When something comes, in a sentence: `in 10 minutes`, `tomorrow`, `in 6 days`. The days are those of the short form
/// that stands on the cards.
pub fn until(then: i64, now: i64) -> String {
    let minutes = (then - now + 59_999) / 60_000;
    let days = (then - now + 43_200_000) / 86_400_000;
    match minutes {
        ..=0 => "now".to_owned(),
        1..60 => format!("in {}", count(minutes as usize, "minute")),
        60..1440 => format!("in {}", count((minutes as usize + 30) / 60, "hour")),
        _ if days <= 1 => "tomorrow".to_owned(),
        _ => format!("in {days} days"),
    }
}

/// When the first of these cards comes back. A card that is suspended in Anki does not.
pub fn next_due<'a>(cards: impl IntoIterator<Item = &'a Card>) -> Option<i64> {
    cards.into_iter().map(|card| card.srs.due_at).filter(|due| *due < NEVER_DUE).min()
}

/// The way between the parts of this screen, and whatever stands beside it. A file that is dropped on it is imported.
pub fn tabs(chosen: &'static str, desk: &Entity<Desk>, cx: &App) -> impl IntoElement + use<> {
    let read = desk.read(cx);
    let decks = choice(DECKS, "Decks").count(read.decks.len());
    let open = read.goals.iter().filter(|goal| goal["status"] != "completed").count();
    let goals = choice(GOALS, "Goals and plans").count(open + read.plans.len());
    div().flex_none().bg(cx.colours().paper).child(kit_tabs(
        "review parts",
        "Parts of Coming up",
        [choice("", "What is due"), decks, goals],
        chosen,
        |place, window, cx| {
            show(place, window, cx);
        },
    ))
}

/// A page on which a file can be dropped to import its decks.
pub fn takes_files(page: Div, desk: &Entity<Desk>, cx: &App) -> Div {
    let (desk, wash) = (desk.clone(), cx.colours().wash);
    page.drag_over::<ExternalPaths>(move |style, _, _, _| style.bg(wash)).on_drop(
        move |files: &ExternalPaths, _, cx| {
            if let Some(path) = files.paths().first() {
                transfer::import(&desk, path.clone(), cx);
            }
        },
    )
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
