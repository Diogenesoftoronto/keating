//! A lesson that is open: the conversation with the tutor, what there is to see
//! of it, and that it is saved.

use std::{sync::Arc, time::Duration};

use gpui::{App, AppContext as _, AsyncApp, Context, Entity, EventEmitter, SharedString, Task, WeakEntity};
use keating_contracts::{
    message::{Message, Role},
    model::{Model, ThinkingLevel},
    session::Session,
};
use keating_core::failure::{Failure, Result};
use keating_tutor::{
    conversation::{Conversation, Desk, Event, Setup},
    trouble::Trouble,
};

use crate::{ActiveKeating as _, Reply, work};

/// What stands in the lesson, from top to bottom.
pub enum Row {
    /// What the learner wrote.
    Learner(Message),
    Reply(Entity<Reply>),
}

/// What the tutor is doing.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Mood {
    #[default]
    Resting,
    Working,
    /// The provider could not answer now, and is asked again after the pause.
    Waiting(Trouble, Duration),
}

pub struct Lesson {
    session: Session,
    conversation: Conversation,
    rows: Vec<Row>,
    /// How many messages there are, with those that are no rows.
    count: usize,
    mood: Mood,
    /// Why the last answer is not whole.
    trouble: Option<Trouble>,
    /// Why the lesson is not saved, for the learner.
    not_saved: Option<SharedString>,
    _hearing: Task<()>,
}

/// Something in the lesson changed that others may care about.
pub enum LessonEvent {
    /// The tutor is done with its answer.
    Rested,
}

impl EventEmitter<LessonEvent> for Lesson {}

impl Lesson {
    /// Goes on with a saved session, or begins with an empty one.
    pub fn new(
        session: Session,
        model: Model,
        thinking: ThinkingLevel,
        desk: Arc<dyn Desk>,
        cx: &mut Context<Self>,
    ) -> Self {
        let keating = cx.keating();
        let conversation = Conversation::new(Setup {
            runtime: keating.runtime.clone(),
            session: session.id().to_owned(),
            messages: session.messages().to_vec(),
            model,
            thinking,
            answers: keating.answers.clone(),
            desk,
        });
        let (messages, mut events) = conversation.watch();
        let hearing = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while let Some(event) = events.recv().await {
                if this.update(cx, |lesson, cx| lesson.hear(event, cx)).is_err() {
                    return;
                }
            }
        });
        let mut lesson = Self {
            session,
            conversation,
            rows: Vec::new(),
            count: 0,
            mood: Mood::Resting,
            trouble: messages.last().and_then(Trouble::of_answer),
            not_saved: None,
            _hearing: hearing,
        };
        for message in messages {
            lesson.add(message, false, cx);
        }
        lesson
    }

    pub fn id(&self) -> &str {
        self.session.id()
    }

    pub fn title(&self) -> &str {
        self.session.title()
    }

    pub fn session(&self) -> &Session {
        &self.session
    }

    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    pub fn mood(&self) -> &Mood {
        &self.mood
    }

    pub fn is_busy(&self) -> bool {
        self.mood != Mood::Resting
    }

    pub fn trouble(&self) -> Option<&Trouble> {
        self.trouble.as_ref()
    }

    pub fn not_saved(&self) -> Option<&SharedString> {
        self.not_saved.as_ref()
    }

    pub fn model(&self) -> (Model, ThinkingLevel) {
        self.conversation.model()
    }

    /// The next step is made with this model.
    pub fn choose(&mut self, model: Model, thinking: ThinkingLevel, cx: &mut Context<Self>) {
        self.conversation.choose(model, thinking);
        cx.notify();
    }

    pub fn send(&mut self, message: Message, cx: &mut Context<Self>) {
        self.trouble = None;
        self.conversation.send(message);
        cx.notify();
    }

    pub fn ask(&mut self, words: &str, cx: &mut Context<Self>) {
        self.send(Message::typed(words, crate::clock::now()), cx);
    }

    /// Asks again after an answer that broke off.
    pub fn retry(&mut self, cx: &mut Context<Self>) {
        if self.conversation.retry() {
            self.trouble = None;
            cx.notify();
        }
    }

    /// Stops the tutor. Gives back what the learner had sent in the meantime, so that it is not lost.
    pub fn stop(&mut self) -> Vec<Message> {
        self.conversation.stop()
    }

    fn hear(&mut self, event: Event, cx: &mut Context<Self>) {
        match event {
            Event::Working => self.mood = Mood::Working,
            Event::Waiting(trouble, pause) => self.mood = Mood::Waiting(trouble, pause),
            Event::Added(message) => {
                self.add(message, false, cx);
                self.save(cx);
            }
            Event::Answering(message) => {
                self.mood = Mood::Working;
                self.add(message, true, cx);
            }
            Event::Changed(change) => {
                self.mood = Mood::Working;
                if let Some(Row::Reply(reply)) = self.rows.last() {
                    reply.update(cx, |reply, cx| reply.change(&change, cx));
                }
            }
            Event::Answered(message) => {
                match self.rows.last() {
                    Some(Row::Reply(reply)) if reply.read(cx).is_arriving() => {
                        reply.update(cx, |reply, cx| reply.finish(message, cx));
                    }
                    _ => self.add(message, false, cx),
                }
                self.save(cx);
            }
            // What it gives back is added as a message.
            Event::ToolStarted { .. } => return,
            Event::Rewound(count) => self.rewind(count, cx),
            Event::Resting(trouble) => {
                (self.mood, self.trouble) = (Mood::Resting, trouble);
                self.save(cx);
                cx.emit(LessonEvent::Rested);
            }
        }
        cx.notify();
    }

    fn add(&mut self, message: Message, is_arriving: bool, cx: &mut Context<Self>) {
        let index = self.count;
        self.count += 1;
        match message.role() {
            Role::User => self.rows.push(Row::Learner(message)),
            Role::Assistant => {
                let session = self.session.id().to_owned();
                self.rows.push(Row::Reply(cx.new(|cx| Reply::new(message, &session, index, is_arriving, cx))));
            }
            // It belongs to the answer that asked for it, which is mostly the last one.
            Role::ToolResult => {
                for row in self.rows.iter().rev() {
                    let Row::Reply(reply) = row else { continue };
                    if reply.update(cx, |reply, cx| reply.take_result(&message, cx)) {
                        break;
                    }
                }
            }
            Role::Other => {}
        }
    }

    /// Forgets everything behind the first messages, because the learner asks for another answer.
    fn rewind(&mut self, count: usize, cx: &mut Context<Self>) {
        let (messages, _) = self.conversation.watch();
        (self.count, self.rows) = (0, Vec::new());
        for message in messages.into_iter().take(count) {
            self.add(message, false, cx);
        }
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let (model, thinking) = self.conversation.model();
        self.session.update(self.conversation.to_save(), &model, thinking, &keating_store::now());
        let store = cx.keating().store.clone();
        let saving = store.sessions().save(self.session.clone());
        cx.spawn(async move |this, cx| {
            let failure = saving.await.err();
            this.update(cx, |lesson, cx| {
                lesson.not_saved = failure
                    .map(|failure| sentence(failure, "This lesson could not be saved. Your words are still here."));
                cx.notify();
            })
            .ok();
        })
        .detach();
    }
}

