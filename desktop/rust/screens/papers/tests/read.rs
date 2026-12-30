//! Reading a paper, with the real program that takes it apart and its real pages.

mod support;

use std::time::Duration;

use gpui::{
    MouseButton, Pixels, Point, point, px, size,
    test::{TestEventExt as _, TestQueryExt as _},
};
use keating_contracts::paper::{Progress, SavedAs};
use keating_frame::{Place, Shell, stage::Theatre};
use keating_kit::{Choices, TextScale, studio::Stage};

const OWN: &str = "keating/metaharness";
const RECORD: &str = "keating:metaharness";

fn record(theatre: &Theatre) -> Option<Progress> {
    Progress::read(theatre.memory.get("keating-db/papers", RECORD)?)
}

/// Opens Keating's own paper, which goes straight to its text.
fn open(theatre: &mut Theatre, wide: f32) -> Stage<Shell> {
    let stage = theatre.open(Place::new("papers", OWN), size(px(wide), px(860.0)));
    theatre.until(&stage, "the text", |window, _| !window.find_all_by_label("Paper").is_empty());
    theatre.studio.wait(&stage, Duration::from_millis(50));
    stage
}

/// The middle of the first row on the page whose words begin like this.
#[track_caller]
fn row(theatre: &mut Theatre, stage: &Stage<Shell>, begins: &str) -> Point<Pixels> {
    theatre.studio.act(stage, |window, _| {
        let rows = window.elements().into_iter();
        let mut rows = rows.filter(|row| row.label().is_some_and(|label| label.starts_with(begins)));
        rows.next().unwrap_or_else(|| panic!("no row “{begins}”")).bounds().center()
    })
}

/// Presses so many times at a place, as a hand does.
fn press(theatre: &mut Theatre, stage: &Stage<Shell>, at: Point<Pixels>, times: usize) {
    theatre.studio.act(stage, |window, cx| {
        window.pointer_move(at, None, cx);
        for click_count in 1..=times {
            let (button, position) = (MouseButton::Left, at);
            window.dispatch_event(
                gpui::PlatformInput::MouseDown(gpui::MouseDownEvent {
                    button,
                    position,
                    click_count,
                    ..Default::default()
                }),
                cx,
            );
            window.dispatch_event(
                gpui::PlatformInput::MouseUp(gpui::MouseUpEvent {
                    button,
                    position,
                    click_count,
                    ..Default::default()
                }),
                cx,
            );
        }
    });
}

fn drag(theatre: &mut Theatre, stage: &Stage<Shell>, from: Point<Pixels>, to: Point<Pixels>) {
    theatre.studio.act(stage, |window, cx| {
        window.pointer_move(from, None, cx);
        window.pointer_down(from, MouseButton::Left, cx);
        window.pointer_move(to, Some(MouseButton::Left), cx);
        window.pointer_up(to, MouseButton::Left, cx);
    });
}

#[test]
fn the_words_that_a_learner_marks_are_kept() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre, 1280.0);
    theatre.studio.photograph_both(&stage, "papers-read-own");
    let at = row(&mut theatre, &stage, "AI tutors can");
    press(&mut theatre, &stage, at, 3);
    theatre.studio.photograph(&stage, "papers-read-moves");
    theatre.studio.click(&stage, "Highlight");
    let memory = theatre.memory.clone();
    let kept = move || memory.get("keating-db/papers", RECORD).and_then(Progress::read);
    let saved = kept.clone();
    theatre.until(&stage, "it is saved", move |_, _| saved().is_some_and(|record| !record.passages().is_empty()));
    let passages = kept().unwrap().passages();
    assert_eq!(passages.len(), 1);
    assert_eq!(passages[0].1.kind, SavedAs::Highlight);
    // The words of the paper, and where they are from.

    // Dragging over some words, and saying them in one's own.
    drag(&mut theatre, &stage, point(at.x - px(150.0), at.y), point(at.x + px(120.0), at.y + px(30.0)));
    theatre.studio.click(&stage, "Say it in my words");
    theatre.studio.click(&stage, "The passage in my words");
    theatre.studio.write(&stage, "AI can take over the work that learning is made of");
    theatre.studio.photograph(&stage, "papers-read-own-words");
    theatre.studio.click(&stage, "Save explanation");
    let saved = kept.clone();
    theatre.until(&stage, "both are saved", move |_, _| saved().is_some_and(|record| record.passages().len() == 2));
    let explained = kept().unwrap().passages().pop().unwrap().1;
    assert_eq!(explained.answer.as_deref(), Some("AI can take over the work that learning is made of"));
}

