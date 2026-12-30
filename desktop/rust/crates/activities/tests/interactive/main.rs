//! Activities that a learner takes in hand, with the web app's own examples. All of them share one program, because
//! each program of tests brings the whole toolkit along.

#[path = "../bench/mod.rs"]
mod bench;
mod manipulative;
mod simulation;
mod sort_board;
mod state_machine;

use std::time::Duration;

use bench::Bench;
use gpui::{
    MouseButton, Pixels, Point, point, px, size,
    test::{ElementSnapshot, TestEventExt as _, TestQueryExt as _, TestWindowExt as _},
};
use serde_json::{Value, json};

/// The web app's activity with this title, as its rules were recorded.
fn example(kind: &str, title: &str) -> Value {
    let path = format!("{}/../../../contract/rules/{kind}.json", env!("CARGO_MANIFEST_DIR"));
    let rules = std::fs::read_to_string(path).expect("the rules are recorded");
    let rules: Value = serde_json::from_str(&rules).expect("the rules can be read");
    let mut settings = rules["cases"].as_array().unwrap().iter().map(|case| &case["args"][0]);
    let config = settings.find(|config| config["title"] == title).expect("there is an example with this title");
    json!([{ "type": "interactive", "id": "hands-on", "title": title, "kind": kind, "config": config }])
}

impl Bench {
    /// What can be known of the thing with this name.
    #[track_caller]
    fn look<R>(&mut self, name: &str, read: impl FnOnce(&ElementSnapshot) -> R) -> R {
        self.expect(name);
        // A name can stand on the page once more, in an explanation. The thing itself comes first.
        self.theatre.studio.act(&self.stage, |window, _| read(&window.find_all_by_label(name)[0]))
    }

    #[track_caller]
    fn middle(&mut self, name: &str) -> Point<Pixels> {
        self.look(name, |thing| thing.bounds().center())
    }

    /// What a screen reader says after the name.
    #[track_caller]
    fn standing(&mut self, name: &str) -> String {
        self.look(name, |thing| thing.description().unwrap_or_default().to_owned())
    }

    /// Where a slider stands.
    #[track_caller]
    fn value(&mut self, name: &str) -> String {
        self.look(name, |slider| slider.value().unwrap_or_default().to_owned())
    }

    #[track_caller]
    fn drag(&mut self, name: &str, to: Point<Pixels>) {
        let from = self.middle(name);
        self.theatre.studio.act(&self.stage, |window, cx| window.drag(from, to, cx));
    }

    /// Takes what is at a spot and brings it to another one, without letting go of it.
    fn hold(&mut self, from: Point<Pixels>, to: Point<Pixels>) {
        self.theatre.studio.act(&self.stage, |window, cx| {
            window.pointer_move(from, None, cx);
            window.pointer_down(from, MouseButton::Left, cx);
            window.pointer_move(to, Some(MouseButton::Left), cx);
        });
    }

    /// Goes on with what is held.
    fn hold_on(&mut self, to: Point<Pixels>) {
        self.theatre.studio.act(&self.stage, |window, cx| window.pointer_move(to, Some(MouseButton::Left), cx));
    }

    fn let_go(&mut self, at: Point<Pixels>) {
        self.theatre.studio.act(&self.stage, |window, cx| window.pointer_up(at, MouseButton::Left, cx));
    }

    /// Moves the pointer without a button.
    fn point_at(&mut self, spot: Point<Pixels>) {
        self.theatre.studio.act(&self.stage, |window, cx| window.pointer_move(spot, None, cx));
    }

    fn press_at(&mut self, spot: Point<Pixels>) {
        self.theatre.studio.act(&self.stage, |window, cx| {
            window.pointer_down(spot, MouseButton::Left, cx);
            window.pointer_up(spot, MouseButton::Left, cx);
        });
    }

    fn pass(&mut self, time: Duration) {
        self.theatre.studio.wait(&self.stage, time);
    }

    /// Brings the window to the front. Only then it hears that the keyboard goes from one control to another.
    fn wake(&mut self) {
        self.theatre.studio.act(&self.stage, |window, _| window.activate_window());
    }

    /// Goes from one control to the next until this one has the keyboard.
    #[track_caller]
    fn go_to(&mut self, name: &str) {
        for _ in 0..80 {
            if self.look(name, |thing| thing.focused()) == Some(true) {
                return;
            }
            self.press("tab");
        }
        panic!("the keyboard does not reach “{name}”");
    }

    /// Takes a thing with the keyboard and puts it down after these keys.
    #[track_caller]
    fn carry(&mut self, name: &str, keys: &[&str]) {
        self.go_to(name);
        for key in ["enter"].iter().chain(keys).chain(&["enter"]) {
            self.press(key);
        }
    }

    fn resize(&mut self, width: f32, height: f32) {
        self.theatre.studio.act(&self.stage, |window, cx| {
            window.resize(size(px(width), px(height)));
            window.bounds_changed(cx);
        });
    }
}

fn beside(spot: Point<Pixels>, right: f32, down: f32) -> Point<Pixels> {
    point(spot.x + px(right), spot.y + px(down))
}
