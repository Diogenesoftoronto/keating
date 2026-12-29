//! Number lines, ten frames and the other things to count with, as a tutor
//! writes them. What is a little off is put right instead of refused. The Rust
//! version of `manipulativeModelFromProps` in
//! `packages/learner-contracts/src/manipulatives.ts`.

use serde_json::{Value, json};

use super::{
    compile::{given, with},
    language::{Given, Props},
};
use crate::{
    document::manipulative::{MAX_BARS, NumberLine, Symbol, tidy},
    json::number,
    number::round,
    text,
};

pub(super) fn fields(component: &str) -> Option<&'static [&'static str]> {
    Some(match component {
        "NumberLine" => {
            &["id", "title", "min", "max", "step", "marks", "jumps", "prompt", "lifecycle", "brief", "labelEvery"]
        }
        "TenFrame" => &["id", "title", "filled", "frames", "prompt", "lifecycle", "brief"],
        "PlaceValue" => &["id", "title", "value", "prompt", "lifecycle", "brief"],
        "FractionBars" => &["id", "title", "bars", "prompt", "lifecycle", "brief"],
        "CountingArray" => &["id", "title", "rows", "columns", "symbol", "prompt", "lifecycle", "brief"],
        "Clock" => &["id", "title", "hour", "minute", "prompt", "lifecycle", "brief"],
        _ => return None,
    })
}

/// The usual title of such a model, and the model itself. The order of its
/// fields matters: saved work names the model by its text.
pub(super) fn model(component: &str, props: &Props) -> Option<(&'static str, Value)> {
    Some(match component {
        "NumberLine" => ("Number line", number_line(props)),
        "TenFrame" => {
            let frames = if props.number("frames") == Some(2.0) { 2.0 } else { 1.0 };
            let filled = whole(props, "filled", 0.0, 0.0, frames * 10.0);
            ("Ten frame", json!({"kind": "ten-frame", "frames": number(frames), "filled": number(filled)}))
        }
        "PlaceValue" => {
            let value = whole(props, "value", 0.0, 0.0, 999.0);
            ("Place value", json!({"kind": "place-value", "value": number(value)}))
        }
        "FractionBars" => {
            let bar = |item: &Given| {
                let Given::Record(bar) = item else { return None };
                let parts = whole(bar, "parts", 2.0, 1.0, 12.0);
                let shaded = whole(bar, "shaded", 0.0, 0.0, parts);
                Some(with(json!({"parts": number(parts), "shaded": number(shaded)}), [label(bar)]))
            };
            let bars: Vec<_> = props.list("bars").unwrap_or_default().iter().filter_map(bar).take(MAX_BARS).collect();
            if bars.is_empty() {
                return None;
            }
            ("Fraction bars", json!({"kind": "fraction-bars", "bars": bars}))
        }
        "CountingArray" => {
            let (rows, columns) = (whole(props, "rows", 2.0, 1.0, 10.0), whole(props, "columns", 5.0, 1.0, 12.0));
            let symbol = props.text("symbol").map(|symbol| text::trim(symbol).to_lowercase()).and_then(|symbol| {
                serde_json::from_value::<Symbol>(symbol.strip_suffix('s').unwrap_or(&symbol).into()).ok()
            });
            let array = json!({"kind": "array", "rows": number(rows), "columns": number(columns)});
            ("Counting array", with(array, [("symbol", symbol.map(|symbol| json!(symbol)))]))
        }
        "Clock" => {
            let hour = whole(props, "hour", 12.0, 0.0, 24.0) % 12.0;
            let hour = if hour == 0.0 { 12.0 } else { hour };
            let minute = whole(props, "minute", 0.0, 0.0, 59.0);
            ("Clock", json!({"kind": "clock", "hour": number(hour), "minute": number(minute)}))
        }
        _ => return None,
    })
}

fn whole(props: &Props, name: &str, usual: f64, min: f64, max: f64) -> f64 {
    round(props.number(name).unwrap_or(usual)).max(min).min(max)
}

fn label(props: &Props) -> (&'static str, Option<Value>) {
    let label = props.text("label").map(text::trim).filter(|label| !label.is_empty());
    ("label", given(label.map(|label| text::cut(label, 64))))
}

fn number_line(props: &Props) -> Value {
    let given = |name: &str, usual: f64| props.number(name).unwrap_or(usual);
    let line = fitting(given("min", 0.0), given("max", 10.0), given("step", 1.0));
    let mark = |item: &Given| {
        let nothing = Props::default();
        let (value, mark) = match item {
            Given::Number(value) => (*value, &nothing),
            Given::Record(mark) => (mark.number("value")?, mark),
            _ => return None,
        };
        line.has_tick(value).then(|| with(json!({"value": number(tidy(value))}), [label(mark)]))
    };
    let jump = |item: &Given| {
        let Given::Record(jump) = item else { return None };
        let (from, to) = (jump.number("from")?, jump.number("to")?);
        let is_on_line = from != to && line.has_tick(from) && line.has_tick(to);
        is_on_line.then(|| with(json!({"from": number(tidy(from)), "to": number(tidy(to))}), [label(jump)]))
    };
    let some = |name: &str, read: &dyn Fn(&Given) -> Option<Value>| {
        let items: Vec<_> = props.list(name).unwrap_or_default().iter().filter_map(read).take(12).collect();
        (!items.is_empty()).then(|| items.into())
    };
    let label_every = props.number("labelEvery").map(|_| number(whole(props, "labelEvery", 1.0, 1.0, 40.0)));
    with(
        json!({"kind": "number-line", "min": number(line.min), "max": number(line.max), "step": number(line.step)}),
        [("labelEvery", label_every), ("marks", some("marks", &mark)), ("jumps", some("jumps", &jump))],
    )
}

/// A line with room for its ticks: wider steps between the same ends, or else a last tick on the grid.
fn fitting(min: f64, max: f64, step: f64) -> NumberLine {
    let line = |max: f64, step: f64| NumberLine { min, max, step, label_every: None, marks: vec![], jumps: vec![] };
    let max = if max > min { max } else { min + 10.0 };
    let step = if step > 0.0 { step } else { 1.0 };
    let fits = |step: &f64| NumberLine::count(min, max, *step).is_some_and(|ticks| (2..=40).contains(&ticks));
    if let Some(step) =
        [1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 1000.0].map(|factor| step * factor).into_iter().find(fits)
    {
        return line(max, step);
    }
    let step = step.max((max - min) / 39.0);
    line(tidy(min + ((max - min) / step).ceil() * step), step)
}
