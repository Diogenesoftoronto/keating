//! What the tutor writes down about a learner's work. The app's store does it;
//! the rules around each entry are those of `web/src/keating/storage.ts`.

use keating_contracts::question::Grade;
use keating_core::failure::Result;
use serde_json::Value;

use crate::answers::Boxed;

/// How an explanation went, in the learner's own word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Signal {
    Up,
    Down,
    Confused,
}

pub trait Notebook: Send + Sync {
    /// `recordFeedback`
    fn record_feedback<'a>(&'a self, session: &'a str, topic: &'a str, signal: Signal) -> Boxed<'a, Result<()>>;

    /// `gradeQuizSubmission`: saves the tutor's verdicts on the open answers of
    /// one submitted quiz, and gives those that reached an answer. A score that
    /// was worked out from the key is never replaced.
    fn grade_quiz<'a>(&'a self, session: &'a str, quiz: &'a str, grades: &'a [Grade]) -> Boxed<'a, Result<Vec<Grade>>>;

    /// `getQuestionChecks`: the learner's answers to questions about a topic, as they are stored.
    fn question_checks<'a>(&'a self, topic: &'a str) -> Boxed<'a, Result<Vec<Value>>>;

    /// `gradeQuestionCheck`
    fn grade_question_check<'a>(
        &'a self,
        id: &'a str,
        score: f64,
        misconception: Option<&'a str>,
    ) -> Boxed<'a, Result<()>>;
}
