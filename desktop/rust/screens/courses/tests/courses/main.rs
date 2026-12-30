//! The screen as a learner uses it, with a store in memory and without a window.

mod list;
mod workspace;

use gpui::{InputEvent as _, ScrollDelta, ScrollEvent, Window, point, px, size, test::TestQueryExt as _};
use keating_contracts::course::{View, assemble::New};
use keating_frame::{
    Place, Screen, Shell,
    stage::{Play, Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_store::Store;
use serde_json::{Value, json};

static SCREENS: [Screen; 2] = [keating_screen_courses::SCREEN, keating_screen_review::SCREEN];
const DAY: i64 = 86_400_000;
/// 24 August 2026 at noon.
const NOW: i64 = 1_787_572_800_000;

fn theatre() -> Theatre {
    let theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    theatre.memory.set_time(NOW);
    theatre
}

fn wide() -> gpui::Size<gpui::Pixels> {
    size(px(1280.0), px(860.0))
}

fn narrow() -> gpui::Size<gpui::Pixels> {
    size(px(760.0), px(860.0))
}

fn store(theatre: &mut Theatre) -> Store {
    theatre.studio.cx.update(|cx| keating_frame::ActiveKeating::keating(cx).store.clone())
}

/// A course about tides, written as the web app's own records are.
fn tides() -> New {
    let lesson = |id: &str, title: &str, minutes: u32, reading: &str| {
        json!({
            "id": id, "title": title, "summary": "What the water does, and why.", "estimatedMinutes": minutes,
            "objectives": ["Predict the next high water"], "reading": reading, "materialIds": [], "cardIds": [],
            "exercise": { "id": format!("{id}_question"), "prompt": "Why are there two high waters a day?",
                "rubric": ["Names the far side of the Earth"] },
        })
    };
    let new = json!({
        "title": "How tides work",
        "description": "For somebody who sails a little: from the pull of the Moon to a tide table.",
        "outcomes": ["Read a tide table", "Explain spring and neap tides"],
        "modules": [
            { "id": "module_pull", "title": "The pull of the Moon", "description": "", "lessons": [
                lesson("lesson_two", "Two high waters a day", 20,
                    "The Moon pulls the near side of the Earth **more** than its middle, and the middle more than the \
                     far side.\n\nSo the water rises on both sides:\n\n\\[ a \\approx \\frac{2 G M r}{d^3} \\]\n\n- \
                     one bulge faces the Moon\n- the other faces away"),
                lesson("lesson_day", "Why the day is late", 15, "High water comes 50 minutes later each day."),
            ] },
            { "id": "module_table", "title": "On the coast", "description": "", "lessons": [
                lesson("lesson_spring", "Springs and neaps", 25, "When Sun and Moon pull along one line, the range grows."),
            ] },
        ],
        "cards": [
            { "id": "card_slack", "front": "What is slack water?", "back": "The moment when the water stands still.",
                "tags": ["words"], "lessonId": "lesson_day" },
        ],
        "artifacts": [],
        "assignments": [
            { "id": "assignment_log", "title": "A week of tides", "brief": "Write down the high waters of one week.",
                "deliverables": ["A table with 14 rows"], "rubric": ["Times and heights"], "dueAt": "2026-08-30T12:00:00.000Z",
                "estimatedHours": 2.0 },
        ],
    });
    serde_json::from_value(new).expect("it is a course")
}

fn make(theatre: &mut Theatre, new: New) -> View {
    let store = store(theatre);
    theatre.run(store.courses().create(new, "Ada")).expect("the course is saved")
}

/// The course as it lies on the disk.
fn saved(theatre: &Theatre, id: &str) -> Value {
    let file = theatre.folder().join("nitro/courses/course").join(id);
    serde_json::from_slice::<Value>(&std::fs::read(file).unwrap()).unwrap()["course"].take()
}

fn starts(window: &Window, words: &str) -> bool {
    window.elements().iter().filter_map(|element| element.label()).any(|label| label.starts_with(words))
}

#[track_caller]
fn sees(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    theatre.until(stage, words, |window, _| starts(window, words));
}

fn starts_on(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| starts(window, words))
}

/// The whole name of what begins with these words.
#[track_caller]
fn label_on(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> String {
    let label = theatre.studio.act(stage, |window, _| {
        let elements = window.elements();
        elements.iter().filter_map(|element| element.label()).find(|label| label.starts_with(words)).map(str::to_owned)
    });
    label.expect("something on the page begins with these words")
}

fn has_keyboard(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| {
        let elements = window.elements();
        let is_it = |label: &str| label.starts_with(words);
        elements.iter().any(|element| element.focused() == Some(true) && element.label().is_some_and(is_it))
    })
}

/// Presses the tab key until the keyboard is at what begins with these words.
#[track_caller]
fn tab_to(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    for _ in 0..60 {
        if has_keyboard(theatre, stage, words) {
            return;
        }
        theatre.studio.press(stage, "tab");
    }
    panic!("the keyboard does not reach {words}");
}

/// Whether a field on the page holds these words.
fn has_value(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| {
        window.elements().iter().any(|element| element.value().is_some_and(|value| value.contains(words)))
    })
}

/// Turns the wheel until something is in the middle of the page, and clicks it.
#[track_caller]
fn click(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    for _ in 0..3 {
        theatre.studio.act(stage, |window, cx| {
            let (at, all) = (window.find_by_label(name).bounds().center(), window.viewport_size());
            if at.y > px(120.0) && at.y < all.height - px(40.0) {
                return;
            }
            let (position, down) = (point(at.x, all.height / 2.0), at.y - all.height / 2.0);
            let delta = ScrollDelta::Pixels(point(px(0.0), -down));
            window.dispatch_event(ScrollEvent { position, delta, ..Default::default() }.to_platform_input(), cx);
        });
    }
    theatre.studio.click(stage, name);
}
