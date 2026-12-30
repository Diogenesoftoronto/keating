//! A simulation: settings to change, a plot that answers, and settings that are there again on another day.

use gpui::{Pixels, Point, point, px};
use keating_contracts::activity::{Deed, simulation};
use keating_frame::{ActiveKeating as _, stage::Theatre};
use serde_json::{Value, json};

use crate::{Bench, beside};

const SPEED: &str = "Speed (km/h)";

/// How far a car goes until it stands. Without any grip it never does.
fn braking() -> Value {
    json!([{
        "type": "simulation", "id": "brakes", "title": "How long a car takes to stop",
        "brief": "Double the **speed** and watch the stopping distance. Does it double as well?",
        "parameters": [
            { "id": "speed", "label": "Speed", "unit": "km/h", "min": 10, "max": 130, "step": 5, "value": 50 },
            { "id": "reaction", "label": "Reaction time", "unit": "s", "min": 0.5, "max": 3, "step": 0.1, "value": 1 },
            { "id": "grip", "label": "Grip of the road", "min": 0, "max": 1, "value": 0.7 },
        ],
        "readouts": [
            { "id": "thinking", "label": "Thinking distance", "unit": "m", "expr": "speed / 3.6 * reaction",
              "precision": 1 },
            { "id": "braking", "label": "Braking distance", "unit": "m",
              "expr": "(speed / 3.6) ^ 2 / (2 * grip * 9.81)", "precision": 1 },
            { "id": "stopping", "label": "Stopping distance", "unit": "m",
              "expr": "speed / 3.6 * reaction + (speed / 3.6) ^ 2 / (2 * grip * 9.81)", "precision": 1,
              "emphasis": true },
        ],
    }])
}

fn brakes() -> Bench {
    Bench::new(braking(), px(660.0))
}

impl Bench {
    #[track_caller]
    fn value(&mut self, name: &str) -> String {
        self.look(name, |slider| slider.value().unwrap_or_default().to_owned())
    }

    /// A place on the rail of a slider, from 0 to 1.
    #[track_caller]
    fn rail(&mut self, name: &str, share: f32) -> Point<Pixels> {
        let track = self.look(name, |slider| slider.bounds());
        // The rail ends half a thumb before the sides.
        let half = px(6.0);
        let width = track.size.width - half * 2.0;
        point(track.left() + half + width * share, track.top() + px(10.0))
    }

    /// The settings as they are kept.
    fn settings(theatre: &mut Theatre) -> Option<String> {
        let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
        let key = simulation::key("tides", "brakes");
        theatre.runtime.block_on(store.activities().texts([key])).expect("the store answers").into_values().next()
    }
}

#[test]
fn a_model_answers_while_the_learner_drags() {
    let mut bench = brakes();
    bench.expect("Stopping distance 27.9 m");
    bench.expect("Sends your settings and readouts to your tutor.");
    assert_eq!(bench.value(SPEED), "50 km/h");
    assert_eq!(bench.look("Reset simulation", |button| button.disabled()), Some(true));
    bench.photograph("activities-simulation");

    // A press on the thumb changes nothing, wherever on it.
    let thumb = beside(bench.rail(SPEED, 1.0 / 3.0), 4.0, 0.0);
    bench.press_at(thumb);
    assert_eq!(bench.value(SPEED), "50 km/h");
    // It keeps its distance to the pointer, and the pointer may leave the rail.
    let there = beside(bench.rail(SPEED, 0.75), 4.0, 60.0);
    bench.hold(thumb, there);
    assert_eq!(bench.value(SPEED), "100 km/h");
    bench.expect("Stopping distance 84.0 m");
    bench.photograph("activities-simulation-dragged");
    let far = beside(there, 500.0, 0.0);
    bench.hold_on(far);
    assert_eq!(bench.value(SPEED), "130 km/h");
    bench.let_go(far);
    bench.point_at(there);
    assert_eq!(bench.value(SPEED), "130 km/h", "nobody holds it any more");

    // A press beside the thumb brings it there.
    let least = bench.rail(SPEED, 0.0);
    bench.press_at(least);
    assert_eq!(bench.value(SPEED), "10 km/h");
    assert_eq!(bench.standing(SPEED), "It started at 50 km/h.");
    // Without steps, a slider takes round numbers.
    let half = beside(bench.rail("Grip of the road", 0.5), 0.6, 0.0);
    bench.press_at(half);
    assert_eq!(bench.value("Grip of the road"), "0.5");

    bench.click("Reset simulation");
    assert_eq!((bench.value(SPEED), bench.value("Grip of the road")), ("50 km/h".to_owned(), "0.7".to_owned()));
}

#[test]
fn sliders_listen_to_the_keyboard() {
    let mut bench = brakes();
    bench.go_to(SPEED);
    for (key, value) in [
        ("right", "55 km/h"),
        ("up", "60 km/h"),
        ("left", "55 km/h"),
        ("pageup", "65 km/h"),
        ("pagedown", "55 km/h"),
        ("end", "130 km/h"),
        ("right", "130 km/h"),
        ("home", "10 km/h"),
    ] {
        bench.press(key);
        assert_eq!(bench.value(SPEED), value, "after {key}");
    }
    bench.photograph("activities-simulation-keys");
}

