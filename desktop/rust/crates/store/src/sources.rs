//! Everything a learner has already that a course can be made of.

use keating_contracts::{
    course::{
        assemble::{ArtifactSource, PlanSource},
        gather,
    },
    learning::cards::Deck,
    openui::LocalClock,
    session::SessionSummary,
    text,
};
use keating_core::failure::Result;

use crate::{Store, join_all};

/// The learner's plans, decks and saved work, the newest of each first.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sources {
    pub plans: Vec<PlanSource>,
    pub decks: Vec<Deck>,
    pub artifacts: Vec<ArtifactSource>,
}

const PLANS: &str = "lesson-plans";

impl Store {
    /// Gathers what a course can take. `local` reads the times that a tutor wrote as the learner's own.
    pub async fn sources(&self, local: LocalClock) -> Result<Sources> {
        let learning = self.learning();
        let mut plans: Vec<_> = self.plans(local).await?.iter().filter_map(gather::lesson_plan).collect();
        let mut artifacts = self.shown_in_lessons().await?;
        for kind in gather::KINDS {
            let records = learning.all(kind).await?;
            if kind == PLANS {
                let mut saved: Vec<_> =
                    records.iter().filter(|plan| plan["metadata"]["type"] != "quiz").map(gather::saved_plan).collect();
                saved.sort_by(|left, right| text::compare(&right.last_modified, &left.last_modified));
                plans.extend(saved);
            }
            artifacts.extend(records.iter().filter_map(|record| gather::saved_work(kind, record)));
        }
        artifacts.sort_by_key(|work| std::cmp::Reverse(work.created_at));
        let mut decks = learning.decks().await?;
        decks.sort_by_key(|deck| std::cmp::Reverse(deck.updated_at));
        Ok(Sources { plans, decks, artifacts })
    }

    /// The quizzes, activities and pictures of every lesson.
    async fn shown_in_lessons(&self) -> Result<Vec<ArtifactSource>> {
        // A lesson can be long, so it is read only when there can be something in it.
        let mut lessons: Vec<SessionSummary> = self.sessions().summaries().await?;
        lessons.retain(|lesson| !lesson.is_hidden() && gather::is_worth_reading(lesson.search_text()));
        lessons.sort_by(|left, right| text::compare(right.last_modified(), left.last_modified()));
        let reading = lessons.iter().map(|lesson| self.sessions().read(lesson.id())).collect();
        let mut found = Vec::new();
        for lesson in join_all(reading).await {
            let Some(lesson) = lesson? else { continue };
            let modified = keating_contracts::time::parse(lesson.last_modified()).unwrap_or_default();
            found.extend(gather::of_lesson(lesson.id(), lesson.title(), modified, lesson.messages()));
        }
        Ok(found)
    }
}
