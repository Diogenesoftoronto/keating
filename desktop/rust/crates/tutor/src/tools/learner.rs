//! What the tutor writes down about the learner: how they like to learn, and
//! what they want to reach. The Rust version of the tools in
//! `web/src/keating/browser-tools/teaching.ts`.

use keating_contracts::{
    learning::{GOALS, goals, state::Belief},
    topic,
};
use keating_core::failure::{Result, told};
use keating_store::Store;
use serde_json::{Value, json};

use super::marked;
use crate::{
    plans::{self, Change},
    tool::{Call, Outcome},
};

pub async fn remember(store: Store, call: Call) -> Result<String> {
    let text = |name: &str| call.arguments[name].as_str().unwrap_or_default();
    let belief = Belief {
        category: text("category"),
        value: text("value"),
        is_explicit: text("source") == "explicit",
        evidence: text("evidence"),
        confidence: call.arguments["confidence"].as_f64(),
        conversation: &call.said,
    };
    let kept = store.learning().remember(belief, Some(&call.session)).await?;
    let [category, value, source, evidence] =
        ["category", "value", "source", "evidence"].map(|field| kept[field].as_str().unwrap_or_default());
    Ok(format!("Remembered {category}: {value} ({source}, from their words \"{evidence}\")."))
}

pub async fn set_goal(store: Store, call: Call) -> Result<String> {
    let title = call.text("title");
    if title.is_empty() {
        return Err(told("Error: a goal title is required."));
    }
    let mut input = call.arguments.clone();
    input["targetDate"] = input["target_date"].take();
    if call.list("steps").is_empty() {
        let topic = Some(call.text("topic")).filter(|topic| !topic.is_empty()).unwrap_or(title);
        input["steps"] = usual_steps(title, topic);
    } else {
        for step in input["steps"].as_array_mut().into_iter().flatten() {
            step["successCriteria"] = step["success_criteria"].take();
        }
    }
    let new_id = |kind: &str| format!("{kind}-{}", &keating_store::new_id().replace('-', "")[..12]);
    let making = store.learning().change(&[GOALS], |desk| {
        let mut goal = goals::build(&input, new_id, desk.now);
        goal["sessionId"] = call.session.as_str().into();
        desk.put(GOALS, goal.clone());
        Ok(goal)
    });
    let goal = making.await?;
    let progress = goals::progress(&goal);
    let first = progress.next_step.and_then(|step| step["title"].as_str());
    let first = first.map(|step| format!(" First up: {step}.")).unwrap_or_default();
    Ok(format!(
        "Created goal **{title}** with {} steps.{first} The learner can tap steps in the card below to track \
         progress.\n\n{}",
        progress.total,
        marked("keating-goal", &goal)
    ))
}

pub async fn update_goal_step(store: Store, call: Call) -> Result<String> {
    let [id, step, status] =
        ["goal_id", "step_id", "status"].map(|name| call.arguments[name].as_str().unwrap_or_default());
    if id.is_empty() || step.is_empty() {
        return Err(told("Error: goal_id and step_id are required."));
    }
    if !["not_started", "in_progress", "done"].contains(&status) {
        return Err(told("Error: status must be not_started, in_progress, or done."));
    }
    let Some(goal) = store.learning().get(GOALS, id).await? else {
        return Err(told(format!("Error: no goal found with id {id}.")));
    };
    if !goal["steps"].as_array().into_iter().flatten().any(|known| known["id"] == step) {
        return Err(told(format!("Error: goal {id} has no step {step}.")));
    }
    let goal = store.learning().set_goal_step(id, step, status).await?;
    let progress = goals::progress(&goal);
    let next = progress.next_step.and_then(|step| step["title"].as_str());
    let next = next.map_or("All steps complete! 🎉".to_owned(), |step| format!("Next: {step}"));
    Ok(format!(
        "Updated \"{}\" → {}/{} steps ({}%). {next}\n\n{}",
        goal["title"].as_str().unwrap_or_default(),
        progress.done,
        progress.total,
        progress.percent,
        marked("keating-goal", &goal)
    ))
}

