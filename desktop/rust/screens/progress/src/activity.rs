//! What the learner did: the days, the lessons, the topics, the models and what they cost.

use gpui::{AnyElement, App, Context, Entity, IntoElement, Render, Role, Window, base, div, prelude::*, relative};
use keating_contracts::{
    learning::usage::{Basis, Range, Spending, Window as Looked, active_at, change, dollars, first_sentence, tokens},
    session::SessionSummary,
};
use keating_frame::{ActiveKeating as _, browse};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, chip, choice, dress::SEMIBOLD, empty, icon, meter, named, rem,
    segmented, stat,
};

use crate::{
    days::days,
    desk::Desk,
    parts::{self, caption, count, open_lesson, pair, percent, section, title, whole},
    said::{said, timeline},
    time,
    topics::topics,
};

pub struct Activity {
    desk: Entity<Desk>,
}

impl Activity {
    pub fn new(desk: Entity<Desk>, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self { desk }
    }

    /// What the page is about, and the choice of the time.
    fn period(&self, cx: &App) -> impl IntoElement + use<> {
        let read = self.desk.read(cx);
        let range = read.range;
        let about = match range {
            Range::All => format!("All {} on this computer.", count(read.sessions.len(), "saved lesson")),
            range => format!("Lessons last active in the past {}, on this computer.", range.label()),
        };
        let desk = self.desk.clone();
        let ranges = Range::EVERY.map(|range| choice(range, range.label()));
        div().flex().flex_wrap().items_center().justify_between().gap(rem(0.4)).child(caption(about, cx)).child(
            segmented("period", "Period", ranges, range, move |range, _, cx| {
                desk.update(cx, |desk, cx| desk.choose(range, cx));
            })
            .small(),
        )
    }

    fn tiles(&self, is_narrow: bool, cx: &App) -> AnyElement {
        let read = self.desk.read(cx);
        let Looked { range, current, previous } = Looked::new(&read.sessions, read.range, read.now, time::day_number);
        let label = range.label().to_lowercase();
        let changed = |now: f64, before: fn(&keating_contracts::learning::usage::Totals) -> f64| {
            change(now, previous.as_ref().map(before), &label)
        };
        let days = current.active_days;
        let per_day = if days == 0 { 0.0 } else { current.messages / days as f64 };
        let on_days = if current.sessions == 0 { "No lessons yet".to_owned() } else { count(days, "active day") };
        let tiles = [
            (
                "Lessons",
                whole(current.sessions as f64),
                on_days,
                changed(current.sessions as f64, |past| past.sessions as f64),
            ),
            (
                "Messages",
                whole(current.messages),
                format!("{} per active day", keating_contracts::number::fixed(per_day, 1)),
                changed(current.messages, |past| past.messages),
            ),
            (
                "Estimated spend",
                dollars(current.cost),
                "From the usage each provider reported".to_owned(),
                changed(current.cost, |past| past.cost),
            ),
        ];
        let of = cx.colours();
        let tiles = tiles.map(|(label, value, support, comparison)| {
            div()
                .flex()
                .flex_col()
                .flex_1()
                .justify_center()
                .min_w_0()
                .py(rem(0.48))
                .px(rem(0.673))
                .framed(of.line)
                .bg(of.card)
                .child(stat(label, value, support, cx))
                .children(comparison.map(|comparison| caption(comparison, cx)))
        });
        let row = div().flex().flex_1().gap(rem(0.577));
        if is_narrow { row } else { row.flex_col() }.children(tiles).into_any_element()
    }

    fn lessons(&self, cx: &App) -> AnyElement {
        let read = self.desk.read(cx);
        let is_deep = read.looking.is_deep;
        let mut lessons: Vec<_> = read.recent().collect();
        if is_deep {
            lessons.sort_by_key(|session| std::cmp::Reverse(session.message_count()));
        }
        lessons.truncate(if is_deep { 5 } else { 8 });
        let desk = self.desk.clone();
        let deepest = chip("deepest", "Longest").chosen(is_deep).on_change(move |is_deep, _, cx| {
            desk.update(cx, |desk, cx| desk.look(cx, |looking| looking.is_deep = is_deep));
        });
        let about =
            if is_deep { "The lessons with the most messages in this time" } else { "The latest lessons in this time" };
        let card = section("Recent lessons", false, cx)
            .child(div().flex().items_center().justify_between().child(caption(about, cx)).child(deepest));
        if lessons.is_empty() {
            let none = match read.sessions.is_empty() {
                true => empty("No lessons yet").sentence("Begin a lesson, and what you did appears here."),
                false => empty("No lessons in this time").sentence("Choose a longer time to see older ones."),
            };
            return card.child(none).into_any_element();
        }
        let rows = lessons.into_iter().enumerate();
        card.children(rows.map(|(index, session)| self.lesson(session, is_deep.then_some(index + 1), cx)))
            .into_any_element()
    }

