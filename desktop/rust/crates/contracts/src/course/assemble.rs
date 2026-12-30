//! Makes a new course out of plans, decks and artifacts that the learner has already. The rules of
//! `web/src/courses/course-assembly.ts`, `from-study-plan.ts` and `course-anki.ts`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use unicode_normalization::UnicodeNormalization as _;

use super::{
    Activity, Artifact, Card, Course, Lesson, Member, Module, Progress, Rest, Role, Settings, TeacherAccess, check,
};
use crate::{
    learning::cards::{self, Deck},
    text::{cut, hash, is_blank, length, trim},
};

pub const MAX_CARDS: usize = 10_000;

/// A step of a plan, as a course is made of it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlanItem {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub outcomes: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<PlanItem>,
}

/// A plan that the learner has: from a lesson, or one of the saved plans.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlanSource {
    pub id: String,
    pub plan_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overview: Option<String>,
    pub items: Vec<PlanItem>,
    pub session_id: String,
    pub session_title: String,
    pub last_modified: String,
}

/// Something that Keating made in a lesson or in the learner's saved work.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSource {
    pub id: String,
    pub kind: String,
    pub format: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
    pub source_label: String,
    pub created_at: i64,
}

impl ArtifactSource {
    /// A copy for a course that is there already.
    pub fn copy(&self, id: String, lesson: Option<String>) -> Artifact {
        Artifact {
            id,
            kind: self.kind.clone(),
            format: self.format.clone(),
            title: cut(&self.title, 240).to_owned(),
            description: self.description.as_deref().map(|text| cut(text, 2_000).to_owned()),
            content: self.content.clone(),
            lesson_id: lesson,
            source_id: self.source_id.clone(),
            source_session_id: self.source_session_id.clone(),
            updated_at: String::new(),
            updated_by: String::new(),
            rest: Rest::new(),
        }
    }

    pub fn is_too_large(&self) -> bool {
        length(&self.content) > check::MAX_ARTIFACT
    }
}

/// What a new course starts with.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct New {
    pub title: String,
    pub description: String,
    pub outcomes: Vec<String>,
    pub modules: Vec<Module>,
    pub cards: Vec<Card>,
    pub artifacts: Vec<Artifact>,
    pub assignments: Vec<super::Assignment>,
    pub settings: Settings,
}

/// What the learner chose for it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Choice {
    pub title: Option<String>,
    pub description: Option<String>,
    pub plans: Vec<ChosenPlan>,
    pub decks: Vec<Deck>,
    pub artifacts: Vec<ArtifactSource>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChosenPlan {
    pub source: PlanSource,
    /// The sections that they want of it, or nothing for all.
    pub module_ids: Option<Vec<String>>,
}

/// `trim().slice(0, limit)`
fn compact(text: &str, limit: usize) -> String {
    cut(trim(text), limit).to_owned()
}

fn or(text: String, otherwise: impl FnOnce() -> String) -> String {
    if text.is_empty() { otherwise() } else { text }
}

fn slug(text: &str, limit: usize) -> String {
    let plain = text.nfkd().filter(|letter| !('\u{300}'..='\u{36f}').contains(letter));
    let mut slug = String::new();
    let mut was_other = false;
    for letter in plain {
        let fits = letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-');
        if fits {
            slug.push(letter);
        } else if !was_other {
            slug.push('_');
        }
        was_other = !fits;
    }
    cut(slug.trim_matches('_'), limit).to_owned()
}

/// A name for a part of a course that says where it came from.
pub fn safe_id(prefix: &str, parts: &[&str]) -> String {
    let slug = or(slug(&parts.join("_"), 95_usize.saturating_sub(prefix.len()).max(2)), || "item".to_owned());
    cut(&format!("{prefix}_{slug}"), 96).to_owned()
}

fn unique(texts: impl IntoIterator<Item = impl AsRef<str>>, limit: usize) -> Vec<String> {
    let mut known = HashSet::new();
    let texts = texts.into_iter().map(|text| trim(text.as_ref()).to_owned());
    texts.filter(|text| !text.is_empty() && known.insert(text.clone())).take(limit).collect()
}

/// The steps without others inside them, each with those around it.
fn leaves<'a>(item: &'a PlanItem, parents: &[&'a PlanItem]) -> Vec<(&'a PlanItem, Vec<&'a PlanItem>)> {
    if item.children.is_empty() {
        return vec![(item, parents.to_vec())];
    }
    let parents = [parents, &[item]].concat();
    item.children.iter().flat_map(|child| leaves(child, &parents)).collect()
}

