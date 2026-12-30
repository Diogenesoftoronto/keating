//! A course as the web app keeps it: its outline, what lies on its shelf, and what its people did in it. The Rust
//! version of `web/src/courses/contracts.ts` and of what `web/src/courses/operations.ts` lets each of them see.
//!
//! A field that this version does not know is written back as it was.

pub mod assemble;
pub mod change;
mod check;
pub mod gather;
pub mod search;

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub type Rest = Map<String, Value>;

macro_rules! records {
    ($($(#[$about:meta])* $name:ident { $($(#[$field_about:meta])* $field:ident: $kind:ty,)* })*) => {$(
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name {
            $($(#[$field_about])* pub $field: $kind,)*
            #[serde(flatten)]
            pub rest: Rest,
        }
    )*};
}

records! {
    Course {
        schema_version: u32,
        id: String,
        title: String,
        #[serde(default)]
        description: String,
        #[serde(default)]
        outcomes: Vec<String>,
        owner_account_id: String,
        created_at: String,
        updated_at: String,
        revision: u64,
        #[serde(default)]
        modules: Vec<Module>,
        #[serde(default)]
        materials: Vec<Material>,
        #[serde(default)]
        cards: Vec<Card>,
        #[serde(default)]
        artifacts: Vec<Artifact>,
        #[serde(default)]
        assignments: Vec<Assignment>,
        members: Vec<Member>,
        #[serde(default)]
        shared_notes: Vec<Note>,
        #[serde(default)]
        submissions: Vec<Submission>,
        #[serde(default)]
        assignment_submissions: Vec<AssignmentSubmission>,
        /// What people said to each other. The desktop app keeps it and does not show it.
        #[serde(default)]
        comments: Vec<Value>,
        #[serde(default)]
        reactions: Vec<Value>,
        /// The last thing first.
        #[serde(default)]
        activity: Vec<Activity>,
        settings: Settings,
    }

    Module {
        id: String,
        title: String,
        #[serde(default)]
        description: String,
        #[serde(default)]
        lessons: Vec<Lesson>,
    }

    Lesson {
        id: String,
        title: String,
        #[serde(default)]
        summary: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        estimated_minutes: Option<u32>,
        #[serde(default)]
        objectives: Vec<String>,
        #[serde(default)]
        reading: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exercise: Option<Exercise>,
        #[serde(default)]
        material_ids: Vec<String>,
        #[serde(default)]
        card_ids: Vec<String>,
    }

    /// The question at the end of a lesson.
    Exercise {
        id: String,
        prompt: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        placeholder: Option<String>,
        #[serde(default)]
        rubric: Vec<String>,
    }

    /// A document, a picture or a link. The bytes of a document lie beside the course, under `storage_key`.
    Material {
        id: String,
        kind: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        storage_key: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file_name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mime_type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size_bytes: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lesson_id: Option<String>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        created_at: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        created_by: String,
    }

    Card {
        id: String,
        front: String,
        back: String,
        #[serde(default)]
        tags: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lesson_id: Option<String>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_at: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_by: String,
    }

    /// A copy of something that Keating made elsewhere: a quiz, a map, a picture, a page of text.
    Artifact {
        id: String,
        kind: String,
        format: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        content: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lesson_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_session_id: Option<String>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_at: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_by: String,
    }

    /// Work that takes longer than a lesson.
    Assignment {
        id: String,
        title: String,
        brief: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        task_kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        available_from: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_words: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        response_capture: Option<Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        round: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        task_items: Option<Vec<Step>>,
        #[serde(default)]
        deliverables: Vec<String>,
        #[serde(default)]
        rubric: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lesson_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        due_at: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        estimated_hours: Option<f64>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_at: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        updated_by: String,
    }

    Step {
        id: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    }

    Member {
        account_id: String,
        display_name: String,
        role: Role,
        #[serde(default)]
        teacher_access: TeacherAccess,
        joined_at: String,
        progress: Progress,
    }

    Progress {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        active_lesson_id: Option<String>,
        #[serde(default)]
        completed_lesson_ids: Vec<String>,
        last_active_at: String,
    }

    /// The notes of a lesson, one page for everyone in the course.
    Note {
        id: String,
        lesson_id: String,
        title: String,
        text: String,
        version: u64,
        updated_at: String,
        updated_by: String,
    }

    /// An answer to the question of a lesson.
    Submission {
        id: String,
        lesson_id: String,
        exercise_id: String,
        account_id: String,
        answer: String,
        #[serde(default)]
        shared_with_peers: bool,
        version: u64,
        updated_at: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        review: Option<Review>,
    }

    AssignmentSubmission {
        id: String,
        assignment_id: String,
        account_id: String,
        answer: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<Value>>,
        status: Handing,
        #[serde(default)]
        shared_with_peers: bool,
        version: u64,
        updated_at: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        review: Option<Review>,
    }

    Review {
        status: String,
        #[serde(default)]
        feedback: String,
        reviewer_account_id: String,
        updated_at: String,
    }

    Activity {
        id: String,
        #[serde(rename = "type")]
        kind: String,
        account_id: String,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lesson_id: Option<String>,
        created_at: String,
    }

    Settings {
        #[serde(default = "request")]
        teacher_access_policy: String,
        #[serde(default = "yes")]
        allow_peer_deck_edits: bool,
        #[serde(default = "yes")]
        allow_peer_comments: bool,
    }
}

fn request() -> String {
    "request".to_owned()
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            teacher_access_policy: request(),
            allow_peer_deck_edits: true,
            allow_peer_comments: true,
            rest: Rest::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Teacher,
    Student,
    Peer,
}

impl Role {
    pub fn can_teach(self) -> bool {
        matches!(self, Self::Owner | Self::Teacher)
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Teacher => "teacher",
            Self::Student => "student",
            Self::Peer => "peer",
        }
    }
}

/// Whether a learner lets the teachers of the course read their work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TeacherAccess {
    #[default]
    Private,
    Requested,
    Full,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Handing {
    Draft,
    Submitted,
}

/// What a member may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub can_edit_course: bool,
    pub can_invite: bool,
    pub can_review: bool,
    pub can_edit_deck: bool,
    pub can_request_teacher_access: bool,
}

/// A course as one of its members sees it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct View {
    pub course: Course,
    pub viewer: Member,
    pub permissions: Permissions,
}

