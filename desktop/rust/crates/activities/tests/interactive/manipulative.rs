//! Things to count with: a number line, ten frames, blocks, fraction bars, rows of objects and a clock.

use std::time::{Duration, Instant};

use gpui::px;
use keating_contracts::{
    activity::{Deed, keep},
    document::manipulative::State,
};
use keating_frame::{ActiveKeating as _, stage::Theatre};
use serde_json::{Value, json};

use crate::Bench;

const POINT: &str = "Your point on the number line";
const SHARE: &str = "Share my answer";

fn model(title: &str, model: Value, prompt: Option<&str>) -> Value {
    let mut node = json!({ "type": "manipulative", "id": "count", "title": title, "model": model });
    if let Some(prompt) = prompt {
        node["prompt"] = json!(prompt);
    }
    json!([node])
}

fn hops() -> Value {
    let line = json!({
        "kind": "number-line", "min": 0, "max": 10, "step": 1,
        "marks": [{ "value": 3, "label": "start" }],
        "jumps": [{ "from": 3, "to": 4 }, { "from": 4, "to": 5 }],
    });
    let mut nodes = model("Start at 3, hop 4", line, Some("Two hops are done. Make two more. Where do you land?"));
    nodes[0]["brief"] = json!("Count each hop **out loud**.");
    nodes
}

fn bars() -> Value {
    let bars = json!({ "kind": "fraction-bars", "bars": [
        { "parts": 2, "shaded": 1, "label": "1/2" },
        { "parts": 4, "shaded": 0, "label": "quarters" },
        { "parts": 8, "shaded": 0, "label": "eighths" },
    ] });
    let prompt = "Shade the quarters and the eighths so each matches one half.";
    model("One half and quarters", bars, Some(prompt))
}

fn apples() -> Value {
    let array = json!({ "kind": "array", "rows": 3, "columns": 4, "symbol": "apple" });
    model("Rows of apples", array, Some("How many apples? Tap each one as you count."))
}

impl Bench {
    #[track_caller]
    fn is_down(&mut self, name: &str) -> bool {
        self.look(name, |toggle| toggle.checked()) == Some(true)
    }

    /// What the learner made, as the tutor has it.
    fn shared(&mut self) -> Vec<State> {
        self.table(|table| {
            let deeds = table.work.receipts().iter().map(|kept| kept.action.deed.clone());
            let states = deeds.map(|deed| match deed {
                Deed::ShareManipulative { state } => state,
                other => panic!("no share: {other:?}"),
            });
            states.collect()
        })
    }
}

#[test]
fn a_point_is_moved_along_a_line() {
    let mut bench = Bench::new(hops(), px(420.0));
    bench.expect("Number line from 0 to 10, counting by 1. Marked 3 (start). A hop from 3 to 4. A hop from 4 to 5.");
    // It begins at the last mark.
    assert_eq!(bench.value(POINT), "3");
    bench.photograph("activities-count-line");
    bench.go_to(POINT);
    for _ in 0..4 {
        bench.press("right");
    }
    assert_eq!(bench.value(POINT), "7");
    bench.pass(Duration::from_secs(1));
    bench.photograph("activities-count-line-moved");
    for (key, value) in [("home", "0"), ("pageup", "5"), ("down", "4"), ("end", "10"), ("up", "10")] {
        bench.press(key);
        assert_eq!(bench.value(POINT), value, "after {key}");
    }

    // The pointer takes it from tick to tick, also past the ends.
    let line = bench.look(POINT, |line| line.bounds());
    let along = |tick: f32| {
        let width = line.size.width - px(38.0);
        gpui::point(line.left() + px(19.0) + width * (tick / 10.0), line.bottom() - px(30.0))
    };
    bench.press_at(along(6.3));
    assert_eq!(bench.value(POINT), "6");
    bench.hold(along(6.0), along(2.6));
    assert_eq!(bench.value(POINT), "3");
    bench.hold_on(along(12.0));
    assert_eq!(bench.value(POINT), "10");
    bench.hold_on(along(8.1));
    bench.let_go(along(8.1));
    bench.point_at(along(1.0));
    assert_eq!(bench.value(POINT), "8");

    bench.click(SHARE);
    bench.expect("Sent. Your tutor will look at it.");
    assert_eq!(bench.shared(), [State::NumberLine { value: 8.0 }]);
    assert_eq!(bench.table(|table| table.said.clone()), ["Put the point at 8 on the number line."]);
}