#[test]
fn a_number_can_be_typed() {
    let mut bench = brakes();
    bench.click("50 km/h. Type an exact Speed (km/h)");
    bench.expect("Speed (km/h) numeric value");
    bench.write("72");
    bench.photograph("activities-simulation-typed");
    bench.press("enter");
    // The nearest step.
    let speed = "70 km/h. Type an exact Speed (km/h)";
    assert_eq!(bench.look(speed, |button| button.focused()), Some(true), "the keyboard stays there");

    // Escape leaves it as it was, and so does something that is no number.
    for (typed, key) in [("90", "escape"), ("fast", "enter")] {
        bench.press("enter");
        bench.write(typed);
        bench.press(key);
        assert_eq!(bench.look(speed, |button| button.focused()), Some(true), "after {typed}");
    }
    // Going on counts as well, and a comma is a point.
    bench.wake();
    bench.click("1 s. Type an exact Reaction time (s)");
    bench.write("2,5");
    bench.press("tab");
    assert_eq!(bench.value("Reaction time (s)"), "2.5 s");
}

#[test]
fn the_plot_shows_what_the_learner_wants_to_see() {
    let mut bench = brakes();
    let name = "Stopping distance (m) against Speed (km/h)";
    bench.go_to(name);
    bench.press("right");
    bench.expect("Stopping distance, 50 km/h, 27.9 m");
    bench.press("right");
    bench.expect("Stopping distance, 55 km/h, 32.3 m");
    bench.press("end");
    bench.expect("Stopping distance, 130 km/h, 131 m");
    bench.press("home");
    bench.expect("Stopping distance, 10 km/h, 3.3 m");
    bench.photograph("activities-simulation-plot");
    bench.press("escape");
    assert!(!bench.has("Stopping distance, 10 km/h, 3.3 m"));

    // The pointer shows the closest dot as well.
    let dots = bench.look(name, |plot| plot.bounds());
    bench.point_at(point(dots.left() + dots.size.width * 0.75, dots.top() + px(20.0)));
    bench.photograph("activities-simulation-pointed");

    bench.click("Graph horizontal axis: Speed (km/h)");
    // The slider has the same name.
    let choice = bench.middle("Grip of the road");
    bench.press_at(choice);
    bench.click("Graph output: Stopping distance (m)");
    bench.click("Braking distance (m)");
    bench.expect("Braking distance (m) against Grip of the road");
    // Without grip there is no such distance.
    bench.expect("Undefined values are omitted.");

    bench.click("View as table");
    bench.expect("Braking distance (m) as Grip of the road changes. Other controls stay at their current settings.");
    bench.expect("0.70 (now)");
    bench.expect("No value");
    bench.resize(760.0, 1000.0);
    bench.photograph("activities-simulation-table");
    bench.click("View as table");
    assert!(!bench.has("No value"));

    bench.click("Reset simulation");
    bench.expect(name);
}

#[test]
fn a_model_without_a_value_says_so() {
    let mut bench = brakes();
    let least = bench.rail("Grip of the road", 0.0);
    bench.press_at(least);
    bench.expect("Stopping distance —");
    bench.expect("Thinking distance 13.9 m");
    bench.expect("No finite values at these settings. Try another output or adjust a control.");
    bench.resize(420.0, 760.0);
    bench.photograph("activities-simulation-empty");
}

#[test]
fn what_the_learner_found_reaches_the_tutor_once() {
    let mut bench = brakes();
    bench.go_to(SPEED);
    bench.press("right");
    bench.table(|table| table.is_full = true);
    bench.click("Share what I found");
    bench.expect("Not shared yet. Your settings are kept here; try again.");
    bench.click("Share what I found");
    bench.expect("Sent. Your tutor will respond to these settings.");
    assert_eq!(bench.look("Shared with your tutor", |button| button.disabled()), Some(true));
    let deeds = bench.table(|table| table.work.receipts().iter().map(|kept| kept.action.deed.clone()).collect());
    let deeds: Vec<Deed> = deeds;
    let [Deed::ShareSimulation(share)] = &deeds[..] else { panic!("one share, not {deeds:?}") };
    assert_eq!(share.changed_parameter_ids, ["speed"]);
    assert_eq!(share.parameters[0].value, 55.0);

    // Another view of the same settings is nothing new.
    bench.press("shift-tab");
    bench.click("Graph output: Stopping distance (m)");
    bench.click("Braking distance (m)");
    bench.expect("These settings are with your tutor.");
    bench.go_to(SPEED);
    bench.press("right");
    bench.expect("Changed since you last shared.");
    bench.expect("Share what I found");
}

#[test]
fn settings_are_there_again_on_another_day() {
    let mut bench = brakes();
    bench.go_to(SPEED);
    bench.press("end");
    // The learner leaves at once.
    let kept = Bench::settings(&mut bench.leave()).expect("the settings are kept");
    let again = |theatre: &mut Theatre| {
        let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
        let keeping = store.activities().set(&simulation::key("tides", "brakes"), &kept);
        theatre.runtime.block_on(keeping).expect("they are kept");
    };
    let mut bench = Bench::after(again, braking(), px(660.0));
    bench.until("Stopping distance 131.1 m");
    assert_eq!(bench.value(SPEED), "130 km/h");
    bench.click("Reset simulation");
    bench.pass(std::time::Duration::from_secs(1));
    let start = std::time::Instant::now();
    while Bench::settings(&mut bench.theatre).is_none_or(|kept| !kept.contains(r#""speed":50"#)) {
        assert!(start.elapsed().as_secs() < 10, "the change is kept as well");
        bench.pass(std::time::Duration::from_millis(20));
    }
}
