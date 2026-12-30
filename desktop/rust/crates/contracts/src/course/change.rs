//! One change to a course. The Rust version of `web/src/courses/operations.ts`: the web app's own server reads what
//! comes out of it, and the other way round.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    Activity, Artifact, Assignment, AssignmentSubmission, Card, Course, Handing, Lesson, Material, Module,
    NOT_ENROLLED, Note, Rest, Review, Role, Submission, TeacherAccess, check,
};
use crate::time;

const CHANGED: &str = "The course changed while you were editing. Refresh and try again.";
const NO_MODULE: &str = "This module is no longer part of the course.";
const NO_LESSON: &str = "This lesson is no longer part of the course.";
const NO_ASSIGNMENT: &str = "This assignment is no longer part of the course.";
const TWICE: &str = "A lesson with this id already exists in another module.";
const DECK: &str = "Only course teachers can edit this deck.";
const MAX_ACTIVITY: usize = 5_000;

/// A change as it is sent and kept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: String,
    pub course_id: String,
    /// The course that the learner saw when they made it.
    pub base_revision: u64,
    #[serde(flatten)]
    pub change: Change,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Patch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcomes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<SettingsPatch>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub teacher_access_policy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_peer_deck_edits: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_peer_comments: Option<bool>,
}

/// What a learner does to a course on their own computer. What people do with each other, comments, reactions and
/// invitations, is in the web app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum Change {
    #[serde(rename = "course.update")]
    Course { patch: Patch },
    #[serde(rename = "module.upsert")]
    Module { module: Module },
    #[serde(rename = "module.delete")]
    RemoveModule { module_id: String },
    #[serde(rename = "lesson.update")]
    Lesson { module_id: String, lesson: Lesson },
    #[serde(rename = "lesson.delete")]
    RemoveLesson { module_id: String, lesson_id: String },
    #[serde(rename = "lesson.complete")]
    Complete { lesson_id: String, completed: bool },
    #[serde(rename = "shared-note.update")]
    Note { note_id: String, lesson_id: String, title: String, text: String, base_version: u64 },
    #[serde(rename = "submission.save")]
    Answer {
        submission_id: String,
        lesson_id: String,
        exercise_id: String,
        answer: String,
        #[serde(default)]
        shared_with_peers: bool,
    },
    #[serde(rename = "submission.review")]
    Review {
        submission_id: String,
        status: String,
        #[serde(default)]
        feedback: String,
    },
    #[serde(rename = "card.upsert")]
    Card { card: Card },
    #[serde(rename = "cards.import")]
    Cards { cards: Vec<Card> },
    #[serde(rename = "card.delete")]
    RemoveCard { card_id: String },
    #[serde(rename = "artifact.upsert")]
    Artifact { artifact: Artifact },
    #[serde(rename = "artifacts.import")]
    Artifacts { artifacts: Vec<Artifact> },
    #[serde(rename = "artifact.delete")]
    RemoveArtifact { artifact_id: String },
    #[serde(rename = "assignment.upsert")]
    Assignment { assignment: Assignment },
    #[serde(rename = "assignment.delete")]
    RemoveAssignment { assignment_id: String },
    #[serde(rename = "assignment.submission.save")]
    HandIn {
        submission_id: String,
        assignment_id: String,
        answer: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<Value>>,
        status: Handing,
        #[serde(default)]
        shared_with_peers: bool,
        base_version: u64,
    },
    #[serde(rename = "assignment.submission.review")]
    ReviewAssignment {
        submission_id: String,
        status: String,
        #[serde(default)]
        feedback: String,
    },
    #[serde(rename = "material.add")]
    Material { material: Material },
    #[serde(rename = "material.delete")]
    RemoveMaterial { material_id: String },
}

impl Change {
    /// Whether it was made for exactly the course as it stands. What a learner writes for themselves has versions of
    /// its own.
    pub fn needs_current_course(&self) -> bool {
        !matches!(
            self,
            Self::Complete { .. }
                | Self::Note { .. }
                | Self::Answer { .. }
                | Self::Review { .. }
                | Self::HandIn { .. }
                | Self::ReviewAssignment { .. }
        )
    }
}

