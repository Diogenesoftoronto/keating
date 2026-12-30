//! What is due, and a round through it with the keyboard alone.

use gpui::{
    Window, px, size,
    test::{TestEventExt as _, TestQueryExt as _, TestWindowExt as _},
};
use keating_core::failure::told;
use keating_frame::{
    Place, Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::{Choices, TextScale, studio::Stage};
use keating_screen_review::SCREEN;
use serde_json::{Value, json};

static SCREENS: [Screen; 1] = [SCREEN];
const DAY: i64 = 86_400_000;
/// 24 August 2026 at noon.
const NOW: i64 = 1_787_572_800_000;

/// A square of 48 pixels with a wave in it.
const PICTURE: &str = include_str!("tide.txt");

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

#[test]
fn a_round_with_the_keyboard_alone() {
    let mut theatre = theatre(&[verbs(), tides()]);
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::at("review"), window);
    sees(&mut theatre, &stage, "4 cards are ready");
    let names = theatre.studio.names(&stage).join("\n");
    for words in ["Cards due now: 4. 2 overdue by more than a day", "Review time: ~6 min", "2 decks · 0 open checks"] {
        assert!(names.contains(words), "{words} in\n{names}");
    }
    theatre.studio.photograph_both(&stage, "review-1-today");
    theatre.studio.click(&stage, "Start due review");

    // The deck with more to do comes first, and its cards keep their order.
    sees(&mut theatre, &stage, "Front: How does the pull of the Moon");
    assert!(!theatre.studio.has(&stage, "Good: Recalled. Review 15d."));
    // A rating means nothing before the answer is there.
    theatre.studio.press(&stage, "3");
    sees(&mut theatre, &stage, "Front: How does the pull of the Moon");
    theatre.studio.photograph_both(&stage, "review-2-front");
    theatre.studio.press(&stage, "space");
    sees(&mut theatre, &stage, "Answer: It falls with the cube");
    theatre.studio.photograph_both(&stage, "review-3-answer");
    let labels = [
        "Again: Missed. Review 10m.",
        "Hard: Strained. Review 11d.",
        "Good: Recalled. Review 15d.",
        "Easy: Instant. Review 21d.",
    ];
    for label in labels {
        assert!(theatre.studio.has(&stage, label), "{label} in {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.press(&stage, "3");

    sees(&mut theatre, &stage, "Front: What does this print?");
    let known = saved_card(&theatre, "tides", "force");
    assert_eq!((&known["srs"]["intervalDays"], &known["srs"]["dueAt"]), (&json!(15), &json!(NOW + 15 * DAY)));
    theatre.studio.press(&stage, "space");
    sees(&mut theatre, &stage, "Answer: 3.1");
    theatre.studio.photograph_both(&stage, "review-4-code");
    theatre.studio.press(&stage, "1");

    // That was a slip. The card gets its dates back, and the answer is still open.
    sees(&mut theatre, &stage, "Front: Which tide is this?");
    assert_eq!(saved_card(&theatre, "tides", "code")["srs"]["lapses"], 1);
    theatre.studio.press(&stage, "z");
    sees(&mut theatre, &stage, "Answer: 3.1");
    assert_eq!(saved_card(&theatre, "tides", "code")["srs"], new());
    theatre.studio.press(&stage, "1");
    sees(&mut theatre, &stage, "Front: Which tide is this?");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Answer: A semidiurnal tide");
    theatre.studio.photograph_both(&stage, "review-5-picture");
    theatre.studio.press(&stage, "4");
    // The missed card comes back before the round ends.
    sees(&mut theatre, &stage, "Front: What does this print?");
    theatre.studio.press(&stage, "space");
    theatre.studio.press(&stage, "3");
    sees(&mut theatre, &stage, "Front: yo");
    theatre.studio.press(&stage, "space");
    theatre.studio.press(&stage, "3");
    sees(&mut theatre, &stage, "Round complete");
    sees(&mut theatre, &stage, "4 reviewed · 1 missed the first time");
    theatre.studio.photograph_both(&stage, "review-6-end");

    // The last answer of a deck can be taken back as well.
    theatre.studio.press(&stage, "ctrl-z");
    sees(&mut theatre, &stage, "Answer: soy");
    theatre.studio.press(&stage, "2");
    sees(&mut theatre, &stage, "Round complete");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Review runway is clear");
    sees(&mut theatre, &stage, "The next card comes back tomorrow.");
    theatre.studio.photograph_both(&stage, "review-7-clear");
}

#[test]
fn stopping_loses_nothing() {
    let mut theatre = theatre(&[tides()]);
    let window = size(px(1000.0), px(760.0));
    let stage = theatre.open(Place::at("review"), window);
    sees(&mut theatre, &stage, "3 cards are ready");
    theatre.studio.click(&stage, "Start due review");
    sees(&mut theatre, &stage, "Front: How does");
    theatre.studio.click(&stage, "Reveal answer");
    theatre.studio.click(&stage, "Good: Recalled. Review 15d.");
    sees(&mut theatre, &stage, "Front: What does this print?");
    theatre.studio.click(&stage, "Bookmark card");
    assert!(theatre.studio.has(&stage, "Remove bookmark"));
    theatre.studio.press(&stage, "escape");
    sees(&mut theatre, &stage, "2 cards are ready");

    // The next day in the same folder.
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    theatre.memory.set_time(NOW + DAY);
    let stage = theatre.open(Place::new("review", "round"), window);
    sees(&mut theatre, &stage, "Front: What does this print?");
    assert!(theatre.studio.has(&stage, "Remove bookmark"));
    theatre.studio.press(&stage, "right");
    sees(&mut theatre, &stage, "Front: Which tide is this?");
    theatre.studio.press(&stage, "left");
    sees(&mut theatre, &stage, "Front: What does this print?");
}

#[test]
fn a_rating_that_is_not_saved_stays_to_be_given() {
    let mut theatre = theatre(&[verbs()]);
    let stage = theatre.open(Place::new("review", "round/verbs"), size(px(1000.0), px(760.0)));
    sees(&mut theatre, &stage, "Front: yo");
    theatre.studio.press(&stage, "space");
    theatre.memory.refuse(Some(told("The disk is full. Make room, and try again.")));
    theatre.studio.press(&stage, "3");
    sees(&mut theatre, &stage, "The disk is full.");
    sees(&mut theatre, &stage, "Answer: soy");
    theatre.studio.photograph(&stage, "review-8-not-saved");
}

#[test]
fn the_answer_can_show_itself() {
    let mut theatre = theatre(&[verbs()]);
    let stage = theatre.open(Place::new("review", "round"), size(px(1000.0), px(760.0)));
    sees(&mut theatre, &stage, "Front: yo");
    theatre.studio.click(&stage, "Reveal off");
    theatre.studio.click(&stage, "5s");
    sees(&mut theatre, &stage, "5 seconds until answer reveal");
    for _ in 0..2 {
        theatre.studio.wait(&stage, std::time::Duration::from_secs(1));
    }
    sees(&mut theatre, &stage, "3 seconds until answer reveal");
    theatre.studio.click(&stage, "Pause reveal timer");
    for _ in 0..5 {
        theatre.studio.wait(&stage, std::time::Duration::from_secs(1));
    }
    sees(&mut theatre, &stage, "3 seconds until answer reveal, paused");
    theatre.studio.click(&stage, "Resume reveal timer");
    for _ in 0..3 {
        theatre.studio.wait(&stage, std::time::Duration::from_secs(1));
    }
    sees(&mut theatre, &stage, "Answer: soy");
}

#[test]
fn a_narrow_window_and_large_letters() {
    let mut theatre = theatre(&[tides(), verbs()]);
    let stage = theatre.open(Place::at("review"), size(px(760.0), px(720.0)));
    sees(&mut theatre, &stage, "4 cards are ready");
    theatre.studio.photograph(&stage, "review-narrow-today");
    let choices = Choices { text_scale: TextScale::Larger, ..Choices::default() };
    theatre.studio.choose(&stage, choices);
    theatre.studio.photograph(&stage, "review-large-today");
    theatre.studio.click(&stage, "Start due review");
    sees(&mut theatre, &stage, "Front: How does");
    theatre.studio.press(&stage, "space");
    theatre.studio.photograph(&stage, "review-large-answer");
    theatre.studio.choose(&stage, Choices::default());
    theatre.studio.photograph(&stage, "review-narrow-answer");
}

#[test]
fn nothing_yet() {
    let mut theatre = theatre(&[]);
    let stage = theatre.open(Place::at("review"), size(px(1200.0), px(860.0)));
    sees(&mut theatre, &stage, "Review runway is clear");
    theatre.studio.photograph(&stage, "review-9-nothing");
}

fn learner(topics: Value) -> Value {
    json!({ "id": "learner-state", "topicProfiles": topics, "studyPriorities": [] })
}

fn check(id: &str, topic: &str, age: i64) -> Value {
    json!({ "id": id, "topic": topic, "slug": id, "checklist": "- Explain in your own words why the far side bulges\n- Draw both bulges",
        "completed": false, "createdAt": NOW - age * DAY })
}

#[test]
fn the_board_by_keyboard_and_mouse() {
    let mut theatre = theatre(&[
        tides(),
        verbs(),
        deck(
            "rivers",
            "Rivers",
            vec![card(
                "delta",
                "What is a delta?",
                "Land that a river leaves at its mouth.",
                seen(NOW + 4 * DAY, 6, 2),
            )],
        ),
    ]);
    theatre.memory.set("keating-db/verifications", "bulge", check("bulge", "Tidal bulges", 9));
    let profile = json!([
        { "topic": "Spanish verbs", "status": "learning", "reportedChallenges": ["irregular verbs", "accents", "tenses"] },
        { "topic": "Kepler's laws", "status": "needs-review", "lastEvidenceAt": NOW - DAY },
    ]);
    theatre.memory.set("keating-db/learner-state", "learner-state", learner(profile));
    let stage = theatre.open(Place::at("review"), size(px(1200.0), px(1000.0)));
    sees(&mut theatre, &stage, "Focus: 4 entries");
    sees(&mut theatre, &stage, "Maintain: 1 entry");
    sees(&mut theatre, &stage, "Needs attention: irregular verbs · accents");
    theatre.studio.photograph_both(&stage, "review-10-board");

    // By keyboard: down to the second entry, and with Shift into the next lane.
    let focus = |theatre: &mut Theatre, words: &str| {
        theatre.studio.act(&stage, |window, _| {
            let elements = window.elements();
            let element = elements.iter().find(|element| element.label().is_some_and(|label| label.starts_with(words)));
            element.map(|element| element.focused().unwrap_or(false))
        })
    };
    theatre.studio.act(&stage, |window, cx| {
        for _ in 0..40 {
            let is_there = window.elements().iter().any(|element| {
                element.focused() == Some(true) && element.label().is_some_and(|label| label.starts_with("Tides. "))
            });
            if is_there {
                return;
            }
            window.press("tab", cx);
            window.render_frame(cx);
        }
        panic!("the keyboard does not reach the board");
    });
    theatre.studio.press(&stage, "down");
    assert_eq!(focus(&mut theatre, "Spanish verbs. "), Some(true));
    theatre.studio.photograph(&stage, "review-11-keyboard");
    theatre.studio.press(&stage, "shift-right");
    sees(&mut theatre, &stage, "Spanish verbs is now maintain. Review dates were not changed.");
    sees(&mut theatre, &stage, "Maintain: 2 entries");
    assert_eq!(focus(&mut theatre, "Spanish verbs. "), Some(true));
    let saved = theatre.memory.get("keating-db/learner-state", "learner-state").unwrap();
    assert_eq!(saved["studyPriorities"][0]["priority"], "maintain", "{saved}");

    // By mouse: from one lane into the last.
    theatre.studio.act(&stage, |window, cx| {
        let elements = window.elements();
        let of = |words: &str| {
            let found = elements.iter().find(|element| element.label().is_some_and(|label| label.starts_with(words)));
            found.unwrap_or_else(|| panic!("{words}")).bounds()
        };
        let start = of("Tides. ").origin + gpui::point(px(60.0), px(14.0));
        let end = of("Low priority: ").center();
        window.pointer_move(start, None, cx);
        window.pointer_down(start, gpui::MouseButton::Left, cx);
        for share in [0.1, 0.5, 1.0] {
            window.pointer_move(start + (end - start) * share, Some(gpui::MouseButton::Left), cx);
            window.render_frame(cx);
        }
    });
    theatre.studio.photograph(&stage, "review-12-dragging");
    theatre.studio.act(&stage, |window, cx| {
        let end = window
            .elements()
            .iter()
            .find(|element| element.label().is_some_and(|l| l.starts_with("Low priority: ")))
            .unwrap()
            .bounds()
            .center();
        window.pointer_up(end, gpui::MouseButton::Left, cx);
    });
    sees(&mut theatre, &stage, "Tides is now low priority.");
    sees(&mut theatre, &stage, "Low priority: 1 entry");

    // By its menu, and the due order follows what matters.
    theatre.studio.click(&stage, "Priority: Low priority");
    theatre.studio.photograph(&stage, "review-13-menu");
    theatre.studio.click(&stage, "Focus");
    sees(&mut theatre, &stage, "Tides is now focus.");
    theatre.studio.click(&stage, "Mark checklist complete");
    sees(&mut theatre, &stage, "Tidal bulges check marked complete.");
    sees(&mut theatre, &stage, "Focus: 2 entries");

    let choices = Choices { text_scale: TextScale::Larger, ..Choices::default() };
    let mut narrow = theatre.restart(Script(Vec::new()), &SCREENS);
    narrow.memory.set_time(NOW);
    let stage = narrow.open(Place::at("review"), size(px(760.0), px(900.0)));
    sees(&mut narrow, &stage, "Focus: 2 entries");
    narrow.studio.photograph(&stage, "review-narrow-board");
    narrow.studio.choose(&stage, choices);
    sees(&mut narrow, &stage, "Focus (2)");
    narrow.studio.photograph(&stage, "review-large-board");
}
