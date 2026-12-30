//! Everything that Keating made for a learner in one lesson, for the list
//! beside the chat. The rules of `web/src/keating/session-materials.ts`, and of
//! `session-workspace.ts` for plans and maps.

use std::{cmp::Reverse, collections::HashSet, sync::Arc};

use serde_json::Value;

use super::{
    homework::{Assignment, Status},
    list, number as amount, text as field,
};
use crate::{
    activity::{Deed, Receipt, ReceiptState, Work},
    document::{Document, MediaKind, Node, Progress, plan::GoalStatus, task::TaskKind},
    number,
    text::{collapse, compare_names, cut, length},
};

/// The parts of the list, in their order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Group {
    Plan,
    Maps,
    Practice,
    Assignments,
    Notes,
    Media,
    Saved,
}

impl Group {
    pub fn label(self) -> &'static str {
        match self {
            Self::Plan => "Plan",
            Self::Maps => "Maps and diagrams",
            Self::Practice => "Practice",
            Self::Assignments => "Assignments",
            Self::Notes => "Notes and goals",
            Self::Media => "Media",
            Self::Saved => "Earlier saved items",
        }
    }
}

/// A part of an activity that a lesson showed, as its record says.
#[derive(Debug, Clone)]
pub struct Shown {
    pub document: String,
    pub node: String,
    /// What kind of part it is, for example `quiz`.
    pub component: String,
    pub at: i64,
    /// The activity as the tutor wrote it, when that is known.
    pub written: Option<Arc<Document>>,
    /// The activity as it is now, or nothing when it cannot be found any more.
    pub work: Option<Arc<Work>>,
}

/// Something of a lesson that the learner can come back to.
#[derive(Debug, Clone)]
pub struct Material {
    /// Stays the same for as long as the lesson does.
    pub key: String,
    pub group: Group,
    /// What it is, for example "Practice set".
    pub label: &'static str,
    pub title: String,
    /// When it was shown or saved.
    pub at: i64,
    pub standing: Option<Standing>,
    pub content: Content,
}

/// Where the learner is with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    /// An open task whose time is over.
    Overdue,
    /// An open task that has to be handed in by then.
    Due(i64),
    /// In words, for example "3 of 5 done".
    Said(String),
}

#[derive(Debug, Clone)]
pub enum Content {
    /// One part of an activity, with everything that was done in it.
    Part {
        work: Arc<Work>,
        node: String,
    },
    Saved(Saved),
    /// Its record is there, but what it was is in no record and in no message.
    Missing,
}

/// A record of its own: what the learner saved in a lesson, and what a tool of the tutor made.
#[derive(Debug, Clone, PartialEq)]
pub struct Saved {
    pub kind: SavedKind,
    pub record: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SavedKind {
    /// What `Deed::SaveArtifact` leaves is one of these too, whatever was saved.
    Plan,
    Map,
    Animation,
    Deck,
    Checklist,
}

impl SavedKind {
    pub const ALL: [Self; 5] = [Self::Plan, Self::Map, Self::Animation, Self::Deck, Self::Checklist];

    /// The store of such records.
    pub fn store(self) -> &'static str {
        match self {
            Self::Plan => super::LESSON_PLANS,
            Self::Map => "lesson-maps",
            Self::Animation => "animations",
            Self::Deck => super::DECKS,
            Self::Checklist => "verifications",
        }
    }

    /// Its name in keys and in the names of files.
    fn name(self) -> &'static str {
        match self {
            Self::Plan => "plan",
            Self::Map => "map",
            Self::Animation => "animation",
            Self::Deck => "deck",
            Self::Checklist => "verification",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Plan => "Lesson plan",
            Self::Map => "Concept map",
            Self::Animation => "Animation",
            Self::Deck => "Flashcards",
            Self::Checklist => "Checklist",
        }
    }
}

/// A saved material as a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct File {
    pub name: String,
    pub content: String,
}

impl Saved {
    fn title(&self) -> &str {
        field(&self.record, if self.kind == SavedKind::Deck { "title" } else { "topic" })
    }

    /// What there is to read: Markdown, or for a map a drawing in the language of Mermaid. A deck has cards instead.
    pub fn text(&self) -> &str {
        match self.kind {
            SavedKind::Plan => field(&self.record, "content"),
            SavedKind::Map => field(&self.record, "mmdContent"),
            SavedKind::Animation => field(&self.record, "storyboard"),
            SavedKind::Checklist => field(&self.record, "checklist"),
            SavedKind::Deck => "",
        }
    }

