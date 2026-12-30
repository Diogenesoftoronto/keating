//! What fits into a course. The limits are those of the schemas in `web/src/courses/contracts.ts`: what goes past them
//! here could not be opened by the web app afterwards.

use super::{Artifact, Assignment, Card, Course, Exercise, Lesson, Material, Module, change::Change, is_id};
use crate::{
    learning::anki::thousands,
    text::{length, trim},
    time,
};

type Checked = Result<(), String>;

const TITLE: usize = 240;
const DETAILS: usize = 2_000;
const LONG: usize = 120_000;
pub(crate) const MAX_ARTIFACT: usize = 8_000_000;
const MAX_FILE: u64 = 25 * 1024 * 1024;
const KINDS: [&str; 13] = [
    "quiz",
    "openui",
    "lesson-plan",
    "lesson-map",
    "animation",
    "verification",
    "benchmark",
    "evolution",
    "prompt-evolution",
    "image",
    "infographic",
    "document",
    "other",
];
const FORMATS: [&str; 8] = ["markdown", "mermaid", "quiz", "openui", "animation", "image", "json", "text"];

fn when(is_wrong: bool, sentence: impl FnOnce() -> String) -> Checked {
    if is_wrong { Err(sentence()) } else { Ok(()) }
}

fn at_most(what: &str, text: &str, limit: usize) -> Checked {
    when(length(text) > limit, || format!("{what} can have at most {} letters.", thousands(limit)))
}

/// A text that may be empty, without the space around it.
fn tidy(what: &str, text: &mut String, limit: usize) -> Checked {
    *text = trim(text).to_owned();
    at_most(what, text, limit)
}

fn filled(what: &str, text: &mut String, limit: usize) -> Checked {
    tidy(what, text, limit)?;
    when(text.is_empty(), || format!("{what} is empty."))
}

fn maybe(what: &str, text: &mut Option<String>, limit: usize) -> Checked {
    text.as_mut().map_or(Ok(()), |text| tidy(what, text, limit))
}

fn lines(what: &str, lines: &mut [String], count: usize, limit: usize) -> Checked {
    few(what, lines.len(), count)?;
    lines.iter_mut().try_for_each(|line| filled(&format!("A line of {what}"), line, limit))
}

fn few(what: &str, count: usize, limit: usize) -> Checked {
    when(count > limit, || format!("There can be at most {} {what}.", thousands(limit)))
}

pub(crate) fn id(id: &str) -> Checked {
    when(!is_id(id), || "A part of this course has a name that Keating cannot use.".to_owned())
}

fn maybe_id(name: &Option<String>) -> Checked {
    name.as_deref().map_or(Ok(()), id)
}

fn moment(what: &str, moment: &Option<String>) -> Checked {
    let is_wrong = moment.as_deref().is_some_and(|moment| time::parse(moment).is_none());
    when(is_wrong, || format!("{what} is not a date."))
}

fn one_of(value: &str, known: &[&str]) -> Checked {
    when(!known.contains(&value), || format!("This version of Keating does not know \"{value}\"."))
}

fn exercise(exercise: &mut Exercise) -> Checked {
    id(&exercise.id)?;
    filled("The question", &mut exercise.prompt, 30_000)?;
    maybe("The hint for the answer", &mut exercise.placeholder, TITLE)?;
    lines("the rubric", &mut exercise.rubric, 12, 1_000)
}

pub(crate) fn lesson(lesson: &mut Lesson) -> Checked {
    id(&lesson.id)?;
    filled("The title of the lesson", &mut lesson.title, TITLE)?;
    tidy("The summary of the lesson", &mut lesson.summary, DETAILS)?;
    let is_wrong = lesson.estimated_minutes.is_some_and(|minutes| !(1..=1_440).contains(&minutes));
    when(is_wrong, || "A lesson takes between 1 and 1,440 minutes.".to_owned())?;
    lines("objectives", &mut lesson.objectives, 16, 1_000)?;
    at_most("The reading", &lesson.reading, LONG)?;
    lesson.exercise.as_mut().map_or(Ok(()), exercise)?;
    few("sources in one lesson", lesson.material_ids.len(), 64)?;
    few("cards in one lesson", lesson.card_ids.len(), 500)?;
    lesson.material_ids.iter().chain(&lesson.card_ids).try_for_each(|name| id(name))
}

