//! The days of the chosen time: how many lessons each had, and which.

use std::collections::{BTreeSet, HashMap};

use gpui::{AnyElement, App, Entity, base, div, prelude::*, relative};
use jiff::{ToSpan as _, civil::Date};
use keating_contracts::{learning::usage::active_at, session::SessionSummary};
use keating_kit::{ActiveLook as _, Dress as _, amount, calendar, chip, dress::SEMIBOLD, heading, rem};

use crate::{
    desk::Desk,
    parts::{caption, count, open_lesson, section, title},
    time,
};

fn every_day(first: Date, last: Date) -> Vec<Date> {
    first.series(1.day()).take_while(|day| *day <= last).collect()
}

/// `Claude · thinking low · 6 messages`
fn facts(session: &SessionSummary) -> String {
    let named = |field: &str| session.get(field).as_str().map(str::trim).filter(|name| !name.is_empty());
    let model = named("modelName").or(named("modelId")).unwrap_or("Model not recorded");
    let level = named("thinkingLevel").unwrap_or("not recorded");
    format!("{model} · thinking {level} · {}", count(session.message_count() as usize, "message"))
}

pub fn days(desk: &Entity<Desk>, is_narrow: bool, cx: &App) -> AnyElement {
    let read = desk.read(cx);
    let of = cx.colours();
    let today = time::day(read.now);
    let mut by_day: HashMap<Date, Vec<&SessionSummary>> = HashMap::new();
    for session in read.recent().filter(|session| active_at(session) != 0) {
        by_day.entry(time::day(active_at(session))).or_default().push(session);
    }
    let years: BTreeSet<i16> = by_day.keys().map(|day| day.year()).collect();
    let latest = years.last().copied().unwrap_or(today.year());
    let year = read.looking.year.filter(|year| years.contains(year)).unwrap_or(latest);
    let shown = match read.range.days() {
        Some(days) => every_day(today.saturating_sub(days.days()), today),
        None => {
            let first = Date::constant(year, 1, 1);
            every_day(first, first.last_of_year())
        }
    };
    let lessons = |day: &Date| by_day.get(day).map_or(&[][..], Vec::as_slice);
    let active = shown.iter().filter(|day| by_day.contains_key(day)).count();
    let total: usize = shown.iter().map(|day| lessons(day).len()).sum();
    let reading = format!("{} on {}", count(total, "lesson"), count(active, "active day"));
    let place = |wanted: Date| shown.iter().position(|day| *day == wanted);
    let last_active = || shown.iter().rposition(|day| by_day.contains_key(day));
    let chosen = read.looking.day.and_then(place).or_else(last_active);
    let amounts = shown.iter().map(|day| {
        let lessons = lessons(day).len();
        amount(time::named(*day), lessons as f64, count(lessons, "lesson"))
    });
    let weekday = shown.first().map_or(0, |day| day.weekday().to_sunday_zero_offset() as usize);
    let every = shown.len();
    let (looked, all) = (desk.clone(), shown.clone());
    let grid = calendar(
        "days",
        reading.clone(),
        ["Day", "Lessons"],
        amounts.collect(),
        weekday,
        chosen,
        move |index, _, cx| {
            let day = all.get(index).copied();
            looked.update(cx, |desk, cx| desk.look(cx, |looking| looking.day = day));
        },
    );
    let years = (read.range.days().is_none() && years.len() > 1).then(|| {
        div().flex().flex_wrap().gap(rem(0.3)).children(years.iter().map(|other| {
            let (desk, other) = (desk.clone(), *other);
            chip(("year", other as u32), other.to_string()).chosen(other == year).on_change(move |_, _, cx| {
                desk.update(cx, |desk, cx| {
                    desk.look(cx, |looking| (looking.year, looking.day) = (Some(other), None));
                });
            })
        }))
    });
    let of_day = chosen.map(|index| {
        let day = shown[index];
        let rows = lessons(&day).iter().map(|session| {
            let (desk, id) = (desk.clone(), session.id().to_owned());
            let (title, facts) = (title(session), facts(session));
            base::Button::new(gpui::ElementId::Name(format!("on day {id}").into()))
                .accessibility_label(format!("Open {title}. {facts}"))
                .w_full()
                .line_height(relative(1.35))
                .flex_col()
                .items_start()
                .py(rem(0.2))
                .px(rem(0.2))
                .rounded(rem(0.12))
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.focus_line(cx))
                .on_click(move |_, window, cx| open_lesson(&id, &desk, window, cx))
                .child(div().w_full().truncate().text_left().ui(0.6, cx).font_weight(SEMIBOLD).child(title))
                .child(div().w_full().truncate().text_left().mono(0.5, cx).text_color(of.ink_soft).child(facts))
        });
        let rows: Vec<_> = rows.collect();
        let none = rows.is_empty().then(|| caption("No lessons on this day.", cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.15))
            .border_color(of.line_soft)
            .line_height(relative(1.35))
            .child(heading(3, time::named(day), cx).ui(0.6, cx))
            .children(rows)
            .children(none)
    });
    // A short time leaves room beside it for the lessons of the chosen day.
    let weeks = (every + weekday).div_ceil(7);
    let is_beside = !is_narrow && weeks <= 14;
    let grid =
        div().min_w_0().when(is_beside, |this| this.flex_none().w(rem((weeks as f32 * 1.12).max(9.5)))).child(grid);
    let both = div().flex().gap(rem(0.8)).when(!is_beside, |this| this.flex_col().gap(rem(0.4))).child(grid);
    let of_day = of_day.map(|day| {
        if is_beside { day.flex_1().min_w_0().pl(rem(0.7)).border_l_1() } else { day.pt(rem(0.4)).border_t_1() }
    });
    section("Daily activity", false, cx)
        .child(caption(reading, cx))
        .children(years)
        .child(both.children(of_day))
        .into_any_element()
}