#[test]
fn a_long_line_keeps_its_words_apart() {
    let line = json!({
        "kind": "number-line", "min": 0, "max": 100, "step": 5,
        "marks": [
            { "value": 40, "label": "a dog year" },
            { "value": 45, "label": "a cat year" },
            { "value": 50, "label": "half of a century" },
            { "value": 100, "label": "one whole century" },
        ],
        "jumps": [
            { "from": 0, "to": 30, "label": "+30" },
            { "from": 30, "to": 40, "label": "+10" },
            { "from": 40, "to": 45, "label": "+5" },
        ],
    });
    let mut bench = Bench::new(model("How long is a century?", line, None), px(300.0));
    assert!(!bench.has(POINT), "a picture has nothing to move");
    bench.photograph("activities-count-line-long");
    bench.resize(400.0, 300.0);
    bench.photograph("activities-count-line-narrow");
}

#[test]
fn spaces_are_filled_with_the_pointer_or_the_keyboard() {
    let frame = json!({ "kind": "ten-frame", "frames": 1, "filled": 7 });
    let prompt = "How many more make ten? Fill them in.";
    let mut bench = Bench::new(model("Make ten", frame, Some(prompt)), px(380.0));
    bench.expect("Ten frame: 7 of 10 filled");
    assert_eq!(bench.look("Start ten frame again", |button| button.disabled()), Some(true));
    bench.click("Space 8");
    bench.expect("Ten frame: 8 of 10 filled");
    assert!(bench.is_down("Space 8, filled"));
    bench.click("Space 1, filled");
    assert!(!bench.is_down("Space 1"));

    // All spaces are one stop. The arrow keys go from one to the next, also up and down.
    bench.go_to("Space 1");
    for (key, name) in [("down", "Space 6, filled"), ("right", "Space 7, filled"), ("up", "Space 2, filled")] {
        bench.press(key);
        assert_eq!(bench.look(name, |space| space.focused()), Some(true), "after {key}");
    }
    for key in ["down", "right", "right", "enter"] {
        bench.press(key);
    }
    assert!(bench.is_down("Space 9, filled"));
    bench.photograph("activities-count-frame");
    bench.press("space");
    assert!(!bench.is_down("Space 9"));
    bench.press("tab");
    assert_eq!(bench.look(SHARE, |button| button.focused()), Some(true), "the frame is a single stop");

    bench.click("Start ten frame again");
    bench.expect("Ten frame: 7 of 10 filled");
    bench.expect("7 of 10");
}

#[test]
fn blocks_make_a_number() {
    let blocks = json!({ "kind": "place-value", "value": 318 });
    let prompt = "Build 342 with hundreds, tens and ones.";
    let mut bench = Bench::new(model("Build 342", blocks, Some(prompt)), px(420.0));
    bench.expect("Hundreds: 3");
    bench.expect("Your number 318");
    for _ in 0..3 {
        bench.click("Add a ten");
    }
    for _ in 0..6 {
        bench.click("Take away a one");
    }
    bench.expect("Tens: 4");
    bench.expect("Ones: 2");
    bench.expect("Your number 342");
    bench.photograph("activities-count-blocks");
    for _ in 0..2 {
        bench.click("Take away a one");
    }
    assert_eq!(bench.look("Take away a one", |button| button.disabled()), Some(true));
    // More than nine of a kind are allowed, up to a point.
    for _ in 0..15 {
        bench.click("Add a ten");
    }
    assert_eq!(bench.look("Add a ten", |button| button.disabled()), Some(true));
    for _ in 0..12 {
        bench.click("Add a one");
    }
    bench.expect("Your number 502");
    bench.resize(400.0, 520.0);
    bench.photograph("activities-count-blocks-narrow");
}

#[test]
fn parts_of_bars_are_shaded() {
    let mut bench = Bench::new(bars(), px(420.0));
    bench.expect("1/2: 1 of 2 parts shaded");
    bench.click("quarters, part 1 of 4");
    bench.click("quarters, part 2 of 4");
    bench.expect("quarters: 2 of 4 parts shaded");
    bench.go_to("eighths, part 1 of 8");
    for key in ["enter", "right", "enter", "right", "enter", "end", "enter"] {
        bench.press(key);
    }
    bench.expect("eighths: 4 of 8 parts shaded");
    bench.photograph("activities-count-bars");
    bench.press("shift-tab");
    assert_eq!(bench.look("quarters, part 1 of 4", |part| part.focused()), Some(true), "each bar is a stop");
    bench.photograph("activities-count-bars-shaded");

    bench.click(SHARE);
    let said = "Shaded 1/2: 1/2, quarters: 2/4, eighths: 4/8.";
    assert_eq!(bench.table(|table| table.said.clone()), [said]);
}

