//! What can be done to a course. One step comes after the other.

use keating_contracts::course::{View, change::Change};
use keating_core::failure::Result;
use keating_store::courses::Courses;

/// A change, made for the course as it is when its turn comes.
type Make = Box<dyn Fn(&View) -> Option<Change>>;

pub enum Step {
    Change(Make),
    Undo,
    Redo,
}

type Going = std::pin::Pin<Box<dyn Future<Output = Result<View>> + Send>>;

impl Step {
    /// Nothing when there is nothing left to change.
    pub fn go(&self, courses: Courses, view: &View) -> Option<Going> {
        let (id, revision) = (view.course.id.clone(), view.course.revision);
        Some(match self {
            Self::Change(make) => {
                let change = make(view)?;
                Box::pin(async move { courses.change(&id, revision, change).await })
            }
            Self::Undo => Box::pin(async move { courses.undo(&id).await }),
            Self::Redo => Box::pin(async move { courses.redo(&id).await }),
        })
    }
}