#[test]
fn the_place_is_kept_and_a_section_that_was_read_is_noted() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre, 1280.0);
    for _ in 0..12 {
        theatre.studio.scroll(&stage, "Paper", px(500.0));
    }
    theatre.studio.photograph(&stage, "papers-read-far");
    // Nobody reads so fast.
    theatre.studio.wait(&stage, Duration::from_secs(2));
    assert!(record(&theatre).is_none_or(|record| record.value()["read"].as_object().is_none_or(|all| all.is_empty())));
    theatre.studio.wait(&stage, Duration::from_secs(3600));
    let place = theatre.memory.get("keating-db/papers", RECORD).map(|record| record["place"].clone()).unwrap();
    assert!(place["page"].as_i64().unwrap() > 1);
    drop(stage);
    let mut theatre = support::again(theatre);
    let stage = open(&mut theatre, 1280.0);
    assert!(theatre.studio.has(&stage, "Where you stopped"));
    theatre.studio.photograph(&stage, "papers-read-again");
    let after = theatre.memory.get("keating-db/papers", RECORD).map(|record| record["place"].clone()).unwrap();
    assert_eq!((&after["page"], &after["block"]), (&place["page"], &place["block"]));
}

#[test]
fn words_are_found_and_the_printed_page_shows_them() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre, 1280.0);
    theatre.studio.click(&stage, "Find in the paper");
    theatre.studio.write(&stage, "agency");
    theatre.until(&stage, "the matches", |window, _| {
        window.elements().iter().any(|one| one.label().is_some_and(|label| label.starts_with("Match 1 of")))
    });
    theatre.studio.click(&stage, "Next match");
    theatre.studio.photograph(&stage, "papers-read-find");
    theatre.studio.press(&stage, "escape");
    theatre.studio.click(&stage, "Page");
    theatre.until(&stage, "the drawn page", |_, _| true);
    std::thread::sleep(Duration::from_secs(3));
    theatre.studio.wait(&stage, Duration::from_millis(50));
    theatre.studio.photograph(&stage, "papers-read-page");
    theatre.studio.click(&stage, "Both");
    std::thread::sleep(Duration::from_secs(3));
    theatre.studio.wait(&stage, Duration::from_millis(50));
    theatre.studio.photograph(&stage, "papers-read-both");
}