pub(crate) fn module(module: &mut Module) -> Checked {
    id(&module.id)?;
    filled("The title of the module", &mut module.title, TITLE)?;
    tidy("The description of the module", &mut module.description, DETAILS)?;
    few("lessons in one module", module.lessons.len(), 64)?;
    module.lessons.iter_mut().try_for_each(lesson)
}

pub(crate) fn card(card: &mut Card) -> Checked {
    id(&card.id)?;
    filled("The front of the card", &mut card.front, 10_000)?;
    filled("The back of the card", &mut card.back, 20_000)?;
    lines("tags", &mut card.tags, 24, 64)?;
    maybe_id(&card.lesson_id)
}

pub(crate) fn artifact(artifact: &mut Artifact) -> Checked {
    id(&artifact.id)?;
    one_of(&artifact.kind, &KINDS)?;
    one_of(&artifact.format, &FORMATS)?;
    filled("The title of the artifact", &mut artifact.title, TITLE)?;
    maybe("The description of the artifact", &mut artifact.description, DETAILS)?;
    at_most("An artifact", &artifact.content, MAX_ARTIFACT)?;
    maybe_id(&artifact.lesson_id)?;
    for source in [&mut artifact.source_id, &mut artifact.source_session_id].into_iter().flatten() {
        filled("The source of the artifact", source, 256)?;
    }
    Ok(())
}

pub(crate) fn assignment(assignment: &mut Assignment) -> Checked {
    id(&assignment.id)?;
    filled("The title of the assignment", &mut assignment.title, TITLE)?;
    filled("The brief", &mut assignment.brief, LONG)?;
    let kinds = ["assignment", "practice", "draft", "fieldwork"];
    assignment.task_kind.as_deref().map_or(Ok(()), |kind| one_of(kind, &kinds))?;
    moment("The day from which it is open", &assignment.available_from)?;
    moment("The due date", &assignment.due_at)?;
    when(assignment.target_words == Some(0) || assignment.round == Some(0), || {
        "The length and the round of an assignment start at one.".to_owned()
    })?;
    let steps = assignment.task_items.as_deref_mut().unwrap_or_default();
    few("steps in one assignment", steps.len(), 64)?;
    for step in steps {
        id(&step.id)?;
        filled("The title of a step", &mut step.title, TITLE)?;
    }
    lines("deliverables", &mut assignment.deliverables, 24, 2_000)?;
    lines("the rubric", &mut assignment.rubric, 24, 2_000)?;
    maybe_id(&assignment.lesson_id)?;
    let is_wrong = assignment.estimated_hours.is_some_and(|hours| !(hours > 0.0 && hours <= 10_000.0));
    when(is_wrong, || "An assignment takes more than no time, and at most 10,000 hours.".to_owned())
}

fn material(material: &mut Material) -> Checked {
    id(&material.id)?;
    one_of(&material.kind, &["document", "image", "link", "note", "anki"])?;
    filled("The title of the source", &mut material.title, TITLE)?;
    maybe("The description of the source", &mut material.description, DETAILS)?;
    maybe("The name of the file", &mut material.file_name, 255)?;
    maybe("The type of the file", &mut material.mime_type, 160)?;
    let is_large = material.size_bytes.is_some_and(|size| size > MAX_FILE);
    when(is_large, || "A document can have at most 25 MB.".to_owned())?;
    maybe_id(&material.lesson_id)?;
    material.url.as_deref().map_or(Ok(()), |url| {
        when(length(url) > 4_096 || !is_web_address(url), || "Course links must use HTTP or HTTPS".to_owned())
    })
}

