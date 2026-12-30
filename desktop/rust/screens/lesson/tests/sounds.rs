//! What a learner hears in a lesson: sending, the first words, a finished answer, their own answers. Never twice, and
//! nothing when they stopped the tutor themselves.

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_contracts::message::Message;
use keating_frame::{
    Place, Screen,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_lesson::SCREEN;
use keating_sound::fake::heard;
use keating_tutor::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
};

static SCREENS: [Screen; 1] = [SCREEN];

const LESSON: &str = "One question.\n\n\
```openui lifecycle=resumable id=pull\n\
root = LearningSurface([quiz], \"Tides\", \"One question.\", \"workspace\")\n\
quiz = Quiz(\"quiz\", \"Tides\", [{id: \"q\", type: \"true_false\", level: \"recall\", question: \"The Moon pulls the water.\", \
correctAnswer: \"true\", explanation: \"And the Sun does a little.\"}], \"resumable\")\n\
```";

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn ask(theatre: &mut Theatre, words: &str) -> Stage<keating_frame::Shell> {
    theatre.connect();
    let stage = theatre.open(Place::at("lesson"), size(px(1100.0), px(900.0)));
    heard();
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, words);
    theatre.studio.press(&stage, "enter");
    stage
}

#[test]
fn an_answer_and_a_quiz_are_heard_once_each() {
    let answers = [LESSON, "Well done.", "Goodbye."];
    let mut theatre = Theatre::new(Script(answers.map(str::to_owned).to_vec()), &SCREENS);
    let stage = ask(&mut theatre, "Ask me about tides");
    theatre.until(&stage, "the question", |window, _| has(window, "The Moon pulls the water."));
    let mut cues = Vec::new();
    let mut listen = |theatre: &mut Theatre, last: &str| {
        theatre.until(&stage, last, |_, _| {
            cues.extend(heard());
            cues.iter().any(|cue| cue == last)
        });
        std::mem::take(&mut cues)
    };
    assert_eq!(listen(&mut theatre, "chat.reply.complete"), ["chat.send", "chat.reply.start", "chat.reply.complete"]);

    theatre.studio.click(&stage, "True");
    assert!(heard().is_empty(), "choosing is silent");
    theatre.studio.click(&stage, "Check");
    assert_eq!(heard(), ["quiz.correct"]);
    theatre.studio.click(&stage, "Review");
    theatre.studio.click(&stage, "Submit quiz");
    // What the quiz tells the tutor was not sent by the learner.
    let cues = listen(&mut theatre, "chat.reply.complete");
    assert_eq!(cues, ["quiz.complete", "chat.reply.start", "chat.reply.complete"]);
}

/// Says a few words, and then thinks for ever.
struct Slow;

impl Answers for Slow {
    fn answer<'a>(&'a self, _: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        live.changed(Change::TextStarted(0));
        live.changed(Change::Text(0, "Let me think".to_owned()));
        Box::pin(std::future::pending())
    }
}

#[test]
fn stopping_the_tutor_is_silent() {
    let mut theatre = Theatre::new(Slow, &SCREENS);
    let stage = ask(&mut theatre, "What are tides?");
    theatre.until(&stage, "the first words", |window, _| has(window, "Stop the answer"));
    let mut cues = Vec::new();
    theatre.until(&stage, "a sound", |_, _| {
        cues.extend(heard());
        cues.len() == 2
    });
    theatre.studio.click(&stage, "Stop the answer");
    theatre.until(&stage, "the end of it", |window, _| has(window, "Try again"));
    assert_eq!((cues, heard()), (vec!["chat.send".to_owned(), "chat.reply.start".to_owned()], Vec::new()));
}
