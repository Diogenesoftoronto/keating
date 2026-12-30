//! The days, the lessons, the topics, the models and what they cost.

use keating_contracts::learning::usage::Range;
use keating_frame::ActiveKeating as _;
use keating_kit::{Choices, TextScale};

use crate::{OPENED, learner, open, press, save, sees, starts_on, theatre};

#[test]
fn it_begins_empty_and_says_how_it_fills() {
    let mut theatre = theatre();
    let stage = open(&mut theatre, "", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "No lessons yet");
    for words in [
        "Lessons: 0. No lessons yet",
        "Estimated spend: $0.",
        "No topics yet",
        "No lesson with a topic yet",
        "Nothing said yet",
        "No model was used in this time.",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}");
    }
    theatre.studio.photograph(&stage, "usage-empty");
}

#[test]
fn it_counts_the_chosen_time() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    learner::records(&theatre);
    let stage = open(&mut theatre, "", 1280.0, 1650.0);
    // Thirty days, as the web app begins. Twelve lessons of 6+3+9+4+7+2+12+5+11+8+3+4 exchanges.
    sees(&mut theatre, &stage, "Lessons: 12. 10 active days");
    for words in [
        "Messages: 148. 14.8 per active day",
        "Estimated spend: $1.03. From the usage each provider reported",
        "12 lessons on 10 active days",
        "More than 10× more than the previous 30 days",
        "Claude Sonnet 5: 6 lessons",
        "Qwen3 8B on this computer: 3 lessons, 20,375 tokens, Not priced, 0% of spend",
        "Open Why tides come twice a day. 24 Aug 2026, 12 messages",
        "What your lessons made: 6 plans, 3 maps, 2 animations, 2 checks.",
        "What you said: Helped 4, Did not help 1, Confusing 2",
        "5 lessons from 16 Aug 2026 to 24 Aug 2026",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph_both(&stage, "usage");

    press(&mut theatre, &stage, "7 days");
    sees(&mut theatre, &stage, "Lessons: 6. 4 active days");
    let kept = theatre.studio.cx.update(|cx| cx.keating().store.settings().text(Range::KEPT_AS));
    assert_eq!(kept.as_deref(), Some("7d"));
    assert!(!starts_on(&mut theatre, &stage, "Open Derivatives as slopes"));

    press(&mut theatre, &stage, "All time");
    sees(&mut theatre, &stage, "All 14 saved lessons on this computer.");
    assert!(!starts_on(&mut theatre, &stage, "Same as"), "all time has nothing to be compared with");
    theatre.studio.photograph(&stage, "usage-all-time");
    // One year at a time.
    press(&mut theatre, &stage, "2025");
    sees(&mut theatre, &stage, "1 lesson on 1 active day");
    assert!(starts_on(&mut theatre, &stage, "Open How to learn. Gemini 3.1 Flash · thinking low · 6 messages"));
}

#[test]
fn every_entry_leads_to_its_lesson() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    learner::records(&theatre);
    let last = || OPENED.lock().unwrap().last().cloned().unwrap_or_default();
    for (words, lesson) in [
        ("Open Bayes at the doctor's. 23 Aug", 2),
        ("Open the latest lesson with it", 0),
        ("Derivatives and 1 more: 16 Aug 2026 at 08:00 to 16 Aug 2026 at 09:00", 6),
    ] {
        let stage = open(&mut theatre, "", 1280.0, 1650.0);
        sees(&mut theatre, &stage, words);
        press(&mut theatre, &stage, words);
        sees(&mut theatre, &stage, "Another screen with");
        assert!(
            starts_on(&mut theatre, &stage, &format!("Another screen with {}", learner::lesson(lesson))),
            "{words}: {}",
            last()
        );
        theatre.studio.close(stage);
    }
}

#[test]
fn a_day_shows_its_lessons_with_the_mouse_and_the_keyboard() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    let stage = open(&mut theatre, "", 1280.0, 1300.0);
    // The last active day is chosen at first.
    sees(&mut theatre, &stage, "Days. Chosen: Mon 24 Aug 2026, 2 lessons");
    press(&mut theatre, &stage, "Thu 20 Aug 2026: 2 lessons");
    sees(&mut theatre, &stage, "Open Cooking rice. Qwen3 8B on this computer · thinking low · 4 messages");
    // The arrow keys go on from there.
    while !theatre.studio.act(&stage, |window, _| {
        use gpui::test::TestQueryExt as _;
        window.elements().iter().any(|element| {
            element.focused() == Some(true) && element.label().is_some_and(|label| label.starts_with("Days"))
        })
    }) {
        theatre.studio.press(&stage, "tab");
    }
    theatre.studio.press(&stage, "down");
    sees(&mut theatre, &stage, "Days. Chosen: Fri 21 Aug 2026, 1 lesson");
    theatre.studio.press(&stage, "left");
    sees(&mut theatre, &stage, "Days. Chosen: Fri 14 Aug 2026, 0 lessons");
    assert!(starts_on(&mut theatre, &stage, "No lessons on this day."));
}

#[test]
fn every_chart_is_a_table_too() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    learner::records(&theatre);
    let stage = open(&mut theatre, "", 1280.0, 2600.0);
    sees(&mut theatre, &stage, "Lessons: 12.");
    for (chart, row) in [
        ("12 lessons on 10 active days as a table", "Thu 20 Aug 2026, 2 lessons"),
        ("All Topics: ", "Computing, 2"),
        ("What you said: Helped 4", "Confusing, 2"),
        ("5 lessons from", "Tides and 1 more, 24 Aug 2026 at 08:00 to 24 Aug 2026 at 10:00"),
    ] {
        let button =
            theatre.studio.names(&stage).into_iter().find(|name| name.contains(chart) && name.contains("as a table"));
        let button = button.unwrap_or_else(|| panic!("{chart} has no table"));
        let button = button.split_once('“').unwrap().1.trim_end_matches('”').to_owned();
        theatre.studio.click(&stage, &button);
        assert!(starts_on(&mut theatre, &stage, row), "{chart}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph(&stage, "usage-tables");
}

#[test]
fn the_topics_open_from_subject_to_topic() {
    let mut theatre = theatre();
    learner::records(&theatre);
    let stage = open(&mut theatre, "", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "Mathematics: 6");
    press(&mut theatre, &stage, "Mathematics: 6");
    press(&mut theatre, &stage, "Math: 6");
    sees(&mut theatre, &stage, "Derivatives: 3");
    press(&mut theatre, &stage, "Back to All Topics");
    sees(&mut theatre, &stage, "Mathematics: 6");
}

#[test]
fn a_time_without_lessons_leads_to_all_of_them() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions().split_off(12));
    let stage = open(&mut theatre, "", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "Nothing in the past 30 days");
    press(&mut theatre, &stage, "Show all time");
    sees(&mut theatre, &stage, "All 2 saved lessons on this computer.");
}

#[test]
fn it_fits_a_narrow_window_and_larger_text() {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    learner::records(&theatre);
    let stage = open(&mut theatre, "", 760.0, 2300.0);
    sees(&mut theatre, &stage, "Lessons: 12.");
    theatre.studio.photograph(&stage, "usage-narrow");
    theatre.studio.close(stage);
    let stage = open(&mut theatre, "", 1280.0, 2100.0);
    sees(&mut theatre, &stage, "Lessons: 12.");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, high_contrast: true, ..Choices::default() });
    theatre.studio.photograph(&stage, "usage-larger");
}
