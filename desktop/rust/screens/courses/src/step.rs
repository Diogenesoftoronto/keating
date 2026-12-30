//! What can be done to a course. One step comes after the other.

use std::path::PathBuf;

use keating_contracts::course::{View, change::Change};
use keating_core::failure::Result;
use keating_store::courses::Courses;

/// A change, made for the course as it is when its turn comes.
type Make = Box<dyn Fn(&View) -> Option<Change>>;

pub enum Step {
    Change(Make),
    /// Copies a document or a picture into the course, or into one of its lessons.
    File {
        path: PathBuf,
        lesson: Option<String>,
    },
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
            Self::File { path, lesson } => {
                let (path, lesson) = (path.clone(), lesson.clone());
                Box::pin(async move { courses.add_file(&id, revision, &path, lesson).await })
            }
            Self::Undo => Box::pin(async move { courses.undo(&id).await }),
            Self::Redo => Box::pin(async move { courses.redo(&id).await }),
        })
    }
}