/// The first lesson that is not done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextLesson {
    pub id: String,
    pub title: String,
    pub module_title: String,
    pub position: usize,
    pub total: usize,
}

/// A course in the list of courses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListItem {
    pub id: String,
    pub title: String,
    pub description: String,
    pub role: Role,
    pub member_count: usize,
    pub lesson_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_lesson: Option<NextLesson>,
    /// Work of others that waits for this teacher.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_submissions: Option<usize>,
    pub completed_lessons: usize,
    pub updated_at: String,
}

pub(crate) const NOT_ENROLLED: &str = "You are not enrolled in this course.";

/// Whether this is a name that a course gives its parts.
pub fn is_id(text: &str) -> bool {
    (2..=96).contains(&text.len())
        && text.starts_with(|letter: char| letter.is_ascii_alphanumeric())
        && text.chars().all(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-'))
}

impl Course {
    pub fn lessons(&self) -> impl Iterator<Item = &Lesson> {
        self.modules.iter().flat_map(|module| &module.lessons)
    }

    pub(crate) fn lessons_mut(&mut self) -> impl Iterator<Item = &mut Lesson> {
        self.modules.iter_mut().flat_map(|module| &mut module.lessons)
    }

    pub fn lesson(&self, id: &str) -> Option<&Lesson> {
        self.lessons().find(|lesson| lesson.id == id)
    }

    pub fn member(&self, account: &str) -> Option<&Member> {
        self.members.iter().find(|member| member.account_id == account)
    }

    pub fn permissions(&self, account: &str) -> Result<Permissions, String> {
        let role = self.member(account).ok_or(NOT_ENROLLED)?.role;
        let can_teach = role.can_teach();
        Ok(Permissions {
            can_edit_course: can_teach,
            can_invite: can_teach,
            can_review: can_teach,
            can_edit_deck: can_teach || self.settings.allow_peer_deck_edits,
            can_request_teacher_access: can_teach,
        })
    }

    /// What this member may see. The work of others is left out unless they share it.
    pub fn view(&self, account: &str) -> Result<View, String> {
        let viewer = self.member(account).ok_or(NOT_ENROLLED)?;
        let teaches = viewer.role.can_teach();
        let is_open = |owner: &str, is_shared: bool| {
            let access = || self.member(owner).is_some_and(|member| member.teacher_access == TeacherAccess::Full);
            owner == account || if teaches { access() } else { is_shared }
        };
        let is_seen = |member: &Member| {
            member.account_id == account
                || teaches && !member.role.can_teach() && member.teacher_access == TeacherAccess::Full
        };
        let mut course = self.clone();
        for material in &mut course.materials {
            material.storage_key = None;
        }
        course.members =
            self.members.iter().map(|member| self.shown_member(member, teaches, is_seen(member))).collect();
        course.submissions.retain(|work| is_open(&work.account_id, work.shared_with_peers));
        course.assignment_submissions.retain(|work| is_open(&work.account_id, work.shared_with_peers));
        course.activity.retain(|entry| self.member(&entry.account_id).is_some_and(is_seen));
        Ok(View { course, viewer: viewer.clone(), permissions: self.permissions(account)? })
    }

    fn shown_member(&self, member: &Member, viewer_teaches: bool, is_seen: bool) -> Member {
        if is_seen {
            return member.clone();
        }
        let tells_access = viewer_teaches && !member.role.can_teach();
        Member {
            teacher_access: if tells_access { member.teacher_access } else { TeacherAccess::Private },
            joined_at: self.created_at.clone(),
            progress: Progress {
                active_lesson_id: None,
                completed_lesson_ids: Vec::new(),
                last_active_at: self.created_at.clone(),
                rest: Rest::new(),
            },
            rest: Rest::new(),
            ..member.clone()
        }
    }

    pub fn list_item(&self, account: &str) -> Result<ListItem, String> {
        let View { course, viewer, permissions } = self.view(account)?;
        let done: HashSet<_> = viewer.progress.completed_lesson_ids.iter().collect();
        let outline =
            || course.modules.iter().flat_map(|module| module.lessons.iter().map(move |lesson| (module, lesson)));
        let total = outline().count();
        let next = outline().enumerate().find(|(_, (_, lesson))| !done.contains(&lesson.id));
        let is_waiting = |review: &Option<Review>| review.as_ref().is_none_or(|review| review.status != "reviewed");
        let waiting = course.submissions.iter().filter(|work| is_waiting(&work.review)).count()
            + course
                .assignment_submissions
                .iter()
                .filter(|work| work.status == Handing::Submitted && is_waiting(&work.review))
                .count();
        Ok(ListItem {
            next_lesson: next.map(|(index, (module, lesson))| NextLesson {
                id: lesson.id.clone(),
                title: lesson.title.clone(),
                module_title: module.title.clone(),
                position: index + 1,
                total,
            }),
            pending_submissions: permissions.can_review.then_some(waiting),
            role: viewer.role,
            member_count: course.members.len(),
            lesson_count: total,
            completed_lessons: viewer.progress.completed_lesson_ids.len(),
            id: course.id,
            title: course.title,
            description: course.description,
            updated_at: course.updated_at,
        })
    }
}

impl View {
    pub fn is_done(&self, lesson: &str) -> bool {
        self.viewer.progress.completed_lesson_ids.iter().any(|id| id == lesson)
    }

    /// How many of the lessons are done, and how many there are.
    pub fn progress(&self) -> (usize, usize) {
        let lessons = || self.course.lessons();
        (lessons().filter(|lesson| self.is_done(&lesson.id)).count(), lessons().count())
    }
}