/// The details name the changed plan, so that an open one can be read again.
pub async fn revise_study_plan(store: Store, call: Call) -> Result<Outcome> {
    let id = call.text("plan_document_id");
    let change = Change::read(&call.arguments).filter(|_| !id.is_empty()).ok_or_else(|| {
        told("Error: plan_document_id, a valid change, item_id, and the items that change needs are required.")
    })?;
    let name = change.name();
    let outcome = match plans::revise(&store, &call.session, id, change).await? {
        plans::Outcome::Applied { document_id, revision, is_saved } => {
            let text = if is_saved {
                format!("Plan revised ({name}); now at revision {revision}. Tell the learner what changed.")
            } else {
                format!(
                    "Plan revised ({name}) on screen, but this device could not save it yet. Keating tries again by \
                     itself. Tell the learner what changed; do not say it is saved."
                )
            };
            Outcome::text(&text).with_details(json!({ "plan": { "documentId": document_id, "revision": revision } }))
        }
        plans::Outcome::Proposed(proposal) => Outcome::text(&format!(
            "Plan change proposed ({name}); the learner sees Accept/Decline. Do not treat it as applied until they \
             accept.\n\n{}",
            marked("keating-plan-revision", &json!(proposal))
        )),
        plans::Outcome::NoPlan => return Err(told(format!("Error: no presented study plan with id {id}."))),
        plans::Outcome::DoesNotFit => {
            return Err(told(
                "Error: the change does not fit the plan (unknown item id, duplicate new id, or too many items). \
                 Nothing changed.",
            ));
        }
    };
    Ok(outcome)
}

/// What the web app knows of a topic: `resolveTopic` in `web/src/keating/core.ts`.
pub struct Topic {
    pub title: String,
    pub summary: String,
    /// What to know before.
    before: String,
    /// What is often mistaken.
    mistake: String,
    leads_to: String,
}

impl Topic {
    pub fn of(name: &str) -> Self {
        let slug = topic::slug(name);
        let known = match slug.strip_suffix("-rule").unwrap_or(&slug) {
            "derivative" => [
                "Derivative",
                "The derivative measures how a quantity changes at an instant.",
                "functions, limits, slope",
                "A derivative is not just plugging into a formula; it is an instantaneous rate of change.",
                "motion",
            ],
            "entropy" => [
                "Entropy",
                "Entropy tracks how many micro-configurations are compatible with what we observe macroscopically.",
                "probability, energy, microstate vs macrostate",
                "Entropy is not simply 'chaos'; it is a count of compatible arrangements.",
                "information theory",
            ],
            "bayes" => [
                "Bayes' Rule",
                "Bayes' rule updates beliefs when new evidence arrives.",
                "conditional probability, fractions, base rates",
                "A highly accurate test can still produce many false positives.",
                "diagnostics",
            ],
            "recursion" => [
                "Recursion",
                "Recursion solves a problem by having a function call itself on a smaller subproblem until it reaches a \
                 base case.",
                "functions, call stack, conditional branching",
                "Stack overflow is not the same as infinite recursion; it is the consequence of unbounded recursion \
                 hitting memory limits.",
                "mathematical induction",
            ],
            _ => {
                let title = topic::title(name);
                return Self {
                    summary: format!("{title} taught through intuition first, then structure, then transfer."),
                    before: "basic vocabulary, one motivating example".to_owned(),
                    mistake: format!("{title} is not just a slogan; it has structure, assumptions, and trade-offs."),
                    leads_to: "comparison".to_owned(),
                    title,
                };
            }
        };
        let [title, summary, before, mistake, leads_to] = known.map(str::to_owned);
        Self { title, summary, before, mistake, leads_to }
    }
}

/// Steps for a goal that came without any: understand, practise, build, explain.
fn usual_steps(goal: &str, topic: &str) -> Value {
    let Topic { title: topic, before, mistake, leads_to, .. } = Topic::of(topic);
    json!([
        {
            "title": format!("Foundations of {topic}"),
            "description": format!(
                "Build the vocabulary and intuition behind {topic}, shoring up prerequisites ({before})."
            ),
            "kind": "concept",
            "topic": topic,
            "successCriteria": [
                format!("Explain {topic} in your own words"),
                format!("Avoid the misconception: {mistake}"),
            ],
        },
        {
            "title": format!("Work through {topic} in practice"),
            "description": format!(
                "Solve concrete examples and exercises so {topic} becomes usable, not just familiar."
            ),
            "kind": "practice",
            "topic": topic,
            "successCriteria": [
                "Complete several worked examples with reasoning shown",
                "Score 70%+ on a timed quiz for this step",
            ],
        },
        {
            "title": format!("Build toward: {goal}"),
            "description": format!("Apply {topic} directly to a deliverable that advances \"{goal}\"."),
            "kind": "project",
            "topic": topic,
            "successCriteria": [
                format!("Produce a concrete artifact that moves \"{goal}\" forward"),
                "Identify what worked and what to improve next",
            ],
        },
        {
            "title": "Teach-back & reflect",
            "description": format!(
                "Explain what you built and how {topic} connects to {leads_to} to consolidate transfer."
            ),
            "kind": "reflection",
            "topic": topic,
            "successCriteria": [
                "Teach the concept to someone (or rubber-duck it)",
                "Name one open question to pursue next",
            ],
        },
    ])
}