pub fn is_web_address(address: &str) -> bool {
    url::Url::parse(address).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

fn review(status: &str, feedback: &str) -> Checked {
    one_of(status, &["needs-review", "reviewed"])?;
    at_most("The feedback", feedback, 30_000)
}

pub(crate) fn details(title: &mut String, description: &mut String, outcomes: &mut [String]) -> Checked {
    filled("The title of the course", title, TITLE)?;
    tidy("The description of the course", description, 4_000)?;
    lines("outcomes", outcomes, 24, 1_000)
}

pub(super) fn change(change: &mut Change) -> Checked {
    match change {
        Change::Course { patch } => {
            patch.title.as_mut().map_or(Ok(()), |title| filled("The title of the course", title, TITLE))?;
            maybe("The description of the course", &mut patch.description, 4_000)?;
            lines("outcomes", patch.outcomes.as_deref_mut().unwrap_or_default(), 24, 1_000)
        }
        Change::Module { module: entry } => module(entry),
        Change::RemoveModule { module_id } => id(module_id),
        Change::Lesson { module_id, lesson: entry } => id(module_id).and_then(|()| lesson(entry)),
        Change::RemoveLesson { module_id, lesson_id } => id(module_id).and_then(|()| id(lesson_id)),
        Change::Complete { lesson_id, .. } => id(lesson_id),
        Change::Note { note_id, lesson_id, title, text, .. } => {
            id(note_id)?;
            id(lesson_id)?;
            filled("The title of the notes", title, 160)?;
            at_most("The notes", text, LONG)
        }
        Change::Answer { submission_id, lesson_id, exercise_id, answer, .. } => {
            [submission_id, lesson_id, exercise_id].into_iter().try_for_each(|name| id(name))?;
            at_most("An answer", answer, LONG)
        }
        Change::Review { submission_id, status, feedback }
        | Change::ReviewAssignment { submission_id, status, feedback } => {
            id(submission_id)?;
            review(status, feedback)
        }
        Change::Card { card: entry } => card(entry),
        Change::Cards { cards } => {
            when(cards.is_empty(), || "There is no card to add.".to_owned())?;
            few("cards in one step", cards.len(), 2_000)?;
            cards.iter_mut().try_for_each(card)
        }
        Change::Artifact { artifact: entry } => artifact(entry),
        Change::Artifacts { artifacts } => {
            when(artifacts.is_empty(), || "There is no artifact to add.".to_owned())?;
            few("artifacts in one step", artifacts.len(), 250)?;
            artifacts.iter_mut().try_for_each(artifact)
        }
        Change::Assignment { assignment: entry } => assignment(entry),
        Change::HandIn { submission_id, assignment_id, answer, attachments, .. } => {
            id(submission_id)?;
            id(assignment_id)?;
            at_most("An answer", answer, 500_000)?;
            few("files in one submission", attachments.as_ref().map_or(0, Vec::len), 10)
        }
        Change::Material { material: entry } => material(entry),
        Change::RemoveCard { card_id: name }
        | Change::RemoveArtifact { artifact_id: name }
        | Change::RemoveAssignment { assignment_id: name }
        | Change::RemoveMaterial { material_id: name } => id(name),
    }
}

impl Course {
    /// Whether the web app could still open it. A change can fit by itself and be one too many.
    pub fn fits(&self) -> Checked {
        few("modules in a course", self.modules.len(), 48)?;
        few("lessons in one module", self.modules.iter().map(|module| module.lessons.len()).max().unwrap_or(0), 64)?;
        let most = |count: fn(&Lesson) -> usize| self.lessons().map(count).max().unwrap_or(0);
        few("sources in one lesson", most(|lesson| lesson.material_ids.len()), 64)?;
        few("cards in one lesson", most(|lesson| lesson.card_ids.len()), 500)?;
        few("sources in a course", self.materials.len(), 500)?;
        few("cards in a course", self.cards.len(), 10_000)?;
        few("artifacts in a course", self.artifacts.len(), 1_000)?;
        few("assignments in a course", self.assignments.len(), 1_000)?;
        few("pages of notes in a course", self.shared_notes.len(), 2_000)?;
        few("answers in a course", self.submissions.len().max(self.assignment_submissions.len()), 50_000)
    }
}