fn reading(item: &PlanItem, parents: &[&PlanItem], titles: &HashMap<&str, &str>) -> String {
    let mut sections = Vec::new();
    sections.extend(item.detail.as_deref().map(trim).filter(|detail| !detail.is_empty()).map(ToOwned::to_owned));
    let context: Vec<_> =
        parents.iter().skip(1).map(|parent| parent.title.as_str()).filter(|t| !t.is_empty()).collect();
    if !context.is_empty() {
        sections.push(format!("Course path: {} → {}.", context.join(" → "), item.title));
    }
    let before = unique(item.depends_on.iter().filter_map(|id| titles.get(id.as_str())), 12);
    if !before.is_empty() {
        sections.push(format!("Complete first: {}.", before.join(", ")));
    }
    if !item.outcomes.is_empty() {
        let lines: Vec<_> = unique(&item.outcomes, 8).into_iter().map(|outcome| format!("• {outcome}")).collect();
        sections.push(format!("Evidence of completion:\n{}", lines.join("\n")));
    }
    let otherwise =
        || format!("Work through {} and record the questions or examples that need another pass.", item.title);
    compact(&or(sections.join("\n\n"), otherwise), 120_000)
}

/// A course made of one plan: each section a module, each step a lesson.
pub fn from_plan(source: &PlanSource) -> New {
    fn name<'a>(items: &'a [PlanItem], titles: &mut HashMap<&'a str, &'a str>) {
        for item in items {
            titles.insert(&item.id, &item.title);
            name(&item.children, titles);
        }
    }
    let mut titles = HashMap::new();
    name(&source.items, &mut titles);
    let id = |prefix: &str, item: &PlanItem, index: usize| {
        let name = if item.id.is_empty() { &item.title } else { &item.id };
        let slug = or(slug(name, 64), || "step".to_owned());
        cut(&format!("{prefix}_{}_{slug}", index + 1), 96).to_owned()
    };
    let detail = |item: &PlanItem| compact(item.detail.as_deref().unwrap_or_default(), 2_000);
    let mut count = 0;
    let mut lesson = |item: &PlanItem, parents: &[&PlanItem]| {
        count += 1;
        Lesson {
            id: id("lesson", item, count - 1),
            title: or(compact(&item.title, 240), || format!("Lesson {count}")),
            summary: detail(item),
            estimated_minutes: item.estimated_minutes,
            objectives: unique(&item.outcomes, 16),
            reading: reading(item, parents, &titles),
            exercise: None,
            material_ids: Vec::new(),
            card_ids: Vec::new(),
            rest: Rest::new(),
        }
    };
    let modules = source.items.iter().take(48).enumerate().map(|(index, item)| Module {
        id: id("module", item, index),
        title: or(compact(&item.title, 240), || format!("Module {}", index + 1)),
        description: detail(item),
        lessons: leaves(item, &[]).into_iter().take(64).map(|(leaf, parents)| lesson(leaf, &parents)).collect(),
        rest: Rest::new(),
    });
    let modules = modules.collect();
    let outcomes = source.items.iter().flat_map(|item| {
        let own = item.outcomes.iter();
        own.chain(leaves(item, &[]).into_iter().flat_map(|(leaf, _)| &leaf.outcomes)).collect::<Vec<_>>()
    });
    let overview = source.overview.clone().unwrap_or_default();
    let about = || format!("Course created from the “{}” study plan in Keating chat.", source.title);
    New {
        title: or(compact(&source.title, 240), || "Untitled course".to_owned()),
        description: compact(&or(overview, about), 4_000),
        outcomes: unique(outcomes, 24),
        modules,
        ..New::default()
    }
}

