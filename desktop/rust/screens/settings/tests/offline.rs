//! A tutor that runs on this computer. The files come from a server of the test, and a small script answers.

use std::{sync::Arc, time::Duration};

use gpui::{App, px, size};
use keating_core::offline::fake::FakeOffline;
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell, models,
    offline::{ID, tutors},
    stage::{Script, Theatre, last_answer},
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_settings::{SCREEN, WELCOME};

static SCREENS: [Screen; 3] = [keating_screen_lesson::SCREEN, SCREEN, WELCOME];

const SMALL: &str = "MiniCPM5 2B";

fn services(computer: &FakeOffline) -> Services {
    Services { offline: Some(computer.open()), ..Services::only(Arc::new(Script(Vec::new()))) }
}

fn start(answer: &str, place: Place, width: f32) -> (FakeOffline, Theatre, Stage<Shell>) {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let computer = runtime.block_on(FakeOffline::start(answer)).unwrap();
    // It is a server, so it lives as long as the test.
    std::mem::forget(runtime);
    let mut theatre = Theatre::with(|_| services(&computer), &SCREENS);
    let stage = theatre.open(place, size(px(width), px(900.0)));
    theatre.until(&stage, "a look at the tutors", |_, cx| tutors(cx).is_some() && cx.keating().connected.is_some());
    (computer, theatre, stage)
}

/// Waits while the app looks again every second.
#[track_caller]
fn until(theatre: &mut Theatre, stage: &Stage<Shell>, what: &str, is_so: impl Fn(&App) -> bool) {
    for _ in 0..500 {
        if theatre.studio.act(stage, |_, cx| is_so(cx)) {
            return;
        }
        theatre.studio.wait(stage, Duration::from_secs(1));
        std::thread::sleep(Duration::from_millis(20));
    }
    // It shows the page and fails.
    theatre.until(stage, what, |_, _| false);
}

fn is_ready(cx: &App) -> bool {
    models::chosen(cx).is_some()
}

#[test]
fn a_tutor_is_downloaded_teaches_and_is_removed() {
    let (computer, mut theatre, stage) =
        start("A loop does something again and again.", Place::new("settings", "models.offline"), 1200.0);
    theatre.studio.photograph_both(&stage, "settings-offline");
    assert!(theatre.studio.act(&stage, |_, cx| models::chosen(cx).is_none()), "nobody can answer yet");

    // It stops in the middle, and goes on from there.
    computer.send_only(700_000);
    theatre.studio.click(&stage, &format!("Download of {SMALL}, 1.55 MB"));
    until(&mut theatre, &stage, "the first half", |cx| {
        let small = &tutors(cx).unwrap()[0].1;
        small.downloading && small.downloaded_bytes == 700_000
    });
    theatre.studio.photograph_both(&stage, "settings-offline-downloading");
    theatre.studio.click(&stage, &format!("Pause download of {SMALL}"));
    until(&mut theatre, &stage, "the pause", |cx| !tutors(cx).unwrap()[0].1.downloading);
    theatre.studio.photograph(&stage, "settings-offline-paused");
    computer.send_only(usize::MAX);
    theatre.studio.click(&stage, &format!("Resume download of {SMALL}, 1.55 MB"));
    until(&mut theatre, &stage, "the whole download", is_ready);
    let begun: Vec<_> = computer.downloads().into_iter().map(|(_, from)| from).collect();
    assert_eq!(begun, [0, 700_000], "what was here already is not downloaded again");
    theatre.studio.photograph_both(&stage, "settings-offline-ready");

    // Nobody else is there, so it teaches.
    let chosen = theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap().0;
    assert_eq!((chosen.provider(), chosen.name()), (ID, "MiniCPM5 2B (Offline)"));
    theatre.studio.act(&stage, |window, cx| keating_frame::go(Place::new("", ""), window, cx));
    theatre.studio.write(&stage, "What is a loop?");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the answer", |_, cx| last_answer(cx).contains("again and again"));
    assert!(computer.asked().contains("What is a loop?"));

    // It is still here on the next day.
    let mut theatre = theatre.restart_with(|_| services(&computer), &SCREENS);
    let stage = theatre.open(Place::new("settings", "models.offline"), size(px(1200.0), px(900.0)));
    let remove = format!("Remove download of {SMALL}");
    until(&mut theatre, &stage, "the tutor", is_ready);
    theatre.studio.click(&stage, &remove);
    theatre.studio.photograph(&stage, "settings-offline-remove");
    theatre.studio.click(&stage, "Cancel");
    assert!(theatre.studio.has(&stage, &remove));
    theatre.studio.click(&stage, &remove);
    theatre.studio.click(&stage, "Remove download");
    until(&mut theatre, &stage, "the removal", |cx| !is_ready(cx));
    assert!(theatre.studio.has(&stage, &format!("Download of {SMALL}, 1.55 MB")));
}

#[test]
fn the_page_holds_in_a_narrow_window_and_with_larger_text() {
    let (_computer, mut theatre, stage) = start("Yes.", Place::new("settings", "offline-tutor"), 760.0);
    theatre.studio.photograph(&stage, "settings-offline-narrow");
    let choices = Choices { scheme: Scheme::Dark, text_scale: TextScale::Larger, ..Choices::default() };
    theatre.studio.choose(&stage, choices);
    theatre.studio.photograph(&stage, "settings-offline-larger");
}

#[test]
fn somebody_new_can_begin_with_an_offline_tutor() {
    let (_computer, mut theatre, stage) = start("Yes.", Place::new("welcome", ""), 1200.0);
    theatre.studio.click(&stage, "How does a bill become law?");
    theatre.studio.click(&stage, "Continue");
    theatre.studio.click(&stage, "Use an offline tutor");
    theatre.studio.photograph_both(&stage, "welcome-2-offline");
    theatre.studio.click(&stage, &format!("Download of {SMALL}, 1.55 MB"));
    until(&mut theatre, &stage, "the whole download", is_ready);
    theatre.studio.photograph(&stage, "welcome-2-offline-ready");
    assert!(theatre.studio.has(&stage, "Continue"));
}