#[test]
fn a_source_opens_where_it_is_cited_and_the_end_of_a_section_asks() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre, 1280.0);
    theatre.studio.click(&stage, "Introduction, page 1, not started");
    theatre.studio.wait(&stage, Duration::from_millis(50));
    let at = row(&mut theatre, &stage, "Keating’s promise");
    press(&mut theatre, &stage, point(at.x, at.y + px(58.0)), 1);

    theatre.studio.press(&stage, "right");
    assert!(theatre.studio.has(&stage, "What it points to"));
    theatre.studio.photograph(&stage, "papers-read-mention");
    theatre.studio.press(&stage, "right");
    theatre.studio.press(&stage, "enter");
    theatre.studio.wait(&stage, Duration::from_millis(50));
    assert!(theatre.studio.has(&stage, "Back to p. 1"));
    assert!(
        theatre
            .studio
            .names(&stage)
            .iter()
            .any(|name| name.ends_with("Notes and references”") && name.contains(" of 15"))
    );
    theatre.studio.photograph(&stage, "papers-read-source");
    theatre.studio.click(&stage, "Back to p. 1");
    theatre.studio.click(&stage, "Methods, page 4, not started");
    theatre.studio.wait(&stage, Duration::from_millis(50));
    theatre.studio.scroll(&stage, "Paper", px(-420.0));
    assert!(theatre.studio.has(&stage, "After Current System and Design Rationale"));
    theatre.studio.photograph(&stage, "papers-read-end");
    theatre.studio.click(&stage, "Say what it was for");
    theatre.studio.write(&stage, "It shows which parts a change can touch.");
    theatre.studio.photograph(&stage, "papers-read-end-saying");
    theatre.studio.click(&stage, "Keep it");
    // The end of the section stays in view for as long as it takes to read it.
    theatre.studio.wait(&stage, Duration::from_secs(3600));
    theatre.studio.wait(&stage, Duration::from_secs(2));
    let kept = record(&theatre).expect("a record");
    let sections = kept.value()["read"].as_object().cloned().unwrap_or_default();
    assert!(sections.keys().any(|id| id.contains("current-system")));
    assert!(theatre.studio.has(&stage, "Say it better"));
    assert!(theatre.studio.names(&stage).iter().any(|name| name.contains("In your words")));
}

/// How a paper looks that has everything, when its file is at hand.
#[test]
fn a_prepared_paper() {
    for slug in ["weinstein-2018", "wei-2022"] {
        let Some(file) = support::prepared(slug) else { return };
        let doi = if slug == "wei-2022" { "arxiv/2201.11903" } else { "doi/10.1186/s41235-017-0087-y" };
        let mut theatre = support::theatre();
        let stage = theatre.open(Place::new("papers", doi), size(px(1280.0), px(1000.0)));
        theatre.until(&stage, "no network", |window, _| !window.find_all_by_label("Choose the PDF").is_empty());
        support::drop_file(&mut theatre, &stage, file);
        theatre.until(&stage, "the paper", |window, _| !window.find_all_by_label("Keep my guess").is_empty());
        theatre.studio.click(&stage, "Read");
        theatre.studio.wait(&stage, Duration::from_millis(50));
        theatre.studio.photograph_both(&stage, &format!("papers-read-{slug}"));
        for part in 1..7 {
            theatre.studio.scroll(&stage, "Paper", px(1500.0));
            std::thread::sleep(Duration::from_millis(1200));
            theatre.studio.wait(&stage, Duration::from_millis(50));
            theatre.studio.photograph(&stage, &format!("papers-read-{slug}-{part}"));
        }
        let figure = theatre.studio.names(&stage).into_iter().rfind(|name| name.contains("Show Fig"));
        if let Some(figure) = figure {
            theatre.studio.click(&stage, figure.split(['“', '”']).nth(1).unwrap());
            std::thread::sleep(Duration::from_secs(2));
            theatre.studio.wait(&stage, Duration::from_millis(50));
            theatre.studio.photograph(&stage, &format!("papers-read-{slug}-figure"));
            theatre.studio.press(&stage, "escape");
        }
        let narrow = theatre.open(Place::new("papers", doi), size(px(760.0), px(1000.0)));
        theatre.until(&narrow, "the paper", |window, _| !window.find_all_by_label("Read").is_empty());
        theatre.studio.click(&narrow, "Read");
        theatre.studio.scroll(&narrow, "Paper", px(3000.0));
        std::thread::sleep(Duration::from_secs(1));
        theatre.studio.wait(&narrow, Duration::from_millis(50));
        theatre.studio.photograph(&narrow, &format!("papers-read-{slug}-narrow"));
        theatre.studio.choose(&narrow, Choices { text_scale: TextScale::Larger, ..Choices::default() });
        theatre.studio.photograph(&narrow, &format!("papers-read-{slug}-large"));
    }
}