impl Operation {
    /// The same without space around its texts, or a sentence that says what is wrong with it.
    pub fn checked(mut self) -> Result<Self, String> {
        check::id(&self.id)?;
        check::id(&self.course_id)?;
        check::change(&mut self.change)?;
        Ok(self)
    }
}

/// Puts an entry in the place of the one with its name, or at the end.
fn put<T>(list: &mut Vec<T>, entry: T, is_it: impl Fn(&T) -> bool) {
    match list.iter_mut().find(|known| is_it(known)) {
        Some(known) => *known = entry,
        None => list.push(entry),
    }
}

/// Takes an entry out, or says that it is not there.
fn take<T>(list: &mut Vec<T>, missing: &str, is_it: impl Fn(&T) -> bool) -> Result<T, String> {
    list.iter().position(is_it).map(|index| list.remove(index)).ok_or_else(|| missing.to_owned())
}

impl Course {
    /// The course after a change by one of its members, `now` as the shared data writes a moment.
    pub fn changed(&self, account: &str, operation: Operation, now: &str) -> Result<Self, String> {
        if operation.course_id != self.id {
            return Err("The operation targets a different course.".to_owned());
        }
        if operation.change.needs_current_course() && operation.base_revision != self.revision {
            return Err(CHANGED.to_owned());
        }
        let role = self.member(account).ok_or(NOT_ENROLLED)?.role;
        let mut next = self.clone();
        let done = Step { course: &mut next, account, role, id: operation.id, now };
        done.take(operation.change)?;
        next.revision += 1;
        now.clone_into(&mut next.updated_at);
        Ok(next)
    }

    fn need_lesson(&self, id: Option<&str>) -> Result<(), String> {
        let is_there = id.is_none_or(|id| self.lesson(id).is_some());
        if is_there { Ok(()) } else { Err(NO_LESSON.to_owned()) }
    }

    /// Takes away what belongs to lessons that are gone. What only pointed at them stays in the course.
    fn forget_lessons(&mut self, lessons: &HashSet<String>) {
        for progress in self.members.iter_mut().map(|member| &mut member.progress) {
            progress.completed_lesson_ids.retain(|id| !lessons.contains(id));
            progress.active_lesson_id.take_if(|id| lessons.contains(id));
        }
        let notes = self.shared_notes.iter().filter(|note| lessons.contains(&note.lesson_id));
        let notes: HashSet<_> = notes.map(|note| note.id.clone()).collect();
        self.shared_notes.retain(|note| !notes.contains(&note.id));
        self.forget_reactions("shared-note", &notes);
        self.submissions.retain(|work| !lessons.contains(&work.lesson_id));
        let is_about = |comment: &&Value| comment["lessonId"].as_str().is_some_and(|id| lessons.contains(id));
        let ids = self.comments.iter().filter(is_about).filter_map(|comment| comment["id"].as_str());
        let comments: HashSet<_> = ids.map(ToOwned::to_owned).collect();
        self.comments.retain(|comment| comment["id"].as_str().is_none_or(|id| !comments.contains(id)));
        self.forget_reactions("comment", &comments);
        let links = (self.cards.iter_mut().map(|card| &mut card.lesson_id))
            .chain(self.artifacts.iter_mut().map(|artifact| &mut artifact.lesson_id))
            .chain(self.materials.iter_mut().map(|material| &mut material.lesson_id))
            .chain(self.assignments.iter_mut().map(|assignment| &mut assignment.lesson_id));
        for link in links {
            link.take_if(|id| lessons.contains(id));
        }
    }

    fn forget_reactions(&mut self, kind: &str, targets: &HashSet<String>) {
        let is_gone = |reaction: &Value| {
            reaction["targetKind"] == kind && reaction["targetId"].as_str().is_some_and(|id| targets.contains(id))
        };
        self.reactions.retain(|reaction| !is_gone(reaction));
    }

    fn forget_reaction(&mut self, kind: &str, target: &str) {
        self.forget_reactions(kind, &HashSet::from([target.to_owned()]));
    }
}

/// One change on its way into the course.
struct Step<'a> {
    course: &'a mut Course,
    account: &'a str,
    role: Role,
    id: String,
    now: &'a str,
}