/// The lessons that are open. One in which the tutor still works stays open while the learner looks at something else.
#[derive(Default)]
pub struct Lessons {
    open: Vec<Entity<Lesson>>,
}

impl Lessons {
    /// Opens a saved lesson, or gives back the one that is open already. Nothing when it does not exist any more.
    pub fn open(id: &str, cx: &mut App) -> Task<Result<Option<Entity<Lesson>>>> {
        let lessons = cx.keating().lessons.clone();
        if let Some(lesson) = lessons.read(cx).open.iter().find(|lesson| lesson.read(cx).id() == id) {
            return Task::ready(Ok(Some(lesson.clone())));
        }
        let (store, id) = (cx.keating().store.clone(), id.to_owned());
        let reading = work(async move { store.sessions().get(&id).await }, cx);
        cx.spawn(async move |cx: &mut AsyncApp| {
            let Some(session) = reading.await? else { return Ok(None) };
            Ok(Some(cx.update(|cx| {
                let model = session.model().or_else(|| crate::models::chosen(cx).map(|(model, _)| model));
                let thinking = session.thinking_level();
                let desk = crate::models::desk(cx);
                let model = model.unwrap_or_else(|| Model::new(Default::default()));
                let lesson = cx.new(|cx| Lesson::new(session, model, thinking, desk, cx));
                Self::keep(lesson.clone(), cx);
                lesson
            })))
        })
    }

    /// Begins a new lesson. It is saved with the first message.
    pub fn begin(model: Model, thinking: ThinkingLevel, cx: &mut App) -> Entity<Lesson> {
        let session = Session::new(&keating_store::new_id(), &keating_store::now(), &model, thinking);
        let desk = crate::models::desk(cx);
        let lesson = cx.new(|cx| Lesson::new(session, model, thinking, desk, cx));
        Self::keep(lesson.clone(), cx);
        lesson
    }

    /// Keeps this lesson, and those in which the tutor is still at work.
    fn keep(lesson: Entity<Lesson>, cx: &mut App) {
        cx.keating().lessons.clone().update(cx, |lessons, cx| {
            lessons.open.retain(|lesson| lesson.read(cx).is_busy());
            lessons.open.push(lesson);
        });
    }
}

/// A failure in the words of the learner, for a screen.
pub fn sentence(failure: Failure, general: &'static str) -> SharedString {
    failure.for_learner(general).into_owned().into()
}
