//! A learner without a key and without an account learns with a tutor that runs on their computer.
#![cfg(unix)]

use std::{process::Command, sync::Arc};

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_core::offline::fake::FakeOffline;
use keating_frame::{
    ActiveKeating as _, Place, Screen, Services, Shell, offline,
    stage::{Script, Theatre, last_answer},
};
use keating_kit::studio::Stage;
use keating_screen_lesson::SCREEN;
use keating_tutor::fake::{FakeNotOrganic, Reply};
use tokio::runtime::Runtime;

static SCREENS: [Screen; 1] = [SCREEN];

const QUESTION: &str = "Why are there two tides a day?";
const ANSWER: &str = "The Moon pulls the near side more.";

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn wait_for(theatre: &mut Theatre, stage: &Stage<Shell>, label: &'static str) {
    theatre.until(stage, label, move |window, _| has(window, label));
}

fn ask(theatre: &mut Theatre, stage: &Stage<Shell>, question: &str) {
    theatre.studio.click(stage, "Message Keating");
    theatre.studio.write(stage, question);
    theatre.studio.press(stage, "enter");
}

#[test]
fn a_learner_downloads_a_tutor_and_learns_with_it() {
    let runtime = Runtime::new().unwrap();
    let fake = runtime.block_on(FakeOffline::start(ANSWER)).unwrap();
    let account = runtime.block_on(FakeNotOrganic::start(Vec::<Reply>::new())).unwrap();
    let place = account.place();
    let services = |store: &_| Services::at(place, store).unwrap().with_offline(fake.open());
    let mut theatre = Theatre::with(services, &SCREENS);
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));

    wait_for(&mut theatre, &stage, "Use an offline tutor");
    theatre.studio.photograph_both(&stage, "offline-1-doors");
    // The learner has written already when they see that somebody has to answer.
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, QUESTION);
    theatre.studio.click(&stage, "Use an offline tutor");
    theatre.studio.photograph_both(&stage, "offline-2-behind-the-door");

    fake.send_only(620_000);
    theatre.studio.click(&stage, "Download · 1.55 MB");
    wait_for(&mut theatre, &stage, "620 KB of 1.55 MB");
    theatre.studio.photograph_both(&stage, "offline-3-download");
    // A question that comes too early waits in its field, and does not disturb the download.
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.press(&stage, "enter");
    theatre.studio.click(&stage, "Pause download");
    wait_for(&mut theatre, &stage, "Resume download");
    theatre.studio.photograph_both(&stage, "offline-4-paused");

    fake.send_only(usize::MAX);
    theatre.studio.click(&stage, "Resume download");
    theatre.until(&stage, "the card to go", |window, _| !has(window, "Use an offline tutor"));
    assert_eq!(fake.downloads().iter().map(|(_, from)| *from).collect::<Vec<_>>(), [0, 620_000]);
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the answer", |_, cx| last_answer(cx) == ANSWER);
    assert!(fake.asked().contains(QUESTION));
    theatre.studio.click(&stage, "MiniCPM5 2B (Offline)");
    theatre.studio.photograph_both(&stage, "offline-5-models");
    theatre.studio.press(&stage, "escape");

    // The learner stops the next answer, and its program ends.
    fake.runs(r#"echo $$ > "$dir/program"; exec sleep 60"#).unwrap();
    ask(&mut theatre, &stage, "And on the other side?");
    let program = fake.folder().join("program");
    theatre.until(&stage, "the program", |_, _| program.exists());
    theatre.studio.click(&stage, "Stop the answer");
    wait_for(&mut theatre, &stage, "Try again");
    let program = std::fs::read_to_string(program).unwrap();
    theatre.until(&stage, "the end of the program", |_, _| {
        !Command::new("kill").args(["-0", program.trim()]).output().unwrap().status.success()
    });
}

#[test]
fn a_tutor_that_is_gone_can_be_downloaded_from_its_lesson() {
    let runtime = Runtime::new().unwrap();
    let fake = runtime.block_on(FakeOffline::start(ANSWER)).unwrap();
    let services = |answers: Vec<String>| Services::only(Arc::new(Script(answers))).with_offline(fake.open());
    let mut theatre = Theatre::with(|_| services(vec!["Hello from far away.".to_owned()]), &SCREENS);
    theatre.connect();
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));

    // Somebody else can answer, and the learner chooses a tutor for their computer in the menu.
    theatre.until(&stage, "the models", |_, cx| offline::is_known(cx));
    let model = theatre.studio.act(&stage, |_, cx| keating_frame::models::chosen(cx).unwrap().0);
    theatre.studio.click(&stage, model.name());
    theatre.studio.scroll(&stage, model.name(), px(2000.0));
    theatre.studio.click(&stage, "Gemma 4 E4B (Offline)");
    wait_for(&mut theatre, &stage, "Download · 3.66 MB");
    theatre.studio.photograph_both(&stage, "offline-6-chosen-in-the-menu");
    theatre.studio.click(&stage, "Download · 3.66 MB");
    // It is used as soon as it is there.
    wait_for(&mut theatre, &stage, "Gemma 4 E4B (Offline)");
    ask(&mut theatre, &stage, QUESTION);
    theatre.until(&stage, "the answer", |_, cx| last_answer(cx) == ANSWER);

    // They removed it, and come back to the lesson.
    let id = theatre.studio.act(&stage, |_, cx| cx.keating().store.sessions().list().borrow()[0].id().to_owned());
    let removing = theatre.studio.act(&stage, |_, cx| {
        let gemma = offline::tutors(cx)[1].0.id().to_owned();
        offline::remove(&gemma, cx)
    });
    theatre.finish(removing).unwrap();
    drop(stage);
    let mut theatre = theatre.restart_with(|_| services(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("lesson", id), size(px(1200.0), px(860.0)));
    wait_for(&mut theatre, &stage, "Gemma 4 E4B (Offline)");
    ask(&mut theatre, &stage, "And on the other side?");
    wait_for(&mut theatre, &stage, "Download it");
    theatre.studio.photograph_both(&stage, "offline-7-gone");
    theatre.studio.click(&stage, "Download it");
    theatre.studio.click(&stage, "Download · 3.66 MB");
    // Then the question is answered that was asked before.
    theatre.until(&stage, "the answer", |_, cx| last_answer(cx) == ANSWER);
    assert!(fake.asked().contains("And on the other side?"));
}