    pub fn file(&self) -> File {
        let (stem, record) = (slug(self.title()), &self.record);
        let file = |ending: &str, content: String| File {
            name: format!("keating-{}-{stem}.{ending}", self.kind.name()),
            content,
        };
        let pretty = |value: &Value| format!("{value:#}\n");
        match self.kind {
            SavedKind::Plan | SavedKind::Checklist => file("md", self.text().to_owned()),
            SavedKind::Map => match field(record, "svgContent") {
                "" => file("mmd", self.text().to_owned()),
                drawing => file("svg", drawing.to_owned()),
            },
            SavedKind::Deck => file("json", pretty(record)),
            SavedKind::Animation => {
                let manifest = field(record, "manifest");
                let manifest = crate::json::parse(manifest).unwrap_or_else(|_| manifest.into());
                // A film about code is given as its own data. `keating explain` makes a video of that.
                if manifest["kind"] == "code-explainer" {
                    return File {
                        name: format!("keating-film-{stem}.json"),
                        content: field(record, "scene").to_owned(),
                    };
                }
                let mut parts = serde_json::Map::new();
                for name in ["topic", "storyboard", "scene", "manifest", "renderer", "createdAt"] {
                    let part = if name == "manifest" { Some(&manifest) } else { record.get(name) };
                    parts.extend(part.map(|part| (name.to_owned(), part.clone())));
                }
                file("json", pretty(&parts.into()))
            }
        }
    }
}

/// A title as a part of a file's name.
fn slug(title: &str) -> String {
    let letters = title.to_lowercase();
    let words = letters.split(|letter: char| !letter.is_ascii_alphanumeric()).filter(|word| !word.is_empty());
    let mut slug = words.collect::<Vec<_>>().join("-");
    slug.truncate(64);
    if slug.is_empty() { "artifact".to_owned() } else { slug }
}

/// Where a kind of part stands in the list, and what it is called there. Questions, texts and the like belong to the
/// conversation and are not listed.
fn place(component: &str) -> Option<(Group, &'static str)> {
    Some(match component {
        "study-plan" => (Group::Plan, "Study plan"),
        "concept-map" => (Group::Maps, "Concept map"),
        "quiz" => (Group::Practice, "Quiz"),
        "deck" => (Group::Practice, "Flashcards"),
        "simulation" => (Group::Practice, "Simulation"),
        "coding-challenge" => (Group::Practice, "Coding challenge"),
        "language-practice" => (Group::Practice, "Language practice"),
        "lab" => (Group::Practice, "Lab"),
        "music-lab" => (Group::Practice, "Music lab"),
        "manipulative" => (Group::Practice, "Early learning"),
        "interactive" => (Group::Practice, "Interactive"),
        "task" => (Group::Assignments, "Assignment"),
        "notes" => (Group::Notes, "Notes"),
        "goal" => (Group::Notes, "Goal"),
        "image" => (Group::Media, "Image"),
        "media" => (Group::Media, "Media"),
        _ => return None,
    })
}

/// Whether the list has a place for this kind of part.
pub fn is_listed(component: &str) -> bool {
    place(component).is_some()
}

/// What a part is called more exactly than its kind, and its title.
fn named(node: &Node, label: &'static str) -> (&'static str, String) {
    let label = match node {
        Node::Task(task) => match task.kind {
            TaskKind::Assignment => "Assignment",
            TaskKind::Practice => "Practice set",
            TaskKind::Draft => "Draft",
            TaskKind::Fieldwork => "Fieldwork",
            TaskKind::Connect => "Connect",
            TaskKind::Person => "Person brief",
        },
        Node::Manipulative(manipulative) => manipulative.model.title(),
        Node::Interactive(interactive) => interactive.kind.title(),
        Node::Media(media) => match media.kind {
            MediaKind::Animation => "Animation",
            MediaKind::Audio => "Audio",
            MediaKind::Video => "Video",
        },
        _ => label,
    };
    let title = match node {
        Node::StudyPlan(plan) => plan.title.as_deref().unwrap_or_default(),
        Node::ConceptMap(map) => map.title.as_deref().unwrap_or_default(),
        Node::Quiz(quiz) => &quiz.title,
        Node::Deck(deck) => &deck.title,
        Node::Task(task) => &task.title,
        Node::Notes(notes) => &notes.title,
        Node::Goal(goal) => &goal.title,
        Node::Simulation(simulation) => &simulation.title,
        Node::CodingChallenge(challenge) => &challenge.title,
        Node::LanguagePractice(practice) => &practice.title,
        Node::Lab(lab) => &lab.title,
        Node::MusicLab(lab) => &lab.title,
        Node::Manipulative(manipulative) => &manipulative.title,
        Node::Interactive(interactive) => &interactive.title,
        Node::Image(image) => return (label, clipped(&image.resource.title)),
        Node::Media(media) => &media.resource.title,
        _ => "",
    };
    (label, if title.is_empty() { label } else { title }.to_owned())
}