    fn lesson(&self, session: &SessionSummary, rank: Option<usize>, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (desk, id) = (self.desk.clone(), session.id().to_owned());
        let title = rank.map_or_else(|| title(session), |rank| format!("{rank}. {}", title(session)).into());
        let (day, messages) = (time::short(active_at(session)), count(session.message_count() as usize, "message"));
        let sentence = first_sentence(session.preview());
        base::Button::new(gpui::ElementId::Name(format!("lesson {id}").into()))
            .accessibility_label(format!("Open {title}. {day}, {messages}, {} tokens", whole(tokens(session))))
            .w_full()
            .justify_start()
            .gap(rem(0.5))
            .py(rem(0.36))
            .border_t_1()
            .border_color(of.line_soft)
            .cursor_pointer()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(move |_, window, cx| open_lesson(&id, &desk, window, cx))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .line_height(relative(1.35))
                    .child(div().truncate().text_left().ui(0.625, cx).font_weight(SEMIBOLD).child(title))
                    .child(div().truncate().text_left().ui(0.56, cx).text_color(of.ink_soft).child(sentence)),
            )
            .child(
                div()
                    .flex_none()
                    .text_right()
                    .line_height(relative(1.35))
                    .mono(0.5, cx)
                    .text_color(of.ink_soft)
                    .child(day)
                    .child(div().child(messages)),
            )
            .child(div().flex_none().child(icon(Glyph::Chevr)))
    }

    /// What each model had of the time. It is a table already, so it needs no other.
    fn models(&self, is_narrow: bool, cx: &App) -> AnyElement {
        let of = cx.colours();
        let Spending { rows, basis } = Spending::of(self.desk.read(cx).recent());
        let (about, share) = match basis {
            Basis::Cost => (
                "Estimated from the token counts and prices each provider reported. Your provider's own bill is the \
                 authority.",
                "Share of spend",
            ),
            Basis::Tokens => {
                ("No prices were reported in this time, so models are compared by tokens.", "Share of tokens")
            }
        };
        let card = section("Models and cost", false, cx);
        if rows.is_empty() {
            return card.child(caption("No model was used in this time.", cx)).into_any_element();
        }
        let line = |cells: [AnyElement; 5]| {
            let widths = [2.2, 0.8, 1.1, 1.0, 1.7];
            let cells = cells.into_iter().zip(widths).enumerate().filter(move |(column, _)| !is_narrow || *column != 1);
            div().flex().items_center().gap(rem(0.4)).py(rem(0.3)).children(cells.map(|(column, (cell, width))| {
                let cell = div().flex_grow(width).flex_basis(gpui::px(0.0)).min_w_0().child(cell);
                match column {
                    0 => cell,
                    4 => cell.pl(rem(0.5)),
                    _ => cell.text_right(),
                }
            }))
        };
        let head = ["Model", "Lessons", "Tokens", "Est. cost", share];
        let head = named("models head", Role::Row, head.join(", "))
            .mono(0.5, cx)
            .text_color(of.ink_soft)
            .child(line(head.map(|name| div().child(name).into_any_element())));
        let first = &rows[0];
        let reading = format!("{} has the largest {} at {}", first.label, share.to_lowercase(), percent(first.share));
        let rows = rows.iter().enumerate().map(|(index, row)| {
            let cost = if row.cost > 0.0 { dollars(row.cost) } else { "Not priced".to_owned() };
            let (lessons, tokens, part) = (whole(row.sessions as f64), whole(row.tokens), percent(row.share));
            let name = format!(
                "{}: {}, {tokens} tokens, {cost}, {part} of {}",
                row.label,
                count(row.sessions, "lesson"),
                if basis == Basis::Cost { "spend" } else { "tokens" }
            );
            let share = div()
                .flex()
                .items_center()
                .gap(rem(0.35))
                .child(meter(
                    format!("{}: {}", row.label, share.to_lowercase()),
                    row.share as f32,
                    1.0,
                    of.series[0],
                    cx,
                ))
                .child(div().flex_none().w(rem(1.5)).text_right().child(part));
            named(("model", index), Role::Row, name).border_t_1().border_color(of.line_soft).ui(0.58, cx).child(line([
                div().font_weight(SEMIBOLD).child(row.label.clone()).into_any_element(),
                lessons.into_any_element(),
                tokens.into_any_element(),
                cost.into_any_element(),
                share.into_any_element(),
            ]))
        });
        let table = named("models", Role::Table, reading).child(head).children(rows.collect::<Vec<_>>());
        let has_account = cx.keating().connected.as_ref().is_some_and(|connected| connected.account.is_some());
        let account = has_account.then(|| {
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.3))
                .child(caption("Your account at Not Organic says what was charged to your credit.", cx))
                .child(
                    button("charges", "Open the account page")
                        .ghost()
                        .small()
                        .after(Glyph::Ext)
                        .on_click(|_, _, cx| browse(keating_tutor::notorganic::account_page(), cx)),
                )
        });
        card.child(caption(about, cx)).child(table).children(account).into_any_element()
    }
}

impl Render for Activity {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_narrow = parts::is_narrow(window, cx);
        let page = parts::page("activity", &self.desk, cx).child(self.period(cx));
        let read = self.desk.read(cx);
        let is_empty = !read.sessions.is_empty() && read.recent().next().is_none();
        let nothing = is_empty.then(|| {
            let desk = self.desk.clone();
            let all = button("all-time", "Show all time")
                .on_click(move |_, _, cx| desk.update(cx, |desk, cx| desk.choose(Range::All, cx)));
            empty(format!("Nothing in the past {}", read.range.label())).child(all)
        });
        let page = match parts::not_read(&self.desk, cx) {
            Some(waiting) => page.child(waiting),
            None => {
                let (days, tiles) = (days(&self.desk, is_narrow, cx), self.tiles(is_narrow, cx));
                let first = if is_narrow {
                    div().flex().flex_col().gap(rem(0.577)).child(tiles).child(days)
                } else {
                    pair(false, (1.7, days), (1.0, tiles))
                };
                let beside = div().flex().flex_col().flex_1().gap(rem(0.577));
                let beside = beside.child(topics(&self.desk, cx)).child(said(&self.desk, cx));
                page.children(nothing)
                    .child(first)
                    .child(pair(is_narrow, (1.2, self.lessons(cx)), (1.0, beside.into_any_element())))
                    .child(self.models(is_narrow, cx))
                    .child(timeline(&self.desk, cx))
            }
        };
        div().size_full().flex().flex_col().child(parts::head("", cx)).child(page)
    }
}