#[test]
fn objects_are_counted_one_after_the_other() {
    let mut bench = Bench::new(apples(), px(420.0));
    bench.expect("3 rows of 4 apples");
    for name in ["Row 1, apple 1", "Row 1, apple 2", "Row 2, apple 1"] {
        bench.click(name);
    }
    assert!(bench.is_down("Row 2, apple 1, counted as 3"));
    bench.expect("Counted 3");
    bench.photograph("activities-count-apples");
    // Whoever takes one away moves up those that came later.
    bench.click("Row 1, apple 1, counted as 1");
    bench.expect("Row 2, apple 1, counted as 2");
    bench.press("down");
    bench.press("down");
    bench.press("enter");
    bench.expect("Row 3, apple 1, counted as 3");
    bench.click(SHARE);
    assert_eq!(bench.shared(), [State::Array { marked: vec![1, 4, 8] }]);
}

#[test]
fn a_clock_is_set() {
    let clock = json!({ "kind": "clock", "hour": 3, "minute": 0 });
    let prompt = "Set the clock to half past three.";
    let mut bench = Bench::new(model("Half past three", clock, Some(prompt)), px(420.0));
    bench.expect("Your clock shows 3:00");
    bench.photograph("activities-count-clock");
    for _ in 0..6 {
        bench.click("Five minutes forward");
    }
    bench.expect("Your clock shows 3:30");
    bench.pass(Duration::from_secs(1));
    bench.photograph("activities-count-clock-set");
    for _ in 0..4 {
        bench.click("Hour back");
    }
    bench.expect("Your clock shows 11:30");
    for _ in 0..7 {
        bench.click("Five minutes back");
    }
    bench.expect("Your clock shows 10:55");
    bench.click(SHARE);
    assert_eq!(bench.shared(), [State::Clock { hour: 10, minute: 55 }]);
}

#[test]
fn a_picture_has_nothing_to_press() {
    let pictures = [
        (
            "frames",
            "Thirteen",
            json!({ "kind": "ten-frame", "frames": 2, "filled": 13 }),
            "Two ten frames: 13 of 20 filled",
        ),
        ("number", "What number is this?", json!({ "kind": "place-value", "value": 256 }), "Number 256"),
        ("dots", "Four rows of six", json!({ "kind": "array", "rows": 4, "columns": 6 }), "4 rows of 6 dots"),
        ("fish", "One row", json!({ "kind": "array", "rows": 1, "columns": 12, "symbol": "fish" }), "1 row of 12 fish"),
        ("time", "Tea time", json!({ "kind": "clock", "hour": 4, "minute": 45 }), "A clock showing 4:45"),
    ];
    for (picture, title, given, name) in pictures {
        let mut bench = Bench::new(model(title, given, None), px(330.0));
        bench.expect(name);
        assert!(!bench.has(SHARE), "nothing to share of {picture}");
        let before = bench.theatre.studio.names(&bench.stage);
        for key in ["tab", "enter", "space", "right"] {
            bench.press(key);
        }
        assert_eq!(bench.theatre.studio.names(&bench.stage), before);
        bench.photograph(&format!("activities-count-{picture}"));
    }
}

#[test]
fn an_answer_that_was_refused_can_be_sent_again() {
    let mut bench = Bench::new(apples(), px(420.0));
    bench.expect("Sends your answer to your tutor.");
    bench.click("Row 1, apple 1");
    bench.table(|table| table.is_full = true);
    bench.click(SHARE);
    bench.expect("Not sent yet. Your work is kept here; try again.");
    bench.click(SHARE);
    bench.expect("Sent. Your tutor will look at it.");
    assert_eq!(bench.look("Shared", |button| button.disabled()), Some(true));
    bench.click("Row 1, apple 2");
    bench.expect("Changed since you last shared.");
    // The tutor has this one already.
    bench.click("Row 1, apple 2, counted as 2");
    bench.expect("Your tutor has this answer.");
}

#[test]
fn work_is_there_again_on_another_day() {
    let mut bench = Bench::new(apples(), px(420.0));
    bench.click("Row 3, apple 4");
    // The learner leaves at once.
    let kept = kept(&mut bench.leave()).expect("the count is kept");
    let again = |theatre: &mut Theatre| {
        let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
        let keeping = store.activities().set(&keep::manipulative_key("tides", "count"), &kept);
        theatre.runtime.block_on(keeping).expect("it is kept");
    };
    let mut bench = Bench::after(again, apples(), px(420.0));
    bench.until("Row 3, apple 4, counted as 1");
    bench.click("Start counting array again");
    let start = Instant::now();
    while self::kept(&mut bench.theatre).is_none_or(|kept| kept.contains("11")) {
        assert!(start.elapsed().as_secs() < 10, "the change is kept as well");
        bench.pass(Duration::from_millis(20));
    }
}

/// The learner's work as the store has it.
fn kept(theatre: &mut Theatre) -> Option<String> {
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let key = keep::manipulative_key("tides", "count");
    theatre.runtime.block_on(store.activities().texts([key])).expect("the store answers").into_values().next()
}
