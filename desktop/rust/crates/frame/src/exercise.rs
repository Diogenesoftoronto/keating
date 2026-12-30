//! An activity of a lesson with the learner's work in it.
//!
//! What the learner does is saved first, then it counts as done, and then the
//! tutor hears of it. When the app ends in between, the rest happens the next
//! time the lesson is opened.

use std::collections::{HashSet, VecDeque};

use gpui::{Context, EventEmitter, SharedString, WeakEntity};
use keating_contracts::{
    activity::{Deed, Work, message},
    openui::Activity,
    question::Grade,
};

use crate::{ActiveKeating as _, Lesson, sentence, work};

const NOT_SAVED: &str = "This could not be saved. Your work is still here. Try it again.";
const NOT_READ: &str = "Your work in this activity could not be read.";

pub struct Exercise {
    activity: Activity,
    lesson: WeakEntity<Lesson>,
    session: String,
    /// Nothing until it is read.
    work: Option<Work>,
    /// The tutor's grades, each with the name of the quiz that it belongs to.
    grades: Vec<(String, Grade)>,
    /// Why the work could not be read.
    trouble: Option<SharedString>,
    /// What happened while something before it was being saved.
    next: VecDeque<Step>,
    is_saving: bool,
    /// What the lesson was told in this run.
    told: HashSet<String>,
}

enum Step {
    /// The learner did something with a part. The sentence says it to the tutor.
    Deed { node: String, deed: Box<Deed>, sentence: String },
    /// The tutor's lesson has it, and is saved with it.
    Heard(String),
    /// Somebody else changed what is kept, such as the tutor a plan.
    ReadAgain,
}

pub enum ExerciseEvent {
    /// There is more work than before, or a grade for it.
    Changed,
    /// The last deed was not kept. Why, for the learner.
    Refused(SharedString),
}

impl EventEmitter<ExerciseEvent> for Exercise {}

impl Exercise {
    pub(crate) fn new(activity: Activity, session: &str, lesson: WeakEntity<Lesson>, cx: &mut Context<Self>) -> Self {
        let mut exercise = Self {
            activity,
            lesson,
            session: session.to_owned(),
            work: None,
            grades: Vec::new(),
            trouble: None,
            next: VecDeque::new(),
            is_saving: false,
            told: HashSet::new(),
        };
        exercise.open(cx);
        exercise
    }

    /// What the tutor wrote.
    pub fn activity(&self) -> &Activity {
        &self.activity
    }

    /// The lesson that it stands in.
    pub fn session(&self) -> &str {
        &self.session
    }

    /// What the learner did. Nothing until it is read.
    pub fn work(&self) -> Option<&Work> {
        self.work.as_ref()
    }

    pub fn grades(&self) -> &[(String, Grade)] {
        &self.grades
    }

    /// Why the learner's work could not be read.
    pub fn trouble(&self) -> Option<&SharedString> {
        self.trouble.as_ref()
    }

