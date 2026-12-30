//! Finds something in a course. The rules of `web/src/courses/course-search.ts`. What people said to each other, and
//! who they are, is not looked through: that is in the web app.

use std::collections::HashMap;

use serde::Serialize;

use super::Course;
use crate::text::{collapse, compare_names, length, words};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Lesson,
    Module,
    Document,
    Artifact,
    Assignment,
    Card,
    Note,
}

impl Kind {
    fn weight(self) -> u32 {
        match self {
            Self::Lesson => 6,
            Self::Module => 5,
            Self::Document | Self::Artifact | Self::Assignment => 4,
            Self::Note => 3,
            Self::Card => 2,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Lesson => "lesson",
            Self::Module => "module",
            Self::Document => "document",
            Self::Artifact => "artifact",
            Self::Assignment => "assignment",
            Self::Card => "card",
            Self::Note => "note",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub key: String,
    pub kind: Kind,
    pub id: String,
    pub title: String,
    pub detail: String,
    /// Where it opens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lesson_id: Option<String>,
    pub score: u32,
}

/// Letters by their place in JavaScript.
fn units(text: &str, from: usize, count: usize) -> String {
    let units: Vec<_> = text.encode_utf16().skip(from).take(count).collect();
    char::decode_utf16(units).filter_map(Result::ok).collect()
}

/// A few words around the first place where it was found.
fn excerpt(body: &str, token: &str) -> String {
    let clean = collapse(body);
    let lower = clean.to_lowercase();
    let Some(place) = lower.find(token).map(|place| length(&lower[..place])) else { return units(&clean, 0, 120) };
    let start = place.saturating_sub(40);
    let before = if start > 0 { "…" } else { "" };
    let after = if start + 140 < length(&clean) { "…" } else { "" };
    format!("{before}{}{after}", units(&clean, start, 140))
}

struct Candidate<'a> {
    kind: Kind,
    id: &'a str,
    title: &'a str,
    body: String,
    otherwise: String,
    lesson: Option<&'a String>,
}

impl Candidate<'_> {
    fn score(self, query: &str, tokens: &[&str]) -> Option<Found> {
        let (title, body) = (self.title.to_lowercase(), self.body.to_lowercase());
        let mut score = self.kind.weight();
        for token in tokens {
            let (in_title, in_body) = (title.contains(token), body.contains(token));
            if !in_title && !in_body {
                return None;
            }
            score += u32::from(in_title) * 6 + u32::from(in_body) * 2;
        }
        score += if title.starts_with(query) {
            8
        } else if title.contains(query) {
            4
        } else {
            0
        };
        let token = tokens.iter().find(|token| body.contains(**token)).filter(|token| !title.contains(**token));
        let detail = token.map(|token| excerpt(&self.body, token)).unwrap_or_default();
        Some(Found {
            key: format!("{}:{}", self.kind.name(), self.id),
            kind: self.kind,
            id: self.id.to_owned(),
            title: self.title.to_owned(),
            detail: if detail.is_empty() { self.otherwise } else { detail },
            lesson_id: self.lesson.cloned(),
            score,
        })
    }
}

fn candidates(course: &Course) -> Vec<Candidate<'_>> {
    let titles: HashMap<&str, &str> =
        course.lessons().map(|lesson| (lesson.id.as_str(), lesson.title.as_str())).collect();
    let place = |lesson: Option<&String>| match lesson {
        Some(id) => format!("In {}", titles.get(id.as_str()).unwrap_or(&"a lesson")),
        None => "Course-wide".to_owned(),
    };
    let or_empty = |text: &Option<String>| text.clone().unwrap_or_default();
    let mut all = Vec::new();
    for module in &course.modules {
        let count = module.lessons.len();
        all.push(Candidate {
            kind: Kind::Module,
            id: &module.id,
            title: &module.title,
            body: module.description.clone(),
            otherwise: format!("{count} lesson{}", if count == 1 { "" } else { "s" }),
            lesson: None,
        });
        all.extend(module.lessons.iter().map(|lesson| {
            let question = lesson.exercise.as_ref().map_or("", |exercise| exercise.prompt.as_str());
            Candidate {
                kind: Kind::Lesson,
                id: &lesson.id,
                title: &lesson.title,
                body: [&lesson.summary, &lesson.reading, &lesson.objectives.join(" "), question].join(" "),
                otherwise: module.title.clone(),
                lesson: Some(&lesson.id),
            }
        }));
    }
    all.extend(course.materials.iter().map(|material| Candidate {
        kind: Kind::Document,
        id: &material.id,
        title: &material.title,
        body: [or_empty(&material.description), or_empty(&material.file_name), or_empty(&material.url)].join(" "),
        otherwise: format!("{} · {}", material.kind, place(material.lesson_id.as_ref())),
        lesson: material.lesson_id.as_ref(),
    }));
    all.extend(course.artifacts.iter().map(|artifact| Candidate {
        kind: Kind::Artifact,
        id: &artifact.id,
        title: &artifact.title,
        body: [or_empty(&artifact.description), units(&artifact.content, 0, 4_000)].join(" "),
        otherwise: format!("{} · {}", artifact.kind.replace('-', " "), place(artifact.lesson_id.as_ref())),
        lesson: artifact.lesson_id.as_ref(),
    }));
    all.extend(course.assignments.iter().map(|assignment| Candidate {
        kind: Kind::Assignment,
        id: &assignment.id,
        title: &assignment.title,
        body: [assignment.brief.clone(), assignment.deliverables.join(" "), assignment.rubric.join(" ")].join(" "),
        otherwise: place(assignment.lesson_id.as_ref()),
        lesson: assignment.lesson_id.as_ref(),
    }));
    all.extend(course.cards.iter().map(|card| Candidate {
        kind: Kind::Card,
        id: &card.id,
        title: &card.front,
        body: [card.back.clone(), card.tags.join(" ")].join(" "),
        otherwise: format!("Card · {}", place(card.lesson_id.as_ref())),
        lesson: card.lesson_id.as_ref(),
    }));
    all.extend(course.shared_notes.iter().map(|note| Candidate {
        kind: Kind::Note,
        id: &note.id,
        title: &note.title,
        body: note.text.clone(),
        otherwise: format!("Shared notes · {}", place(Some(&note.lesson_id))),
        lesson: Some(&note.lesson_id),
    }));
    all
}

/// Everything in the course that has all these words, the best first. No kinds means every kind.
pub fn search(course: &Course, query: &str, kinds: &[Kind], limit: usize) -> Vec<Found> {
    let query = crate::text::trim(query).to_lowercase();
    let tokens: Vec<_> = words(&query).take(8).collect();
    if tokens.is_empty() {
        return Vec::new();
    }
    let all = candidates(course).into_iter().filter(|candidate| kinds.is_empty() || kinds.contains(&candidate.kind));
    let mut found: Vec<_> = all.filter_map(|candidate| candidate.score(&query, &tokens)).collect();
    found.sort_by(|left, right| right.score.cmp(&left.score).then_with(|| compare_names(&left.title, &right.title)));
    found.truncate(limit);
    found
}
