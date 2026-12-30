//! What the learner has shown, and how it came about.

use keating_frame::stage::Theatre;
use keating_kit::{Choices, TextScale};

use crate::{learner, open, press, save, sees, starts_on, theatre};

fn studied() -> Theatre {
    let mut theatre = theatre();
    save(&mut theatre, learner::sessions());
    learner::records(&theatre);
    learner::answers(&theatre);
    theatre
}

#[test]
fn each_topic_says_what_was_shown_and_how() {
    let mut theatre = studied();
    let stage = open(&mut theatre, "", 1280.0, 1300.0);
    press(&mut theatre, &stage, "What you showed");
    sees(&mut theatre, &stage, "10 marked results: Alone 3, Help not noted 5, With help 2");
    for words in [
        "Results, and how they came about. They do not say that you know a topic",
        "Beside these: 4 flashcard reviews that you rated yourself, 2 results wait for a mark.",
        "Tides. 24 Aug 2026. Help not noted: 50% right on average, 2 answers. 1 result waits for a mark.",
        "Attention Is All You Need. 22 Aug 2026. Alone: 67% right on average, 3 answers. With help: 50% right, 1 answer",
        "Derivatives. 19 Aug 2026. Help not noted: 63% right on average, 2 quizzes",
        "Spanish Past Tenses. 23 Aug 2026. Flashcards: recalled 3 of 4, as you rated it, once after 6 days.",
        "Bayes' Theorem. 23 Aug 2026. Only seen: it came up, and you answered nothing about it. What stayed is not known.",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    for claim in theatre.studio.names(&stage) {
        for word in ["master", "understand", "strong", "weak"] {
            assert!(!claim.to_lowercase().contains(word), "{claim}");
        }
    }
    theatre.studio.photograph_both(&stage, "results");
}

#[test]
fn the_topics_can_be_sifted_and_searched() {
    let mut theatre = studied();
    let stage = open(&mut theatre, "results", 1280.0, 1300.0);
    sees(&mut theatre, &stage, "Tides. 24 Aug");
    press(&mut theatre, &stage, "Only seen");
    assert!(!starts_on(&mut theatre, &stage, "Tides. 24 Aug"));
    assert!(starts_on(&mut theatre, &stage, "Photosynthesis. "));
    press(&mut theatre, &stage, "Answered");
    assert!(!starts_on(&mut theatre, &stage, "Photosynthesis. "));
    theatre.studio.click(&stage, "Find a topic");
    theatre.studio.write(&stage, "att");
    sees(&mut theatre, &stage, "Attention Is All You Need. ");
    assert!(!starts_on(&mut theatre, &stage, "Tides. 24 Aug"));
    theatre.studio.write(&stage, "zzz");
    sees(&mut theatre, &stage, "No topic fits.");
}

#[test]
fn one_topic_shows_every_answer_and_leads_to_its_lesson() {
    let mut theatre = studied();
    let stage = open(&mut theatre, "results", 1280.0, 1000.0);
    sees(&mut theatre, &stage, "Tides. 24 Aug");
    press(&mut theatre, &stage, "Tides. 24 Aug");
    sees(&mut theatre, &stage, "3 entries");
    for words in [
        "Not right. Help not noted. 24 Aug 2026",
        "Right. Help not noted. 24 Aug 2026",
        "Waits for a mark. Help not noted. ",
    ] {
        assert!(starts_on(&mut theatre, &stage, words), "{words}: {:#?}", theatre.studio.names(&stage));
    }
    theatre.studio.photograph_both(&stage, "topic");
    press(&mut theatre, &stage, "Open the lesson of entry 1, 24 Aug 2026");
    sees(&mut theatre, &stage, &format!("Another screen with {}", learner::lesson(0)));
    theatre.studio.close(stage);

    let stage = open(&mut theatre, "results/attention-is-all-you-need", 1280.0, 1000.0);
    sees(&mut theatre, &stage, "Right, marked by a model. Alone. 22 Aug 2026");
    assert!(starts_on(&mut theatre, &stage, "Partly right, 50%, marked by a model. With help. 22 Aug 2026"));
    assert!(!starts_on(&mut theatre, &stage, "Open the lesson"), "no lesson belongs to a paper's answers");
    press(&mut theatre, &stage, "Back to all topics");
    sees(&mut theatre, &stage, "Tides. 24 Aug");
}

#[test]
fn nothing_shown_says_so() {
    let mut theatre = theatre();
    let stage = open(&mut theatre, "results", 1280.0, 900.0);
    sees(&mut theatre, &stage, "Nothing shown yet");
    theatre.studio.close(stage);
    let stage = open(&mut theatre, "results/gone", 1280.0, 900.0);
    sees(&mut theatre, &stage, "Nothing is kept about this topic");
}

#[test]
fn it_fits_a_narrow_window_and_larger_text() {
    let mut theatre = studied();
    let stage = open(&mut theatre, "results", 760.0, 1700.0);
    sees(&mut theatre, &stage, "Tides. 24 Aug");
    theatre.studio.photograph(&stage, "results-narrow");
    theatre.studio.close(stage);
    let stage = open(&mut theatre, "results", 1280.0, 1500.0);
    sees(&mut theatre, &stage, "Tides. 24 Aug");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, high_contrast: true, ..Choices::default() });
    theatre.studio.photograph(&stage, "results-larger");
}
