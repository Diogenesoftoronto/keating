//! The lesson behind a page. What the learner does here with a part of a lesson
//! goes the way it would go in the chat: the lesson keeps the deed, and tells
//! the tutor.

use gpui::{App, Context, Entity, EventEmitter, SharedString, Subscription, WeakEntity};
use keating_contracts::{
    activity::{Deed, Work},
    openui::State,
};
use keating_frame::{Exercise, ExerciseEvent, Lesson, LessonEvent, Lessons, Row, Shown, sentence};

const NOT_READ: &str = "The lesson that this belongs to could not be read. Go back and open this again.";

pub struct Behind {
    document: String,
    lesson: Option<Entity<Lesson>>,
    /// The activity as a part of its lesson.
    exercise: Option<Entity<Exercise>>,
    /// Why nothing can be done, or why the last deed was not kept.
    trouble: Option<SharedString>,
    _watching: Vec<Subscription>,
}

pub enum BehindEvent {
    /// A deed is kept.
    Kept,
    Refused,
    /// The tutor said something.
    Answered,
}

impl EventEmitter<BehindEvent> for Behind {}

impl Behind {
    /// `gone` says what it means for the learner when the lesson does not have the activity any more.
    pub fn new(session: &str, document: String, gone: &'static str, cx: &mut Context<Self>) -> Self {
        let opening = Lessons::open(session, None, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let opened = opening.await;
            this.update(cx, |this, cx| {
                match opened {
                    Ok(lesson) => this.take(lesson, gone, cx),
                    Err(failure) => this.trouble = Some(sentence(failure, NOT_READ)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        Self { document, lesson: None, exercise: None, trouble: None, _watching: Vec::new() }
    }

    fn take(&mut self, lesson: Option<Entity<Lesson>>, gone: &'static str, cx: &mut Context<Self>) {
        let is_it = |exercise: &Entity<Exercise>| {
            let state = &exercise.read(cx).activity().state;
            matches!(state, State::Ready(document) if document.id == self.document)
        };
        self.exercise = lesson.as_ref().and_then(|lesson| {
            let replies = lesson.read(cx).rows().iter().filter_map(|row| match row {
                Row::Reply(reply) => Some(reply.read(cx)),
                _ => None,
            });
            let mut exercises = replies.flat_map(|reply| reply.shown()).filter_map(|shown| match shown {
                Shown::Activity(exercise) => Some(exercise),
                _ => None,
            });
            exercises.find(|exercise| is_it(exercise)).cloned()
        });
        self.trouble = self.exercise.is_none().then(|| gone.into());
        if let Some(exercise) = &self.exercise {
            self._watching.push(cx.observe(exercise, |_, _, cx| cx.notify()));
            self._watching.push(cx.subscribe(exercise, |this, _, event: &ExerciseEvent, cx| {
                cx.emit(match event {
                    ExerciseEvent::Changed => BehindEvent::Kept,
                    ExerciseEvent::Refused(why) => {
                        this.trouble = Some(why.clone());
                        BehindEvent::Refused
                    }
                });
                cx.notify();
            }));
        }
        if let Some(lesson) = &lesson {
            self._watching.push(cx.observe(lesson, |_, _, cx| cx.notify()));
            self._watching.push(cx.subscribe(lesson, |_, _, event: &LessonEvent, cx| match event {
                LessonEvent::Rested => cx.emit(BehindEvent::Answered),
            }));
        }
        self.lesson = lesson;
    }

    pub fn lesson<'a>(&self, cx: &'a App) -> Option<&'a Lesson> {
        self.lesson.as_ref().map(|lesson| lesson.read(cx))
    }

    pub fn trouble(&self) -> Option<&SharedString> {
        self.trouble.as_ref()
    }

    /// What the learner did, as the lesson has it. Nothing while that is not read, and then nothing can be done.
    pub fn work<'a>(&self, cx: &'a App) -> Option<&'a Work> {
        self.exercise.as_ref()?.read(cx).work()
    }

    /// The tutor can have changed the activity since the lesson read it. What the learner does next must come after
    /// that.
    pub fn catch_up(&self, revision: u64, cx: &mut Context<Self>) {
        let is_old = self.work(cx).is_some_and(|work| work.document.revision < revision);
        if let Some(exercise) = self.exercise.as_ref().filter(|_| is_old) {
            exercise.update(cx, |exercise, cx| exercise.open(cx));
        }
    }

    pub fn act(&mut self, node: String, deed: Deed, sentence: String, cx: &mut Context<Self>) {
        self.trouble = None;
        if let Some(exercise) = &self.exercise {
            exercise.update(cx, |exercise, cx| exercise.act(node, deed, sentence, cx));
        }
        cx.notify();
    }
}
