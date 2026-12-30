//! Long goals and the steps towards them. The Rust version of `shared/pedagogy/goals.ts`.

use serde_json::{Value, json};

use super::{list, text};
use crate::{number::round, text::trim, time};

const KINDS: [&str; 5] = ["concept", "practice", "project", "milestone", "reflection"];

/// How far a goal is.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress<'a> {
    pub done: usize,
    pub in_progress: usize,
    pub total: usize,
    pub percent: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_step: Option<&'a Value>,
}

pub fn progress(goal: &Value) -> Progress<'_> {
    let steps = list(goal, "steps");
    let count = |status: &str| steps.iter().filter(|step| step["status"] == status).count();
    let done = count("done");
    Progress {
        done,
        in_progress: count("in_progress"),
        total: steps.len(),
        percent: if steps.is_empty() { 0 } else { round(done as f64 / steps.len() as f64 * 100.0) as u64 },
        next_step: steps.iter().find(|step| step["status"] != "done"),
    }
}

/// Moves one step. The goal is reached when all of them are done, and open again when one is not.
pub fn advance(goal: &mut Value, step: &str, status: &str, now: i64) {
    let steps = goal["steps"].as_array_mut().map_or(&mut [][..], Vec::as_mut_slice);
    for found in steps.iter_mut().filter(|found| found["id"] == step) {
        found["status"] = status.into();
        if status == "done" {
            found["completedAt"] = time::format(now).into();
        } else if let Some(step) = found.as_object_mut() {
            step.shift_remove("completedAt");
        }
    }
    let is_reached = !steps.is_empty() && steps.iter().all(|step| step["status"] == "done");
    if is_reached {
        goal["status"] = "completed".into();
    } else if goal["status"] == "completed" {
        goal["status"] = "active".into();
    }
    goal["updatedAt"] = now.into();
}

/// A new goal from what the tutor wrote. `id` makes the names of the goal and
/// of its steps: it gets `goal`, `step1` and so on. Without steps there are none.
pub fn build(input: &Value, id: impl Fn(&str) -> String, now: i64) -> Value {
    let trimmed = |value: &Value| trim(value.as_str().unwrap_or_default()).to_owned();
    let steps = list(input, "steps").iter().filter(|step| !trimmed(&step["title"]).is_empty());
    let steps = steps.enumerate().map(|(index, step)| {
        let kind = text(step, "kind");
        let criteria = list(step, "successCriteria").iter().filter(|criterion| !trimmed(criterion).is_empty());
        let mut made = json!({
            "id": id(&format!("step{}", index + 1)),
            "order": index,
            "title": trimmed(&step["title"]),
            "description": trimmed(&step["description"]),
            "kind": if KINDS.contains(&kind) { kind } else { "concept" },
            "successCriteria": criteria.collect::<Vec<_>>(),
            "status": "not_started",
        });
        put_if_any(&mut made, "topic", trimmed(&step["topic"]));
        made
    });
    let mut goal = json!({
        "id": id("goal"),
        "title": trimmed(&input["title"]),
        "description": trimmed(&input["description"]),
        "status": "active",
        "steps": steps.collect::<Vec<_>>(),
        "createdAt": now,
        "updatedAt": now,
    });
    for field in ["motivation", "targetDate"] {
        put_if_any(&mut goal, field, trimmed(&input[field]));
    }
    goal
}

fn put_if_any(record: &mut Value, field: &str, text: String) {
    if !text.is_empty() {
        record[field] = text.into();
    }
}

/// The goal as the tutor reads it.
pub fn to_markdown(goal: &Value) -> String {
    let progress = progress(goal);
    let title = |record: &Value| text(record, "title").to_owned();
    let description = Some(text(goal, "description")).filter(|text| !text.is_empty());
    let mut lines = vec![
        format!("# Goal: {}", title(goal)),
        String::new(),
        description.unwrap_or("_(no description)_").to_owned(),
        String::new(),
        format!(
            "**Progress:** {}/{} steps ({}%) · **Status:** {}",
            progress.done,
            progress.total,
            progress.percent,
            text(goal, "status")
        ),
    ];
    let mut add = |label: &str, text: &str| {
        if !text.is_empty() {
            lines.push(format!("**{label}:** {text}"));
        }
    };
    add("Why", text(goal, "motivation"));
    add("Target", text(goal, "targetDate"));
    add("Next up", progress.next_step.map_or("", |step| text(step, "title")));
    lines.extend([String::new(), "## Curriculum".to_owned(), String::new()]);
    for step in list(goal, "steps") {
        let mark = match text(step, "status") {
            "done" => "[x]",
            "in_progress" => "[~]",
            _ => "[ ]",
        };
        let number = step["order"].as_u64().unwrap_or_default() + 1;
        lines.push(format!("### {mark} {number}. {}  _({})_", title(step), text(step, "kind")));
        lines.extend(Some(text(step, "description")).filter(|text| !text.is_empty()).map(str::to_owned));
        lines
            .extend(Some(text(step, "topic")).filter(|text| !text.is_empty()).map(|topic| format!("*Topic:* {topic}")));
        let criteria = list(step, "successCriteria");
        if !criteria.is_empty() {
            lines.push("*Success criteria:*".to_owned());
            lines.extend(criteria.iter().map(|criterion| format!("- {}", criterion.as_str().unwrap_or_default())));
        }
        lines.push(String::new());
    }
    lines.join("\n") + "\n"
}