    /// Reads the learner's work. Also a second try after it could not be read.
    pub fn open(&mut self, cx: &mut Context<Self>) {
        self.trouble = None;
        let (store, activity) = (cx.keating().store.clone(), self.activity.clone());
        let reading = work(
            async move {
                let found = store.activities().open(&activity).await?;
                let mut lost = Vec::new();
                for (delivery, receipt) in found.iter().flat_map(Work::waiting) {
                    // The Electron app can have ended between a deed and what it leaves in the learner's records.
                    let source = delivery.document();
                    let taken = match &source {
                        Some(source) => {
                            let session = Some(delivery.session_id());
                            store.learning().take(source, receipt, None, session).await.is_ok()
                        }
                        None => false,
                    };
                    if !taken {
                        lost.push(delivery.id().to_owned());
                    }
                }
                Ok((found, lost))
            },
            cx,
        );
        cx.spawn(async move |this, cx| {
            let read = reading.await;
            this.update(cx, |exercise, cx| {
                match read {
                    Ok((work, lost)) => {
                        exercise.work = work;
                        // What left no record is not told either, so that both can be made up for together.
                        exercise.told.extend(lost);
                        exercise.tell(cx);
                        exercise.go_on(cx);
                    }
                    Err(failure) => exercise.trouble = Some(sentence(failure, NOT_READ)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// The learner did something with a part of the activity.
    pub fn act(&mut self, node: String, deed: Deed, sentence: String, cx: &mut Context<Self>) {
        self.next.push_back(Step::Deed { node, deed: Box::new(deed), sentence });
        self.go_on(cx);
    }

    /// The lesson is saved with this deed in it, so the tutor need not hear of it again.
    pub(crate) fn was_heard(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.work.iter().flat_map(Work::waiting).any(|(delivery, _)| delivery.id() == id) {
            self.next.push_back(Step::Heard(id.to_owned()));
            self.go_on(cx);
        }
    }

    /// Shows what is kept now, after everything that the learner did before.
    pub(crate) fn read_again(&mut self, cx: &mut Context<Self>) {
        self.next.push_back(Step::ReadAgain);
        self.go_on(cx);
    }

    pub(crate) fn grade(&mut self, quiz: &str, grades: &[Grade], cx: &mut Context<Self>) {
        self.grades.extend(grades.iter().map(|grade| (quiz.to_owned(), grade.clone())));
        cx.emit(ExerciseEvent::Changed);
    }

    /// Takes the next step, once the one before is saved.
    fn go_on(&mut self, cx: &mut Context<Self>) {
        if self.is_saving {
            return;
        }
        let Some(before) = self.work.clone() else { return };
        let (after, saving) = match self.next.pop_front() {
            None => return,
            Some(Step::ReadAgain) => {
                let (store, activity) = (cx.keating().store.clone(), self.activity.clone());
                let reading = work(async move { store.activities().open(&activity).await }, cx);
                self.is_saving = true;
                cx.spawn(async move |this, cx| {
                    let read = reading.await;
                    this.update(cx, |exercise, cx| {
                        exercise.is_saving = false;
                        // When it cannot be read, the page stays as it is. The next deed says what is wrong.
                        if let Ok(Some(work)) = read {
                            exercise.work = Some(work);
                            cx.emit(ExerciseEvent::Changed);
                        }
                        exercise.go_on(cx);
                    })
                    .ok();
                })
                .detach();
                return;
            }
            Some(Step::Heard(id)) => {
                let Some(after) = before.delivered(&id, &keating_store::now()) else { return self.go_on(cx) };
                let saving = self.activity.is_kept().then(|| cx.keating().store.activities().keep(&after));
                // When this cannot be saved, the lesson is asked the next time and says that it has it.
                let saving = work(async move { if let Some(saving) = saving { saving.await } else { Ok(()) } }, cx);
                (after, saving)
            }
            Some(Step::Deed { node, deed, sentence }) => {
                let tutor = Some((self.session.as_str(), sentence.as_str()));
                let after = match before.after(&node, &deed, &keating_store::now(), tutor) {
                    Ok(after) => after,
                    Err(refusal) => {
                        cx.emit(ExerciseEvent::Refused(refusal.to_string().into()));
                        return self.go_on(cx);
                    }
                };
                let (store, session) = (cx.keating().store.clone(), self.session.clone());
                let (is_kept, done) = (self.activity.is_kept(), after.clone());
                let saving = work(
                    async move {
                        let receipt = done.receipts().last().expect("a deed leaves a receipt");
                        let kept = is_kept.then_some(&done);
                        store.learning().take(&before.document, receipt, kept, Some(&session)).await
                    },
                    cx,
                );
                (after, saving)
            }
        };
        self.is_saving = true;
        cx.spawn(async move |this, cx| {
            let saved = saving.await;
            this.update(cx, |exercise, cx| {
                exercise.is_saving = false;
                match saved {
                    Ok(()) => {
                        exercise.work = Some(after);
                        cx.emit(ExerciseEvent::Changed);
                        exercise.tell(cx);
                    }
                    Err(failure) => cx.emit(ExerciseEvent::Refused(sentence(failure, NOT_SAVED))),
                }
                exercise.go_on(cx);
            })
            .ok();
        })
        .detach();
    }

    /// Tells the lesson what the tutor has not heard yet.
    fn tell(&mut self, cx: &mut Context<Self>) {
        let news: Vec<_> = {
            let waiting = self.work.iter().flat_map(Work::waiting);
            let of_here = waiting.filter(|(delivery, _)| delivery.session_id() == self.session);
            let untold = of_here.filter(|(delivery, _)| !self.told.contains(delivery.id()));
            let header = &self.activity.header;
            untold
                .filter_map(|(delivery, receipt)| {
                    Some((delivery.id().to_owned(), message::about(delivery, receipt, header, false)?))
                })
                .collect()
        };
        for (id, news) in news {
            // A lesson that was closed is told the next time.
            let Ok(is_saved) = self.lesson.update(cx, |lesson, cx| lesson.take_news(&news, cx)) else { return };
            self.told.insert(id.clone());
            if is_saved {
                self.next.push_back(Step::Heard(id));
            }
        }
    }
}