/// One new course out of everything that was chosen.
pub fn assemble(choice: &Choice) -> Result<New, String> {
    if let Some(large) = choice.artifacts.iter().find(|artifact| artifact.is_too_large()) {
        return Err(format!(
            "“{}” is too large to copy into a new course. Create the course first, then add it as a document or image \
             upload.",
            large.title
        ));
    }
    let number = |index: usize| (index + 1).to_string();
    let modules = choice.plans.iter().enumerate().flat_map(|(plan, chosen)| {
        let mut source = chosen.source.clone();
        if let Some(ids) = &chosen.module_ids {
            source.items.retain(|item| ids.contains(&item.id));
        }
        let modules = from_plan(&source).modules.into_iter().enumerate();
        modules.map(move |(module, entry)| {
            let lessons = entry.lessons.into_iter().enumerate().map(|(index, mut lesson)| {
                lesson.id = safe_id("lesson", &[&number(plan), &number(module), &number(index), &lesson.title]);
                lesson
            });
            Module {
                id: safe_id("module", &[&number(plan), &number(module), &entry.title]),
                lessons: lessons.collect(),
                ..entry
            }
        })
    });
    let modules: Vec<_> = modules.take(48).collect();
    let cards = choice.decks.iter().enumerate().flat_map(|(deck, entry)| {
        entry.cards.iter().enumerate().map(move |(index, card)| {
            let tags = unique(card.tags.iter().flatten(), 24);
            Card {
                id: safe_id("card", &[&number(deck), &number(index), &card.id]),
                front: cut(&card.front, 10_000).to_owned(),
                back: cut(&card.back, 20_000).to_owned(),
                tags: tags.iter().map(|tag| cut(tag, 64).to_owned()).collect(),
                ..Card::empty()
            }
        })
    });
    let artifacts = choice.artifacts.iter().take(1_000).enumerate().map(|(index, artifact)| {
        let source = artifact.source_id.as_ref().unwrap_or(&artifact.id);
        artifact.copy(safe_id("artifact", &[&number(index), &artifact.kind, source]), None)
    });
    let first = choice.plans.first().map(|chosen| &chosen.source);
    let or_first = |own: &Option<String>, of_plan: Option<&String>, limit: usize, otherwise: &str| {
        let own = compact(own.as_deref().unwrap_or_default(), limit);
        let of_plan = || of_plan.map(|text| cut(text, limit).to_owned()).unwrap_or_default();
        or(or(own, of_plan), || otherwise.to_owned())
    };
    Ok(New {
        title: or_first(&choice.title, first.map(|plan| &plan.title), 240, "Untitled course"),
        description: or_first(
            &choice.description,
            first.and_then(|plan| plan.overview.as_ref()),
            4_000,
            "A course ready to assemble.",
        ),
        outcomes: unique(choice.plans.iter().flat_map(|chosen| from_plan(&chosen.source).outcomes), 24),
        modules,
        cards: cards.take(MAX_CARDS).collect(),
        artifacts: artifacts.collect(),
        ..New::default()
    })
}

impl Card {
    pub fn empty() -> Self {
        Self {
            id: String::new(),
            front: String::new(),
            back: String::new(),
            tags: Vec::new(),
            lesson_id: None,
            updated_at: String::new(),
            updated_by: String::new(),
            rest: Rest::new(),
        }
    }
}

impl New {
    /// The course itself. `ids` are for the course and for the first line of what happened in it.
    pub fn course(mut self, account: &str, name: &str, ids: (String, String), now: &str) -> Result<Course, String> {
        check::details(&mut self.title, &mut self.description, &mut self.outcomes)?;
        self.modules.iter_mut().try_for_each(check::module)?;
        self.cards.retain(|card| !is_blank(&card.front) && !is_blank(&card.back));
        self.cards.iter_mut().try_for_each(check::card)?;
        self.artifacts.iter_mut().try_for_each(check::artifact)?;
        self.assignments.iter_mut().try_for_each(check::assignment)?;
        let stamps = (self.cards.iter_mut().map(|card| (&mut card.updated_at, &mut card.updated_by)))
            .chain(self.artifacts.iter_mut().map(|artifact| (&mut artifact.updated_at, &mut artifact.updated_by)))
            .chain(self.assignments.iter_mut().map(|work| (&mut work.updated_at, &mut work.updated_by)));
        for (at, by) in stamps {
            now.clone_into(at);
            account.clone_into(by);
        }
        let (now, account) = (now.to_owned(), account.to_owned());
        let owner = Member {
            account_id: account.clone(),
            display_name: name.to_owned(),
            role: Role::Owner,
            teacher_access: TeacherAccess::Full,
            joined_at: now.clone(),
            progress: Progress {
                active_lesson_id: None,
                completed_lesson_ids: Vec::new(),
                last_active_at: now.clone(),
                rest: Rest::new(),
            },
            rest: Rest::new(),
        };
        let created = Activity {
            id: ids.1,
            kind: "course-created".to_owned(),
            account_id: account.clone(),
            message: "Created the course".to_owned(),
            lesson_id: None,
            created_at: now.clone(),
            rest: Rest::new(),
        };
        let course = Course {
            schema_version: 1,
            id: ids.0,
            title: self.title,
            description: self.description,
            outcomes: self.outcomes,
            owner_account_id: account,
            created_at: now.clone(),
            updated_at: now,
            revision: 0,
            modules: self.modules,
            materials: Vec::new(),
            cards: self.cards,
            artifacts: self.artifacts,
            assignments: self.assignments,
            members: vec![owner],
            shared_notes: Vec::new(),
            submissions: Vec::new(),
            assignment_submissions: Vec::new(),
            comments: Vec::new(),
            reactions: Vec::new(),
            activity: vec![created],
            settings: self.settings,
            rest: Rest::new(),
        };
        course.fits()?;
        Ok(course)
    }
}

