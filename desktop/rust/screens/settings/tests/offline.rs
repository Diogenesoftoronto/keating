//! A learner gets a tutor for their computer in the settings, and removes it again.
#![cfg(unix)]

use std::sync::Arc;

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_core::offline::fake::FakeOffline;
use keating_frame::{
    Place, Screen, Services, Shell, go, models, offline,
    stage::{Script, Theatre},
};
use keating_kit::{Choices, TextScale, studio::Stage};
use keating_screen_settings::SCREEN;
use tokio::runtime::Runtime;

static SCREENS: [Screen; 1] = [SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn wait_for(theatre: &mut Theatre, stage: &Stage<Shell>, label: &'static str) {
    theatre.until(stage, label, move |window, _| has(window, label));
}

#[test]
fn a_tutor_for_this_computer_comes_and_goes() {
    let runtime = Runtime::new().unwrap();
    let fake = runtime.block_on(FakeOffline::start("Yes.")).unwrap();
    let services = |_: &_| Services::only(Arc::new(Script(Vec::new()))).with_offline(fake.open());
    let mut theatre = Theatre::with(services, &SCREENS);
    theatre.connect();
    let stage = theatre.open(Place::new("settings", "models.offline"), size(px(1200.0), px(860.0)));

    wait_for(&mut theatre, &stage, "Download · 1.55 MB");
    theatre.studio.click(&stage, "Offline tutor: MiniCPM5 2B");
    theatre.studio.photograph_both(&stage, "settings-offline-1-which");
    theatre.studio.click(&stage, "Bonsai 2 27B");
    theatre.studio.photograph_both(&stage, "settings-offline-2-large");
    theatre.studio.click(&stage, "Offline tutor: Bonsai 2 27B");
    theatre.studio.click(&stage, "MiniCPM5 2B");
    theatre.studio.click(&stage, "Download · 1.55 MB");
    wait_for(&mut theatre, &stage, "Use it in new lessons");
    theatre.studio.click(&stage, "Use it in new lessons");
    wait_for(&mut theatre, &stage, "New lessons begin with MiniCPM5 2B (Offline).");
    assert!(!theatre.studio.has(&stage, "Use it in new lessons"));
    theatre.studio.photograph_both(&stage, "settings-offline-3-here");
    theatre.studio.act(&stage, |window, cx| go(Place::new("settings", "data.privacy"), window, cx));
    wait_for(&mut theatre, &stage, "Nobody. Your tutor runs on this computer.");
    theatre.studio.act(&stage, |window, cx| go(Place::new("settings", "models.offline"), window, cx));

    theatre.studio.click(&stage, "Remove download");
    theatre.studio.photograph_both(&stage, "settings-offline-4-sure");
    theatre.studio.click(&stage, "Cancel");
    assert!(theatre.studio.has(&stage, "New lessons begin with MiniCPM5 2B (Offline)."));
    theatre.studio.click(&stage, "Remove download");
    let model = theatre.studio.act(&stage, |_, cx| offline::tutors(cx)[0].0.clone());
    theatre.studio.click(&stage, "Remove");
    theatre.until(&stage, "its end", |_, cx| offline::is_missing(&model, cx));
    wait_for(&mut theatre, &stage, "Download · 1.55 MB");
    // New lessons begin with the other one again.
    let (chosen, _) = theatre.studio.act(&stage, |_, cx| models::chosen(cx)).unwrap();
    assert_eq!(chosen.provider(), "anthropic");
}

#[test]
fn the_page_holds_in_a_narrow_window_and_with_larger_text() {
    let runtime = Runtime::new().unwrap();
    let fake = runtime.block_on(FakeOffline::start("Yes.")).unwrap();
    fake.send_only(700_000);
    let services = |_: &_| Services::only(Arc::new(Script(Vec::new()))).with_offline(fake.open());
    let mut theatre = Theatre::with(services, &SCREENS);
    let stage = theatre.open(Place::new("settings", "models.offline"), size(px(760.0), px(860.0)));
    wait_for(&mut theatre, &stage, "Download · 1.55 MB");
    theatre.studio.click(&stage, "Download · 1.55 MB");
    theatre.until(&stage, "the first half", |_, cx| offline::tutors(cx)[0].1.downloaded_bytes == 700_000);
    theatre.studio.photograph_both(&stage, "settings-offline-narrow");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, ..Choices::default() });
    theatre.studio.photograph(&stage, "settings-offline-larger");
    theatre.studio.click(&stage, "Pause download");
    wait_for(&mut theatre, &stage, "Resume download");
    theatre.studio.photograph(&stage, "settings-offline-paused");
}
