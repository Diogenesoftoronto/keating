//! A learner stops the tutor.

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_contracts::message::Message;
use keating_frame::{Place, Screen, stage::Theatre};
use keating_screen_lesson::SCREEN;
use keating_tutor::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
};

static SCREENS: [Screen; 1] = [SCREEN];

const HALF_A_QUIZ: &str = "Try it yourself.\n\n```openui id=tides\nroot = Quiz(\"tides\", \"Two bulges\", [";

/// Begins with an activity, and then thinks for ever. Counts how often it was asked.
struct Slow(Arc<AtomicUsize>);

impl Answers for Slow {
    fn answer<'a>(&'a self, _: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        self.0.fetch_add(1, Ordering::Relaxed);
        live.changed(Change::TextStarted(0));
        live.changed(Change::Text(0, HALF_A_QUIZ.to_owned()));
        Box::pin(std::future::pending())
    }
}

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

/// The tutor is asked by itself to write a broken activity again. This one is not broken, it was stopped.
#[test]
fn an_activity_that_the_learner_stopped_is_not_asked_for_again() {
    let asked = Arc::new(AtomicUsize::new(0));
    let mut theatre = Theatre::new(Slow(asked.clone()), &SCREENS);
    theatre.connect();
    let stage = theatre.open(Place::at("lesson"), size(px(1200.0), px(860.0)));
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Quiz me on the tides");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the beginning of the answer", |_, _| asked.load(Ordering::Relaxed) == 1);
    theatre.until(&stage, "a way to stop it", |window, _| has(window, "Stop the answer"));
    theatre.studio.click(&stage, "Stop the answer");
    theatre.until(&stage, "the end of it", |window, _| has(window, "Try again"));
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(10));
        assert!(theatre.studio.has(&stage, "Try again"), "the tutor goes on");
    }
    assert_eq!(asked.load(Ordering::Relaxed), 1);
}
