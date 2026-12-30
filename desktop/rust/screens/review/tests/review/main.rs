//! The screen as a learner uses it, with a store in memory and without a window.

mod decks;
mod goals;
mod homework;
mod round;

use gpui::{Window, test::TestQueryExt as _};
use keating_frame::{
    Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_review::SCREEN;
use serde_json::{Value, json};

static SCREENS: [Screen; 1] = [SCREEN];
const DAY: i64 = 86_400_000;
/// 24 August 2026 at noon.
const NOW: i64 = 1_787_572_800_000;

/// A square of 48 pixels with a wave in it.
const PICTURE: &str = include_str!("../files/tide.txt");

fn card(id: &str, front: &str, back: &str, srs: Value) -> Value {
    json!({ "id": id, "front": front, "back": back, "srs": srs, "createdAt": NOW - 20 * DAY, "updatedAt": NOW - 20 * DAY })
}

fn seen(due_at: i64, interval: i64, reps: i64) -> Value {
    json!({ "ease": 2.5, "intervalDays": interval, "reps": reps, "lapses": 0, "dueAt": due_at,
        "lastReviewedAt": due_at - interval * DAY, "lastRating": 2 })
}

fn new() -> Value {
    json!({ "ease": 2.5, "intervalDays": 0, "reps": 0, "lapses": 0, "dueAt": NOW - 20 * DAY, "lastReviewedAt": 0, "lastRating": null })
}

fn deck(id: &str, title: &str, cards: Vec<Value>) -> Value {
    json!({ "id": id, "topic": title, "slug": id, "title": title, "cards": cards,
        "createdAt": NOW - 20 * DAY, "updatedAt": NOW - 20 * DAY })
}

fn tides() -> Value {
    let mut formula = card(
        "force",
        "How does the pull of the Moon that makes the tides change with its distance \\(d\\)?",
        "It falls with the **cube** of the distance:\n\n\\[ a \\approx \\frac{2 G M r}{d^3} \\]",
        seen(NOW - 2 * DAY, 6, 2),
    );
    formula["tags"] = json!(["gravity", "formula"]);
    let code = card(
        "code",
        "What does this print?\n\n```python\nheights = [3.1, 0.4, 2.9]\nprint(max(heights))\n```",
        "`3.1`, the highest water of the day.",
        new(),
    );
    let picture = card(
        "picture",
        &format!(
            "Which tide is this?\n\n![Two waves of the same height]({PICTURE})\n\n![A map](https://example.com/map.png)"
        ),
        "A **semidiurnal** tide: two high waters a day.",
        seen(NOW - 3_600_000, 1, 1),
    );
    let later =
        card("later", "What is slack water?", "The moment when the water stands still.", seen(NOW + 3 * DAY, 6, 2));
    deck("tides", "Tides", vec![formula, code, picture, later])
}

fn verbs() -> Value {
    deck("verbs", "Spanish verbs", vec![card("ser", "yo … (ser)", "soy", seen(NOW - DAY / 2, 1, 1))])
}

fn theatre(decks: &[Value]) -> Theatre {
    let theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    theatre.memory.set_time(NOW);
    for deck in decks {
        theatre.memory.set("keating-db/decks", deck["id"].as_str().unwrap(), deck.clone());
    }
    theatre
}

fn starts(window: &Window, words: &str) -> bool {
    window.elements().iter().filter_map(|element| element.label()).any(|label| label.starts_with(words))
}

#[track_caller]
fn sees(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    theatre.until(stage, words, |window, _| starts(window, words));
}

fn saved_card(theatre: &Theatre, deck: &str, card: &str) -> Value {
    let deck = theatre.memory.get("keating-db/decks", deck).unwrap();
    deck["cards"].as_array().unwrap().iter().find(|known| known["id"] == card).unwrap().clone()
}

/// Whether something on the page begins with these words.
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
    for _ in 0..40 {
        if has_keyboard(theatre, stage, words) {
            return;
        }
        theatre.studio.press(stage, "tab");
    }
    panic!("the keyboard does not reach {words}");
}

fn is_enabled(window: &Window, label: &str) -> bool {
    window.elements().iter().any(|element| element.label() == Some(label) && element.disabled() != Some(true))
}

/// Whether a field on the page holds these words.
fn has_value(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| {
        window.elements().iter().any(|element| element.value().is_some_and(|value| value.contains(words)))
    })
}