fn clipped(title: &str) -> String {
    let title = collapse(title);
    if length(&title) <= 120 { title } else { format!("{}…", cut(&title, 119).trim_end()) }
}

fn cards(count: usize) -> String {
    format!("{count} card{}", if count == 1 { "" } else { "s" })
}

/// Where the learner stands with a part.
fn standing(node: &Node, part: &Shown, work: &Work, task: Option<&Assignment>) -> Option<Standing> {
    let deeds = || {
        let is_its =
            |receipt: &&Receipt| receipt.state != ReceiptState::Rejected && receipt.action.node_id == node.id();
        work.receipts().iter().filter(is_its).map(|receipt| &receipt.action.deed)
    };
    let said = match node {
        Node::StudyPlan(plan) => {
            let steps: Vec<_> = plan.all_items().filter(|item| item.children.is_empty()).collect();
            let done = steps.iter().filter(|step| step.is_done()).count();
            (!steps.is_empty()).then(|| format!("{done} of {} done", steps.len()))
        }
        Node::Quiz(quiz) => {
            let mut results =
                deeds().filter_map(|deed| if let Deed::CompleteQuiz(result) = deed { Some(result) } else { None });
            Some(match results.next_back() {
                None => "Not started".to_owned(),
                Some(_) if quiz.questions.is_empty() => "Completed".to_owned(),
                Some(result) => {
                    let digits = usize::from(result.score.fract() != 0.0);
                    format!("Completed · {}/{}", number::fixed(result.score, digits), quiz.questions.len())
                }
            })
        }
        Node::Deck(deck) => {
            let is_reviewed = deeds().any(|deed| matches!(deed, Deed::CompleteDeck { .. }));
            Some(format!("{}{}", cards(deck.cards.len()), if is_reviewed { " · reviewed" } else { "" }))
        }
        Node::Task(_) => return task.map(standing_of_task),
        Node::Notes(notes) => {
            // Notes from the oldest versions came over without a deed.
            let written = part.written.as_ref().and_then(|document| document.node(&notes.id));
            let is_other = matches!(written, Some(Node::Notes(written)) if written.value != notes.value);
            let is_edited = is_other || deeds().any(|deed| matches!(deed, Deed::UpdateNotes { .. }));
            is_edited.then(|| "Edited".to_owned())
        }
        Node::Goal(goal) => match goal.status {
            GoalStatus::Completed => Some("Completed".to_owned()),
            GoalStatus::Paused => Some("Paused".to_owned()),
            GoalStatus::Active => {
                let done = goal.steps.iter().filter(|step| step.status == Progress::Done).count();
                (!goal.steps.is_empty()).then(|| format!("{done} of {} steps", goal.steps.len()))
            }
        },
        Node::LanguagePractice(_) => {
            deeds().any(|deed| matches!(deed, Deed::CompleteLanguagePractice(_))).then(|| "Completed".to_owned())
        }
        Node::Lab(lab) => {
            let seen: Vec<_> = deeds()
                .filter_map(|deed| match deed {
                    Deed::ObserveLab { checkpoint_id, passed, .. } => Some((checkpoint_id, *passed)),
                    _ => None,
                })
                .collect();
            let met = lab.checkpoints.iter().filter(|point| seen.contains(&(&point.id, true))).count();
            (!seen.is_empty()).then(|| format!("{met} of {} checkpoints", lab.checkpoints.len()))
        }
        Node::CodingChallenge(_) => {
            deeds().any(|deed| matches!(deed, Deed::RunCodingChallenge { .. })).then(|| "Tried".to_owned())
        }
        Node::Manipulative(manipulative) => manipulative.prompt.as_ref().map(|_| {
            let is_shared = deeds().any(|deed| matches!(deed, Deed::ShareManipulative { .. }));
            if is_shared { "Shared" } else { "To try" }.to_owned()
        }),
        Node::Interactive(_) => {
            let is_shared = deeds().any(|deed| matches!(deed, Deed::ShareInteractive { .. }));
            Some(if is_shared { "Shared" } else { "To try" }.to_owned())
        }
        _ => None,
    };
    said.map(Standing::Said)
}