impl Step<'_> {
    fn teaches(&self, otherwise: &str) -> Result<(), String> {
        if self.role.can_teach() { Ok(()) } else { Err(otherwise.to_owned()) }
    }

    fn may_edit_deck(&self) -> Result<(), String> {
        if self.course.settings.allow_peer_deck_edits { Ok(()) } else { self.teaches(DECK) }
    }

    fn note(self, kind: &str, message: String, lesson: Option<String>) {
        let entry = Activity {
            id: self.id,
            kind: kind.to_owned(),
            account_id: self.account.to_owned(),
            message,
            lesson_id: lesson,
            created_at: self.now.to_owned(),
            rest: Rest::new(),
        };
        self.course.activity.insert(0, entry);
        self.course.activity.truncate(MAX_ACTIVITY);
    }

    fn stamp(&self, at: &mut String, by: &mut String) {
        self.now.clone_into(at);
        self.account.clone_into(by);
    }

    fn take(self, change: Change) -> Result<(), String> {
        match change {
            Change::Course { .. } | Change::Module { .. } | Change::RemoveModule { .. } => self.outline(change),
            Change::Lesson { .. } | Change::RemoveLesson { .. } => self.outline(change),
            Change::Complete { lesson_id, completed } => self.complete(lesson_id, completed),
            Change::Note { .. } | Change::Answer { .. } | Change::HandIn { .. } => self.own_work(change),
            Change::Review { submission_id, status, feedback } => {
                self.teaches("Only course teachers can review submissions.")?;
                let work = self.course.submissions.iter().find(|work| work.id == submission_id);
                let learner = work.ok_or("This submission could not be found.")?.account_id.clone();
                let review = self.review(&learner, status, feedback)?;
                let work = self.course.submissions.iter_mut().find(|work| work.id == submission_id);
                let lesson = work.map(|work| {
                    work.review = Some(review);
                    work.lesson_id.clone()
                });
                self.note("submission-reviewed", "Reviewed exercise work".to_owned(), lesson);
                Ok(())
            }
            Change::ReviewAssignment { submission_id, status, feedback } => {
                self.teaches("Only course teachers can review assignment submissions.")?;
                let work = self.course.assignment_submissions.iter().find(|work| work.id == submission_id);
                let learner = work.ok_or("This assignment submission could not be found.")?.account_id.clone();
                let review = self.review(&learner, status, feedback)?;
                let mut works = self.course.assignment_submissions.iter_mut();
                if let Some(work) = works.find(|work| work.id == submission_id) {
                    work.review = Some(review);
                }
                self.note("assignment-reviewed", "Reviewed an assignment submission".to_owned(), None);
                Ok(())
            }
            _ => self.shelf(change),
        }
    }

    fn review(&self, learner: &str, status: String, feedback: String) -> Result<Review, String> {
        let learner = self.course.member(learner).ok_or(NOT_ENROLLED)?;
        if learner.teacher_access != TeacherAccess::Full {
            return Err("The learner has not granted full teacher access.".to_owned());
        }
        Ok(Review {
            status,
            feedback,
            reviewer_account_id: self.account.to_owned(),
            updated_at: self.now.to_owned(),
            rest: Rest::new(),
        })
    }

    fn outline(self, change: Change) -> Result<(), String> {
        let course = &mut *self.course;
        let teaches = |sentence: &str| if self.role.can_teach() { Ok(()) } else { Err(sentence.to_owned()) };
        let is_elsewhere = |course: &Course, module: &str, lesson: &str| {
            let others = course.modules.iter().filter(|other| other.id != module);
            others.flat_map(|other| &other.lessons).any(|other| other.id == lesson)
        };
        match change {
            Change::Course { patch } => {
                teaches("Only course teachers can change course details.")?;
                let Patch { title, description, outcomes, settings } = patch;
                course.title = title.unwrap_or_else(|| std::mem::take(&mut course.title));
                course.description = description.unwrap_or_else(|| std::mem::take(&mut course.description));
                course.outcomes = outcomes.unwrap_or_else(|| std::mem::take(&mut course.outcomes));
                let SettingsPatch { teacher_access_policy, allow_peer_deck_edits, allow_peer_comments } =
                    settings.unwrap_or_default();
                let kept = &mut course.settings;
                kept.allow_peer_deck_edits = allow_peer_deck_edits.unwrap_or(kept.allow_peer_deck_edits);
                kept.allow_peer_comments = allow_peer_comments.unwrap_or(kept.allow_peer_comments);
                if let Some(policy) = teacher_access_policy {
                    kept.teacher_access_policy = policy;
                }
            }
            Change::Module { module } => {
                teaches("Only course teachers can edit modules.")?;
                if module.lessons.iter().any(|lesson| is_elsewhere(course, &module.id, &lesson.id)) {
                    return Err(TWICE.to_owned());
                }
                if let Some(known) = course.modules.iter().find(|known| known.id == module.id) {
                    let is_kept = |id: &String| module.lessons.iter().any(|lesson| lesson.id == *id);
                    let ids = known.lessons.iter().map(|lesson| lesson.id.clone());
                    let gone: HashSet<_> = ids.filter(|id| !is_kept(id)).collect();
                    course.forget_lessons(&gone);
                }
                let id = module.id.clone();
                put(&mut course.modules, module, |known| known.id == id);
                self.note("module-updated", "Updated the course outline".to_owned(), None);
            }
            Change::RemoveModule { module_id } => {
                teaches("Only course teachers can remove modules.")?;
                let module = take(&mut course.modules, NO_MODULE, |module| module.id == module_id)?;
                course.forget_lessons(&module.lessons.into_iter().map(|lesson| lesson.id).collect());
                self.note("module-removed", "Removed a course module".to_owned(), None);
            }
            Change::Lesson { module_id, lesson } => {
                teaches("Only course teachers can edit lessons.")?;
                let is_twice = is_elsewhere(course, &module_id, &lesson.id);
                let module = course.modules.iter_mut().find(|module| module.id == module_id).ok_or(NO_MODULE)?;
                if is_twice {
                    return Err(TWICE.to_owned());
                }
                let id = lesson.id.clone();
                put(&mut module.lessons, lesson, |known| known.id == id);
                self.note("lesson-updated", "Updated a course lesson".to_owned(), Some(id));
            }
            Change::RemoveLesson { module_id, lesson_id } => {
                teaches("Only course teachers can remove lessons.")?;
                let module = course.modules.iter_mut().find(|module| module.id == module_id).ok_or(NO_MODULE)?;
                take(&mut module.lessons, NO_LESSON, |lesson| lesson.id == lesson_id)?;
                course.forget_lessons(&HashSet::from([lesson_id]));
                self.note("lesson-removed", "Removed a course lesson".to_owned(), None);
            }
            _ => unreachable!("these are the changes of the outline"),
        }
        Ok(())
    }

    fn complete(self, lesson: String, is_done: bool) -> Result<(), String> {
        self.course.need_lesson(Some(&lesson))?;
        let member = self.course.members.iter_mut().find(|member| member.account_id == self.account);
        let progress = &mut member.ok_or(NOT_ENROLLED)?.progress;
        let mut known = HashSet::new();
        progress.completed_lesson_ids.retain(|id| (is_done || *id != lesson) && known.insert(id.clone()));
        if is_done && !known.contains(&lesson) {
            progress.completed_lesson_ids.push(lesson.clone());
        }
        progress.active_lesson_id = Some(lesson.clone());
        self.now.clone_into(&mut progress.last_active_at);
        let message = if is_done { "Completed a lesson" } else { "Reopened a lesson" };
        self.note("lesson-completed", message.to_owned(), Some(lesson));
        Ok(())
    }

    fn own_work(self, change: Change) -> Result<(), String> {
        let (account, now) = (self.account.to_owned(), self.now.to_owned());
        let course = &mut *self.course;
        match change {
            Change::Note { note_id, lesson_id, title, text, base_version } => {
                course.need_lesson(Some(&lesson_id))?;
                let known = course.shared_notes.iter().find(|note| note.id == note_id);
                let version = known.map_or(0, |note| note.version);
                if known.is_some() && version != base_version {
                    let sentence = "Someone else changed these shared notes. Review their version before saving yours.";
                    return Err(sentence.to_owned());
                }
                let note = Note {
                    id: note_id.clone(),
                    lesson_id: lesson_id.clone(),
                    title,
                    text,
                    version: version + 1,
                    updated_at: now,
                    updated_by: account,
                    rest: Rest::new(),
                };
                put(&mut course.shared_notes, note, |note| note.id == note_id);
                self.note("note-updated", "Updated shared notes".to_owned(), Some(lesson_id));
            }
            Change::Answer { submission_id, lesson_id, exercise_id, answer, shared_with_peers } => {
                course.need_lesson(Some(&lesson_id))?;
                let is_it = |work: &Submission| work.id == submission_id && work.account_id == self.account;
                let known = course.submissions.iter().find(|work| is_it(work));
                let work = Submission {
                    id: submission_id.clone(),
                    lesson_id: lesson_id.clone(),
                    exercise_id,
                    account_id: account,
                    answer,
                    shared_with_peers,
                    version: known.map_or(0, |work| work.version) + 1,
                    updated_at: now,
                    review: known.and_then(|work| work.review.clone()),
                    rest: Rest::new(),
                };
                put(&mut course.submissions, work, is_it);
                self.note("submission-saved", "Saved exercise work".to_owned(), Some(lesson_id));
            }
            Change::HandIn {
                submission_id,
                assignment_id,
                answer,
                attachments,
                status,
                shared_with_peers,
                base_version,
            } => {
                let assignment = course.assignments.iter().find(|assignment| assignment.id == assignment_id);
                let opens = assignment.ok_or(NO_ASSIGNMENT)?.available_from.as_deref().and_then(time::parse);
                if status == Handing::Submitted && opens.is_some_and(|opens| time::parse(&now) < Some(opens)) {
                    return Err("This assignment is not open for submission yet.".to_owned());
                }
                let is_it = |work: &AssignmentSubmission| work.id == submission_id && work.account_id == self.account;
                let known = course.assignment_submissions.iter().find(|work| is_it(work));
                if known.is_some_and(|work| work.version != base_version) {
                    let sentence = "This assignment draft changed while you were editing. Review the latest version \
                                    before saving.";
                    return Err(sentence.to_owned());
                }
                let work = AssignmentSubmission {
                    id: submission_id.clone(),
                    assignment_id,
                    account_id: account,
                    answer,
                    attachments: Some(attachments.unwrap_or_default()),
                    status,
                    shared_with_peers,
                    version: known.map_or(0, |work| work.version) + 1,
                    updated_at: now,
                    review: known.and_then(|work| work.review.clone()),
                    rest: Rest::new(),
                };
                put(&mut course.assignment_submissions, work, is_it);
                let is_done = status == Handing::Submitted;
                let message = if is_done { "Submitted an assignment" } else { "Saved an assignment draft" };
                self.note("assignment-submitted", message.to_owned(), None);
            }
            _ => unreachable!("this is what a learner writes"),
        }
        Ok(())
    }

    fn put_card(&mut self, mut card: Card) -> Result<(), String> {
        self.course.need_lesson(card.lesson_id.as_deref())?;
        self.stamp(&mut card.updated_at, &mut card.updated_by);
        for lesson in self.course.lessons_mut() {
            lesson.card_ids.retain(|id| *id != card.id);
            if card.lesson_id.as_ref() == Some(&lesson.id) {
                lesson.card_ids.push(card.id.clone());
            }
        }
        let id = card.id.clone();
        put(&mut self.course.cards, card, |known| known.id == id);
        Ok(())
    }

    fn put_artifact(&mut self, mut artifact: Artifact) -> Result<(), String> {
        self.course.need_lesson(artifact.lesson_id.as_deref())?;
        self.stamp(&mut artifact.updated_at, &mut artifact.updated_by);
        let id = artifact.id.clone();
        put(&mut self.course.artifacts, artifact, |known| known.id == id);
        Ok(())
    }

    fn shelf(mut self, change: Change) -> Result<(), String> {
        match change {
            Change::Card { card } => {
                self.may_edit_deck()?;
                let lesson = card.lesson_id.clone();
                self.put_card(card)?;
                self.note("card-updated", "Updated an Anki card".to_owned(), lesson);
            }
            Change::Cards { cards } => {
                self.may_edit_deck()?;
                let count = cards.len();
                cards.into_iter().try_for_each(|card| self.put_card(card))?;
                self.note("card-updated", format!("Imported {count} course cards"), None);
            }
            Change::RemoveCard { card_id } => {
                self.may_edit_deck()?;
                let missing = "This card is no longer part of the course.";
                take(&mut self.course.cards, missing, |card| card.id == card_id)?;
                self.course.lessons_mut().for_each(|lesson| lesson.card_ids.retain(|id| *id != card_id));
                self.note("card-removed", "Removed a course card".to_owned(), None);
            }
            Change::Artifact { artifact } => {
                self.teaches("Only course teachers can edit course artifacts.")?;
                let (message, lesson) = (format!("Updated {}", artifact.title), artifact.lesson_id.clone());
                self.put_artifact(artifact)?;
                self.note("artifact-updated", message, lesson);
            }
            Change::Artifacts { artifacts } => {
                self.teaches("Only course teachers can import course artifacts.")?;
                let count = artifacts.len();
                artifacts.into_iter().try_for_each(|artifact| self.put_artifact(artifact))?;
                self.note("artifact-updated", format!("Imported {count} course artifacts"), None);
            }
            Change::RemoveArtifact { artifact_id } => {
                self.teaches("Only course teachers can remove course artifacts.")?;
                let missing = "This artifact is no longer part of the course.";
                let gone = take(&mut self.course.artifacts, missing, |artifact| artifact.id == artifact_id)?;
                self.course.forget_reaction("artifact", &artifact_id);
                self.note("artifact-removed", format!("Removed {}", gone.title), None);
            }
            Change::Assignment { mut assignment } => {
                self.teaches("Only course teachers can edit assignments.")?;
                self.course.need_lesson(assignment.lesson_id.as_deref())?;
                self.stamp(&mut assignment.updated_at, &mut assignment.updated_by);
                let (message, lesson) = (format!("Updated {}", assignment.title), assignment.lesson_id.clone());
                let id = assignment.id.clone();
                put(&mut self.course.assignments, assignment, |known| known.id == id);
                self.note("assignment-updated", message, lesson);
            }
            Change::RemoveAssignment { assignment_id } => {
                self.teaches("Only course teachers can remove assignments.")?;
                let is_it = |assignment: &Assignment| assignment.id == assignment_id;
                let gone = take(&mut self.course.assignments, NO_ASSIGNMENT, is_it)?;
                self.course.assignment_submissions.retain(|work| work.assignment_id != assignment_id);
                self.course.forget_reaction("assignment", &assignment_id);
                self.note("assignment-removed", format!("Removed {}", gone.title), None);
            }
            Change::Material { mut material } => {
                self.teaches("Only course teachers can add course materials.")?;
                self.course.need_lesson(material.lesson_id.as_deref())?;
                self.stamp(&mut material.created_at, &mut material.created_by);
                for lesson in self.course.lessons_mut() {
                    lesson.material_ids.retain(|id| *id != material.id);
                    if material.lesson_id.as_ref() == Some(&lesson.id) {
                        lesson.material_ids.push(material.id.clone());
                    }
                }
                let id = material.id.clone();
                put(&mut self.course.materials, material, |known| known.id == id);
                self.note("material-added", "Added course material".to_owned(), None);
            }
            Change::RemoveMaterial { material_id } => {
                self.teaches("Only course teachers can remove course materials.")?;
                let missing = "This source is no longer part of the course.";
                take(&mut self.course.materials, missing, |material| material.id == material_id)?;
                self.course.lessons_mut().for_each(|lesson| lesson.material_ids.retain(|id| *id != material_id));
                self.course.forget_reaction("material", &material_id);
                self.note("material-removed", "Removed course material".to_owned(), None);
            }
            _ => unreachable!("these are the changes of the shelf"),
        }
        Ok(())
    }
}
