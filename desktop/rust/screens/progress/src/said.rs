//! What the learner said of the answers, and when they studied what.

use gpui::{AnyElement, App, Entity, div, prelude::*};
use keating_contracts::learning::usage::{SAID, first_topic, lesson_of, remarks, shown_end, timeline as lessons};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, amount, button, empty, plots::Span, rem, stack_bar, timeline as spans,
};

use crate::{
    desk::Desk,
    parts::{caption, count, is_there, open_lesson, percent, section},
    time,
};

/// The timeline begins with so many of the latest lessons.
const FIRST: usize = 12;

pub fn said(desk: &Entity<Desk>, cx: &App) -> AnyElement {
    let read = desk.read(cx);
    let groups = SAID.map(|(signal, label)| (signal, label, remarks(read.records("feedback"), signal)));
    let total: usize = groups.iter().map(|(.., remarks)| remarks.len()).sum();
    let card = section("How lessons are landing", true, cx).child(caption(
        "What you said about answers, and remarks read as reactions. None of it says what you learned.",
        cx,
    ));
    if total == 0 {
        let none = empty("Nothing said yet").sentence("Say under an answer whether it helped, and it is counted here.");
        return card.child(none).into_any_element();
    }
    // The largest group first says what the page shows; a group without remarks keeps its place and its colour.
    let first = groups.iter().find(|(.., remarks)| !remarks.is_empty()).map(|(signal, ..)| *signal);
    let chosen = read.looking.remark.or(first);
    let place = groups.iter().position(|(signal, ..)| Some(*signal) == chosen);
    let parts =
        groups.iter().map(|(_, label, remarks)| amount(*label, remarks.len() as f64, remarks.len().to_string()));
    let reading = groups.iter().map(|(_, label, remarks)| format!("{label} {}", remarks.len())).collect::<Vec<_>>();
    let looked = desk.clone();
    let bar = stack_bar("said", format!("What you said: {}", reading.join(", ")), ["Remark", "Times"], parts.collect())
        .on_select(place, move |index, _, cx| {
            looked.update(cx, |desk, cx| desk.look(cx, |looking| looking.remark = Some(SAID[index].0)));
        });
    let detail = place.map(|place| &groups[place]).map(|(_, label, remarks)| {
        let topics: Vec<_> = remarks
            .iter()
            .take(3)
            .map(|remark| remark["topic"].as_str().filter(|topic| !topic.trim().is_empty()).unwrap_or("No topic noted"))
            .collect();
        let evidence = remarks.first().and_then(|remark| remark["evidence"].as_str()).map(str::trim);
        let source = remarks.iter().filter_map(|remark| lesson_of(remark)).find(|id| is_there(id, desk, cx));
        let open = source.map(|id| {
            let (desk, id) = (desk.clone(), id.to_owned());
            button("source", "Open the latest lesson with it")
                .line()
                .small()
                .after(Glyph::Chevr)
                .on_click(move |_, window, cx| open_lesson(&id, &desk, window, cx))
        });
        let share = percent(remarks.len() as f64 / total as f64);
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.2))
            .p(rem(0.45))
            .framed(cx.colours().line)
            .child(keating_kit::words(format!("{label}: {share} · {}", count(remarks.len(), "remark"))).ui(0.58, cx))
            .children((!topics.is_empty()).then(|| caption(format!("Latest: {}", topics.join(" · ")), cx)))
            .children(evidence.filter(|words| !words.is_empty()).map(|words| caption(format!("“{words}”"), cx)))
            .children(open)
    });
    card.child(bar).children(detail).into_any_element()
}

pub fn timeline(desk: &Entity<Desk>, cx: &App) -> AnyElement {
    let read = desk.read(cx);
    let every = lessons(&read.lessons);
    let card = section("When you studied what", true, cx);
    if every.is_empty() {
        let none = empty("No lesson with a topic yet")
            .sentence("When a lesson has covered a topic, it appears here with its beginning and its end.");
        return card.child(none).into_any_element();
    }
    let is_long = every.len() > FIRST;
    let from = if read.looking.has_whole_timeline { 0 } else { every.len().saturating_sub(FIRST) };
    let lessons = &every[from..];
    let moment = |at: f64| time::exact(at as i64);
    let bands = lessons.iter().map(|lesson| {
        let start = lesson["startedAt"].as_f64().unwrap_or_default();
        let ended = lesson["endedAt"].as_f64().filter(|end| *end >= start);
        let until = ended.map_or_else(|| "no end noted".to_owned(), moment);
        let topics: Vec<_> =
            lesson["topicsCovered"].as_array().into_iter().flatten().filter_map(|topic| topic.as_str()).collect();
        let more = match topics.len() {
            0 | 1 => String::new(),
            more => format!(" and {} more", more - 1),
        };
        Span {
            label: format!("{}{more}", first_topic(lesson).unwrap_or_default()).into(),
            start,
            end: shown_end(lesson, read.now as f64),
            shown: format!("{} to {until}", moment(start)).into(),
        }
    });
    let bands: Vec<_> = bands.collect();
    let day = |at: f64| time::short(at as i64).into();
    let last = bands.iter().map(|band| band.end).fold(f64::NEG_INFINITY, f64::max);
    let ends = [day(bands[0].start), day(last)];
    let ids: Vec<_> = lessons.iter().map(|lesson| lesson["id"].as_str().map(str::to_owned)).collect();
    let can_open = ids.iter().flatten().any(|id| is_there(id, desk, cx));
    let reading = format!("{} from {} to {}", count(bands.len(), "lesson"), ends[0], ends[1]);
    let chart = spans("timeline", reading, ["Topic", "From and to"], bands, ends);
    let chart = if can_open {
        let desk = desk.clone();
        chart.on_select(move |index, window, cx| {
            if let Some(id) = ids.get(index).and_then(Option::as_ref).filter(|id| is_there(id, &desk, cx)) {
                open_lesson(id, &desk, window, cx);
            }
        })
    } else {
        chart
    };
    let whole = read.looking.has_whole_timeline;
    let more = is_long.then(|| {
        let desk = desk.clone();
        let words = if whole { format!("Show the latest {FIRST}") } else { format!("Show all {}", every.len()) };
        button("whole-timeline", words).ghost().small().on_click(move |_, _, cx| {
            desk.update(cx, |desk, cx| desk.look(cx, |looking| looking.has_whole_timeline = !whole));
        })
    });
    card.child(caption("A lesson that nobody ended is drawn no longer than half an hour.", cx))
        .child(chart)
        .children(more.map(|more| div().flex().child(more)))
        .into_any_element()
}