fn standing_of_task(task: &Assignment) -> Standing {
    match task.due_at.filter(|_| task.status.is_open()) {
        Some(_) if task.is_overdue => Standing::Overdue,
        Some(due) => Standing::Due(due),
        // There is less room than in the list of all homework.
        None if task.status == Status::Submitted => Standing::Said("Handed in".to_owned()),
        None => Standing::Said(task.status.label().to_owned()),
    }
}

/// The list of one lesson: its groups in their order, and the newest first in each. `tasks` says where its tasks
/// stand, and `saved` are the records that belong to it.
pub fn gather(shown: &[Shown], tasks: &[Assignment], saved: Vec<Saved>) -> Vec<Material> {
    let mut parts: Vec<_> = shown.iter().collect();
    parts.sort_by_key(|part| part.at);
    let mut known = HashSet::new();
    parts.retain(|part| known.insert((&part.document, &part.node)));
    let mut all: Vec<_> = parts.into_iter().filter_map(|part| material(part, tasks)).collect();
    // An activity has one plan for this list: the one that came last.
    let mut plans = HashSet::new();
    all.reverse();
    all.retain(|material| material.group != Group::Plan || plans.insert(material.key.clone()));
    all.extend(saved.into_iter().map(|saved| {
        let record = &saved.record;
        let is_deck = saved.kind == SavedKind::Deck;
        let at = if is_deck && record["updatedAt"].is_number() { "updatedAt" } else { "createdAt" };
        let title = if saved.title().is_empty() { saved.kind.label() } else { saved.title() };
        Material {
            key: format!("saved:{}:{}", saved.kind.name(), field(record, "id")),
            group: if saved.kind == SavedKind::Animation { Group::Media } else { Group::Saved },
            label: saved.kind.label(),
            title: title.to_owned(),
            at: amount(record, at) as i64,
            standing: is_deck.then(|| Standing::Said(cards(list(record, "cards").len()))),
            content: Content::Saved(saved),
        }
    }));
    all.sort_by(|left, right| {
        let order = |material: &Material| (material.group, Reverse(material.at));
        order(left).cmp(&order(right)).then_with(|| compare_names(&left.key, &right.key))
    });
    all
}

fn material(part: &Shown, tasks: &[Assignment]) -> Option<Material> {
    let (group, label) = place(&part.component)?;
    let id = format!("{}:{}", part.document, part.node);
    let found = part.work.as_ref().and_then(|work| {
        let node = match group {
            Group::Plan => work.document.nodes.iter().find(|node| matches!(node, Node::StudyPlan(_)))?,
            _ => work.document.node(&part.node)?,
        };
        Some((work, node))
    });
    let key = match group {
        Group::Plan => format!("plan:{}", part.document),
        Group::Maps => format!("map:{id}"),
        _ => format!("node:{id}"),
    };
    let Some((work, node)) = found else {
        // A plan or a map that is gone was never listed.
        return (!matches!(group, Group::Plan | Group::Maps)).then(|| Material {
            key,
            group,
            label,
            title: format!("{label} shared in the conversation"),
            at: part.at,
            standing: None,
            content: Content::Missing,
        });
    };
    let task = tasks.iter().find(|task| {
        let is_round = |document: &str| document == part.document;
        task.task.id == part.node
            && (is_round(&task.work.document.id) || task.earlier.iter().any(|round| is_round(&round.document_id)))
    });
    let (label, title) = named(node, label);
    let standing = standing(node, part, work, task);
    let content = Content::Part { work: work.clone(), node: node.id().to_owned() };
    Some(Material { key, group, label, title, at: part.at, standing, content })
}