/// The name of a deck as a tag. Anki puts decks into decks with "::", and only the last one is worth carrying.
pub fn deck_tag(title: &str) -> String {
    let leaf = trim(title.rsplit("::").next().unwrap_or(title)).to_lowercase();
    let words = leaf.split(|letter: char| !(letter.is_ascii_lowercase() || letter.is_ascii_digit()));
    cut(&words.filter(|word| !word.is_empty()).collect::<Vec<_>>().join("-"), 64).to_owned()
}

/// The decks with their names as tags on their cards, for a course that takes them whole.
pub fn with_deck_tags(mut decks: Vec<Deck>) -> Vec<Deck> {
    for deck in &mut decks {
        let tag = deck_tag(&deck.title);
        if tag.is_empty() {
            continue;
        }
        for card in &mut deck.cards {
            let mut known = HashSet::new();
            let tags = card.tags.iter().flatten().cloned().chain([tag.clone()]);
            card.tags = Some(tags.filter(|tag| known.insert(tag.clone())).take(24).collect());
        }
    }
    decks
}

/// What a deck brings to a course that has cards already.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Selection {
    pub cards: Vec<Card>,
    /// In the course already, or twice in the file.
    pub duplicates: usize,
    /// More than a course can hold.
    pub overflow: usize,
}

impl Selection {
    /// `3 cards ready · 2 already in this course`
    pub fn summary(&self, decks: usize) -> String {
        let count = self.cards.len();
        let mut parts = vec![format!("{count} card{} ready", if count == 1 { "" } else { "s" })];
        parts.extend((self.duplicates > 0).then(|| format!("{} already in this course", self.duplicates)));
        parts.extend((self.overflow > 0).then(|| format!("{} over the course card limit", self.overflow)));
        parts.extend((decks > 1).then(|| format!("{decks} decks")));
        parts.join(" · ")
    }
}

fn card_id(deck: &Deck, card: &cards::Card) -> String {
    let card_json = serde_json::to_value(card).unwrap_or_default();
    let anki = &card_json["anki"];
    let said = |value: &Value| value.as_str().map_or_else(|| value.to_string(), ToOwned::to_owned);
    let identity = match (anki["noteGuid"].as_str().filter(|guid| !guid.is_empty()), &anki["cardId"]) {
        (Some(guid), id) => format!("note:{guid}:card:{}", said(id)),
        (None, Value::Null) => format!("{}:{}", deck.id, card.id),
        (None, id) => format!("deck:{}:card:{}", said(&anki["deckId"]), said(id)),
    };
    format!("card_anki_{}", hash(&identity))
}

/// The cards of decks that a course does not have yet, so that a deck that comes a second time doubles nothing.
pub fn cards_from_decks(decks: &[Deck], existing: &[Card], lesson: Option<&str>) -> Selection {
    let print = |front: &str, back: &str| (trim(front).to_lowercase(), trim(back).to_lowercase());
    let mut seen: HashSet<_> = existing.iter().map(|card| print(&card.front, &card.back)).collect();
    let ids: HashSet<_> = existing.iter().map(|card| card.id.as_str()).collect();
    let room = MAX_CARDS.saturating_sub(existing.len());
    let mut selection = Selection { cards: Vec::new(), duplicates: 0, overflow: 0 };
    let mut added = 0;
    for deck in decks {
        let tag = deck_tag(&deck.title);
        for card in &deck.cards {
            let (front, back) = (compact(&card.front, 10_000), compact(&card.back, 20_000));
            if front.is_empty() || back.is_empty() {
                continue;
            }
            let print = print(&front, &back);
            if seen.contains(&print) {
                selection.duplicates += 1;
                continue;
            }
            let id = card_id(deck, card);
            let is_new = !ids.contains(id.as_str());
            if is_new && added >= room {
                selection.overflow += 1;
                continue;
            }
            added += usize::from(is_new);
            seen.insert(print);
            let tags = card.tags.iter().flatten().chain((!tag.is_empty()).then_some(&tag));
            let tags = unique(tags.map(|tag| cut(trim(tag), 64)), 24);
            selection.cards.push(Card {
                id,
                front,
                back,
                tags,
                lesson_id: lesson.map(ToOwned::to_owned),
                ..Card::empty()
            });
        }
    }
    selection
}
