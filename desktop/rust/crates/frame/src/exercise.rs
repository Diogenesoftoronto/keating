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

    /// The same outside a lesson, such as in a course. The work is kept, and no tutor hears of it.
    pub fn alone(activity: Activity, cx: &mut Context<Self>) -> Self {
        Self::new(activity, "", WeakEntity::new_invalid(), cx)
    }

    /// What the tutor wrote.
    pub fn activity(&self) -> &Activity {
        &self.activity
    }

    /// The lesson that it stands in. Empty outside a lesson.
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
        let Some(known) = self.work.clone() else { return };
        let Some(step) = self.next.pop_front() else { return };
        let (store, session, activity) = (cx.keating().store.clone(), self.session.clone(), self.activity.clone());
        let is_kept = activity.is_kept();
        let taking = work(
            async move {
                // The tutor can have changed a plan since it was read here. What happens now comes after that.
                let kept = if is_kept { store.activities().open(&activity).await } else { Ok(None) };
                let is_reading = matches!(step, Step::ReadAgain);
                let before = match kept {
                    Ok(Some(kept)) if is_reading || kept.document.revision > known.document.revision => kept,
                    Err(failure) if !is_reading => return Err(failure),
                    // When it cannot be read again, the page stays as it is. The next deed says what is wrong.
                    _ => known,
                };
                match step {
                    Step::ReadAgain => Ok(Ok(before)),
                    Step::Heard(id) => {
                        let Some(after) = before.delivered(&id, &keating_store::now()) else { return Ok(Ok(before)) };
                        if is_kept {
                            // When this cannot be saved, the lesson is asked the next time and says that it has it.
                            store.activities().keep(&after).await?;
                        }
                        Ok(Ok(after))
                    }
                    Step::Deed { node, deed, sentence } => {
                        let lesson = (!session.is_empty()).then_some(session.as_str());
                        let tutor = lesson.map(|session| (session, sentence.as_str()));
                        let after = match before.after(&node, &deed, &keating_store::now(), tutor) {
                            Ok(after) => after,
                            Err(refusal) => return Ok(Err(refusal.to_string())),
                        };
                        let receipt = after.receipts().last().expect("a deed leaves a receipt");
                        let kept = is_kept.then_some(&after);
                        store.learning().take(&before.document, receipt, kept, lesson).await?;
                        Ok(Ok(after))
                    }
                }
            },
            cx,
        );
        self.is_saving = true;
        cx.spawn(async move |this, cx| {
            let taken = taking.await;
            this.update(cx, |exercise, cx| {
                exercise.is_saving = false;
                match taken {
                    Ok(Ok(after)) => {
                        exercise.work = Some(after);
                        cx.emit(ExerciseEvent::Changed);
                        exercise.tell(cx);
                    }
                    Ok(Err(refusal)) => cx.emit(ExerciseEvent::Refused(refusal.into())),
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
