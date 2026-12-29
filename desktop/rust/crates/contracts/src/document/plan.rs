//! Study plans, goals and decks of cards.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;

use super::{Progress, Resource};
use crate::fields::{Fields, any_text, are_distinct, id, list, one_of, record, some, text, within};

const MAX_ITEMS: usize = 256;
const MAX_DEPTH: usize = 6;

#[derive(Debug, Clone, PartialEq)]
pub struct StudyPlan {
    pub id: String,
    pub title: Option<String>,
    pub overview: Option<String>,
    /// Empty in old plans, which are one text in `resource`.
    pub items: Vec<PlanItem>,
    pub related_plans: Vec<PlanLink>,
    pub resource: Option<Resource>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanItem {
    pub id: String,
    pub title: String,
    pub detail: Option<String>,
    /// Items that come before this one.
    pub depends_on: Vec<String>,
    pub estimated_minutes: Option<u64>,
    pub outcomes: Vec<String>,
    pub status: Option<Progress>,
    pub children: Vec<PlanItem>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanLink {
    pub plan_id: String,
    pub title: String,
    pub relation: Option<Relation>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Relation {
    Prerequisite,
    FollowUp,
    Related,
}

impl StudyPlan {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let node = fields.get("id", id)?;
        let (title, overview) = (fields.raw("title"), fields.raw("overview"));
        let (items, links) = (fields.raw("items"), fields.raw("relatedPlans"));
        let resource = fields.maybe("resource", Resource::read)?;
        let Some(items) = items else {
            let words = |value: Option<&Value>| value.and_then(Value::as_str).map(ToOwned::to_owned);
            let (title, overview) = (words(title), words(overview));
            resource.as_ref()?;
            return Some(Self { id: node, title, overview, items: vec![], related_plans: vec![], resource });
        };
        let link = |value: &Value| {
            record(value, |fields| {
                Some(PlanLink {
                    plan_id: fields.get("planId", id)?,
                    title: fields.get("title", text(512))?,
                    relation: fields.maybe("relation", one_of)?,
                    detail: fields.maybe("detail", any_text(4096))?,
                })
            })
        };
        let plan = Self {
            id: node,
            title: Some(text(512)(title?)?),
            overview: overview.map_or(Some(None), |overview| any_text(8192)(overview).map(Some))?,
            items: some(12, |item| PlanItem::read(item, 0))(items)?,
            related_plans: links.map_or(Some(vec![]), list(16, link))?,
            resource,
        };
        let all: Vec<_> = plan.all_items().collect();
        let is_whole = all.len() <= MAX_ITEMS
            && are_distinct(all.iter().map(|item| item.id.as_str()))
            && are_distinct(plan.related_plans.iter().map(|link| link.plan_id.as_str()))
            && can_be_followed(&all);
        is_whole.then_some(plan)
    }

    /// Every item, each before the items inside it.
    pub fn all_items(&self) -> impl Iterator<Item = &PlanItem> {
        let mut waiting: Vec<_> = self.items.iter().rev().collect();
        std::iter::from_fn(move || {
            let item = waiting.pop()?;
            waiting.extend(item.children.iter().rev());
            Some(item)
        })
    }
}

impl PlanItem {
    fn read(value: &Value, depth: usize) -> Option<Self> {
        let item = record(value, |fields| {
            Some(Self {
                id: fields.get("id", id)?,
                title: fields.get("title", text(512))?,
                detail: fields.maybe("detail", any_text(8192))?,
                depends_on: fields.maybe("dependsOn", list(32, id))?.unwrap_or_default(),
                estimated_minutes: fields.maybe("estimatedMinutes", within(1, 600))?,
                outcomes: fields.maybe("outcomes", list(32, text(2048)))?.unwrap_or_default(),
                status: fields.maybe("status", one_of)?,
                children: match fields.raw("children") {
                    Some(_) if depth == MAX_DEPTH => return None,
                    Some(children) => some(20, |child| Self::read(child, depth + 1))(children)?,
                    None => vec![],
                },
            })
        })?;
        are_distinct(&item.depends_on).then_some(item)
    }

    pub fn is_done(&self) -> bool {
        self.status == Some(Progress::Done)
    }
}

/// Whether every item that another one waits for exists, and none waits for itself.
fn can_be_followed(items: &[&PlanItem]) -> bool {
    let mut left: HashMap<_, _> = items.iter().map(|item| (item.id.as_str(), &item.depends_on)).collect();
    let mut done = HashSet::new();
    loop {
        let ready: Vec<_> = left
            .iter()
            .filter(|(_, needs)| needs.iter().all(|need| done.contains(need.as_str())))
            .map(|(id, _)| *id)
            .collect();
        if ready.is_empty() {
            return left.is_empty();
        }
        for id in ready {
            left.remove(id);
            done.insert(id);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Goal {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub status: GoalStatus,
    pub steps: Vec<GoalStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GoalStatus {
    Active,
    Completed,
    Paused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalStep {
    pub id: String,
    pub title: String,
    pub status: Progress,
    pub success_criteria: Vec<String>,
}

impl Goal {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let step = |value: &Value| {
            record(value, |fields| {
                Some(GoalStep {
                    id: fields.get("id", id)?,
                    title: fields.get("title", text(512))?,
                    status: fields.get("status", one_of)?,
                    success_criteria: fields.maybe("successCriteria", list(32, text(1024)))?.unwrap_or_default(),
                })
            })
        };
        let goal = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            description: fields.maybe("description", any_text(4096))?,
            status: fields.get("status", one_of)?,
            steps: fields.get("steps", list(64, step))?,
        };
        are_distinct(goal.steps.iter().map(|step| step.id.as_str())).then_some(goal)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deck {
    pub id: String,
    pub title: String,
    pub topic: String,
    pub description: Option<String>,
    pub cards: Vec<Card>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub id: String,
    pub front: String,
    pub back: String,
    pub tags: Vec<String>,
}

impl Deck {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let card = |value: &Value| {
            record(value, |fields| {
                Some(Card {
                    id: fields.get("id", id)?,
                    front: fields.get("front", text(4096))?,
                    back: fields.get("back", text(8192))?,
                    tags: fields.maybe("tags", list(32, text(256)))?.unwrap_or_default(),
                })
            })
        };
        let deck = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            topic: fields.get("topic", text(512))?,
            description: fields.maybe("description", any_text(8192))?,
            cards: fields.get("cards", list(256, card))?,
        };
        are_distinct(deck.cards.iter().map(|card| card.id.as_str())).then_some(deck)
    }
}
