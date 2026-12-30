//! A lesson with a tutor on this computer. Its files, its server and its program are small ones of the test.
#![cfg(unix)]

use std::sync::Arc;

use keating_contracts::{
    message::{Message, StopReason},
    model::{Model, ThinkingLevel},
};
use keating_core::offline::fake::FakeOffline;
use keating_tutor::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
    conversation::{Conversation, Event, Setup},
    models, offline,
    prompt::{self, Surroundings},
    trouble::Kind,
};
use serde_json::Value;
use tokio::{runtime::Handle, sync::mpsc::UnboundedReceiver};

/// A provider that is asked for everything else.
struct Hosted;

impl Answers for Hosted {
    fn answer<'a>(&'a self, step: Step, _: &'a mut dyn Live) -> Boxed<'a, Message> {
        Box::pin(async move {
            let mut answer = Message::answer(&step.model, 1);
            let text = format!("Hosted, with {} tools.", if step.tools.is_empty() { "no" } else { "its" });
            Change::TextStarted(0).apply(&mut answer);
            Change::Text(0, text).apply(&mut answer);
            answer.set("stopReason", "stop");
            answer
        })
    }
}

/// Waits until the tutor rests, and gives its last answer and what went wrong with it.
async fn rest(lesson: &Conversation, events: &mut UnboundedReceiver<Event>) -> (String, Option<Kind>) {
    loop {
        if let Event::Resting(trouble) = events.recv().await.expect("the lesson goes on") {
            let said = lesson.to_save().last().unwrap().texts().collect();
            return (said, trouble.map(|trouble| trouble.kind));
        }
    }
}

#[tokio::test]
async fn a_learner_learns_with_a_tutor_on_their_computer() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    store.settings().set_text("keating:learner-profile", "I sail.").await.unwrap();
    let fake = FakeOffline::start("The Moon pulls the near side more.").await.unwrap();
    let computer = fake.open();
    let answers: Arc<dyn Answers> = Arc::new(offline::WithOffline::new(computer.clone(), Arc::new(Hosted)));

    let tutors = offline::on_this_computer(&computer).await;
    let names: Vec<_> = tutors.iter().map(|(model, _)| model.name()).collect();
    assert_eq!(names, ["MiniCPM5 2B (Offline)", "Gemma 4 E4B (Offline)", "Bonsai 2 27B (Offline)"]);
    let model = tutors[0].0.clone();
    assert_eq!(models::find(&format!("{}/{}", offline::ID, model.id())), Some(model.clone()));

    let lesson = Conversation::new(Setup {
        runtime: Handle::current(),
        session: "lesson".to_owned(),
        messages: Vec::new(),
        model: model.clone(),
        thinking: ThinkingLevel::Off,
        answers,
        desk: prompt::desk(store, "lesson", Surroundings::default()),
    });
    let (_, mut events) = lesson.watch();
    lesson.send(Message::typed("Why are there two tides a day?", 1));
    // Nothing is lost while the tutor is not here yet.
    assert_eq!(rest(&lesson, &mut events).await, (String::new(), Some(Kind::Download)));
    computer.download(model.id()).await.unwrap();
    assert!(lesson.retry());
    assert_eq!(rest(&lesson, &mut events).await, ("The Moon pulls the near side more.".into(), None));

    let asked = fake.asked();
    let lines: Vec<Value> = asked.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let system = lines[0].as_str().unwrap();
    assert!(system.starts_with(prompt::PERSONA) && system.contains("I sail."), "{system}");
    assert!(system.len() < 5_000, "{} bytes", system.len());
    assert_eq!(lines[1], Value::Array(Vec::new()));
    assert_eq!(lines[2]["content"][0]["text"], "Why are there two tides a day?");

    // Another model takes over in the middle, with its tools, and hands back.
    let hosted = models::of("anthropic")[0].clone();
    lesson.choose(hosted, ThinkingLevel::Off);
    lesson.send(Message::typed("And on the other side?", 2));
    assert_eq!(rest(&lesson, &mut events).await, ("Hosted, with its tools.".into(), None));
    lesson.choose(model, ThinkingLevel::Off);
    lesson.send(Message::typed("Thanks.", 3));
    assert_eq!(rest(&lesson, &mut events).await.1, None);
    assert!(fake.asked().contains("Hosted, with its tools."));
    computer.stop().await;
}

#[tokio::test]
async fn an_answer_arrives_as_it_is_told_and_says_what_went_wrong() {
    struct Heard(Vec<Change>);
    impl Live for Heard {
        fn changed(&mut self, change: Change) {
            self.0.push(change);
        }
    }
    let fake = FakeOffline::start("Yes.").await.unwrap();
    let computer = fake.open();
    let model: Model = offline::models()[0].clone();
    computer.download(model.id()).await.unwrap();
    let answers = offline::WithOffline::new(computer, Arc::new(Hosted));
    let step = Step {
        model: model.clone(),
        system: String::new(),
        messages: vec![Message::typed("Is it so?", 1)],
        tools: Vec::new(),
        thinking: ThinkingLevel::Off,
        max_tokens: Some(32),
        temperature: Some(0.2),
        session: String::new(),
    };
    let mut heard = Heard(Vec::new());
    let answer = answers.answer(step.clone(), &mut heard).await;
    assert_eq!(answer.stop_reason(), Some(StopReason::Stop));
    let mut told = Message::answer(&model, answer.timestamp().unwrap());
    heard.0.iter().for_each(|change| change.apply(&mut told));
    assert_eq!(told.get("content"), answer.get("content"));

    fake.runs("exit 3").unwrap();
    let answer = answers.answer(step, &mut ()).await;
    assert_eq!(answer.stop_reason(), Some(StopReason::Error));
    let trouble = keating_tutor::trouble::Trouble::of_answer(&answer).unwrap();
    assert!(trouble.description.contains("Check available memory.") && !trouble.may_pass, "{trouble:?}");
}
