//! What a learner has already that a course can be made of. The rules of `web/src/courses/course-assembly.ts`.

use std::collections::HashMap;

use regex::Regex;
use serde_json::{Value, json};

use super::assemble::{ArtifactSource, PlanItem, PlanSource};
use crate::{
    document::plan,
    json,
    learning::plans::Plan,
    message::{Message, Role},
    openui::{Scope, Segment, split, tags},
    text::trim,
    time,
};

/// The records of the learner's work that a course can take, under the names of their stores.
pub const KINDS: [&str; 7] =
    ["lesson-plans", "lesson-maps", "animations", "verifications", "benchmarks", "evolutions", "prompt-evolutions"];

fn text<'a>(record: &'a Value, field: &str) -> &'a str {
    record[field].as_str().unwrap_or_default()
}

fn at(record: &Value, field: &str) -> i64 {
    record[field].as_f64().unwrap_or_default() as i64
}

fn titled(topic: &str, suffix: &str) -> String {
    let topic = trim(topic);
    if topic.is_empty() { suffix[..1].to_uppercase() + &suffix[1..] } else { format!("{topic} {suffix}") }
}

/// The sections of a saved plan: what stands under its headings.
fn sections(content: &str, title: &str) -> Vec<PlanItem> {
    let heading = Regex::new(r"(?m)^##\s+(.+?)\s*$").expect("the pattern is right");
    let found: Vec<_> = heading.captures_iter(content).collect();
    let item = |id: String, title: &str, detail: &str| PlanItem {
        id,
        title: title.to_owned(),
        detail: Some(trim(detail).to_owned()),
        ..PlanItem::default()
    };
    if found.is_empty() {
        return vec![item("lesson".to_owned(), title, content)];
    }
    let place = |index: usize| found.get(index).and_then(|heading| heading.get(0));
    let section = |(index, heading): (usize, &regex::Captures)| {
        let start = place(index).map_or(0, |whole| whole.end());
        let end = place(index + 1).map_or(content.len(), |whole| whole.start());
        let name = format!("Section {}", index + 1);
        let title = heading.get(1).map_or("", |title| trim(title.as_str()));
        item(format!("section_{}", index + 1), if title.is_empty() { &name } else { title }, &content[start..end])
    };
    found.iter().take(12).enumerate().map(section).collect()
}

/// One of the learner's saved plans.
pub fn saved_plan(plan: &Value) -> PlanSource {
    let or = |text: &str, otherwise: &str| if text.is_empty() { otherwise.to_owned() } else { text.to_owned() };
    let (id, topic) = (text(plan, "id"), trim(text(plan, "topic")));
    PlanSource {
        id: format!("artifact:{id}"),
        plan_id: format!("artifact_{id}"),
        title: or(topic, "Untitled lesson plan"),
        overview: Some("Saved lesson plan from Keating.".to_owned()),
        items: sections(text(plan, "content"), &or(topic, "Lesson")),
        session_id: or(text(plan, "sessionId"), "saved-artifacts"),
        session_title: "Saved lesson plans".to_owned(),
        last_modified: time::format(at(plan, "updatedAt")).unwrap_or_default(),
    }
}

/// A plan that a lesson shows the learner, as it is now.
pub fn lesson_plan(plan: &Plan) -> Option<PlanSource> {
    fn item(source: &plan::PlanItem) -> PlanItem {
        PlanItem {
            id: source.id.clone(),
            title: source.title.clone(),
            detail: source.detail.clone(),
            estimated_minutes: source.estimated_minutes.and_then(|minutes| u32::try_from(minutes).ok()),
            outcomes: source.outcomes.clone(),
            depends_on: source.depends_on.clone(),
            children: source.children.iter().map(item).collect(),
        }
    }
    let node = plan.plan()?;
    Some(PlanSource {
        id: format!("{}:{}", plan.session, node.id),
        plan_id: node.id.clone(),
        title: node.title.clone()?,
        overview: node.overview.clone(),
        items: node.items.iter().map(item).collect(),
        session_id: plan.session.clone(),
        session_title: plan.session_title.clone().unwrap_or_else(|| "Untitled lesson".to_owned()),
        last_modified: time::format(plan.changed_at()).unwrap_or_default(),
    })
}

struct Kind {
    /// In the name of the source.
    name: &'static str,
    kind: &'static str,
    format: &'static str,
    suffix: &'static str,
    description: &'static str,
    label: &'static str,
}

fn kind(store: &str, record: &Value) -> Option<Kind> {
    let of = |name, kind, format, suffix, description, label| Kind { name, kind, format, suffix, description, label };
    let is_quiz = record["metadata"]["type"] == "quiz";
    Some(match store {
        "lesson-plans" if is_quiz => of("plan", "quiz", "markdown", "quiz", "Saved quiz and answer key.", "Plans"),
        "lesson-plans" => {
            of("plan", "lesson-plan", "markdown", "lesson plan", "Saved deterministic lesson plan.", "Plans")
        }
        "lesson-maps" => of("map", "lesson-map", "mermaid", "map", "Saved concept or lesson map.", "Maps"),
        "animations" => of(
            "animation",
            "animation",
            "animation",
            "animation",
            "Saved narrated or interactive animation.",
            "Animations",
        ),
        "verifications" => of(
            "verification",
            "verification",
            "markdown",
            "verification",
            "Saved verification checklist.",
            "Verifications",
        ),
        "benchmarks" => of("benchmark", "benchmark", "markdown", "benchmark", "", "Benchmarks"),
        "evolutions" => of("evolution", "evolution", "markdown", "policy evolution", "", "Evolutions"),
        "prompt-evolutions" => {
            of("prompt-evolution", "prompt-evolution", "markdown", "prompt evolution", "", "Prompt evolutions")
        }
        _ => return None,
    })
}

/// A record of the learner's work as something for a course.
pub fn saved_work(store: &str, record: &Value) -> Option<ArtifactSource> {
    let Kind { name, kind, format, suffix, description, label } = kind(store, record)?;
    let id = text(record, "id");
    let score = |field: &str| record[field].as_f64().map(|score| format!("{score:.1}"));
    let report = text(record, "report");
    let (description, content) = match store {
        "lesson-plans" => (description.to_owned(), text(record, "content").to_owned()),
        "lesson-maps" => (description.to_owned(), text(record, "mmdContent").to_owned()),
        "verifications" => (description.to_owned(), text(record, "checklist").to_owned()),
        "animations" => {
            let mut parts = json!({
                "storyboard": record["storyboard"],
                "scene": record["scene"],
                "manifest": record["manifest"],
            });
            if let Some(renderer) = record.get("renderer").filter(|renderer| !renderer.is_null()) {
                parts["renderer"] = renderer.clone();
            }
            (description.to_owned(), json::text(&parts))
        }
        "benchmarks" => {
            let score = score("score").unwrap_or_else(|| "unknown".to_owned());
            let trace = text(record, "trace");
            let content = if trace.is_empty() {
                report.to_owned()
            } else {
                format!("{report}\n\n## Trace\n\n```text\n{trace}\n```")
            };
            (format!("Saved teaching benchmark · score {score}."), content)
        }
        "evolutions" => (
            format!("Saved policy evolution · best score {}.", score("bestScore")?),
            format!("{report}\n\n## Selected policy\n\n```json\n{}\n```", text(record, "policy")),
        ),
        _ => (
            format!("Saved prompt evolution · best score {}.", score("bestScore")?),
            format!("{report}\n\n## Evolved prompt\n\n```text\n{}\n```", text(record, "bestPrompt")),
        ),
    };
    let title = match store {
        "prompt-evolutions" => format!("{} {suffix}", text(record, "promptName")),
        _ => titled(text(record, "topic"), suffix),
    };
    let session = text(record, "sessionId");
    Some(ArtifactSource {
        id: format!("saved:{name}:{id}"),
        kind: kind.to_owned(),
        format: format.to_owned(),
        title,
        description: Some(description),
        content,
        source_id: Some(id.to_owned()),
        source_session_id: (!session.is_empty()).then(|| session.to_owned()),
        source_label: format!("Saved artifacts · {label}"),
        created_at: at(record, if store == "lesson-plans" { "updatedAt" } else { "createdAt" }),
    })
}

/// Whether a lesson can hold something for a course, going by the text that is kept to search in it.
pub fn is_worth_reading(search_text: Option<&str>) -> bool {
    let signs = ["```openui", "<keating-quiz", "<keating-image"];
    search_text.is_none_or(|text| signs.iter().any(|sign| text.contains(sign)))
}

/// The activities, quizzes and pictures of a lesson, each as it was last.
pub fn of_lesson(id: &str, title: &str, modified: i64, messages: &[Message]) -> Vec<ArtifactSource> {
    let lesson = lesson_name(trim(title));
    let source = |name: String, kind: &str, format: &str, title: String, content: String| ArtifactSource {
        id: format!("chat:{id}:{name}"),
        kind: kind.to_owned(),
        format: format.to_owned(),
        title,
        description: None,
        content,
        source_id: None,
        source_session_id: Some(id.to_owned()),
        source_label: format!("Chat · {lesson}"),
        created_at: modified,
    };
    let mut found: Vec<ArtifactSource> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut keep = |entry: ArtifactSource| match places.get(&entry.id) {
        Some(place) => found[*place] = entry,
        None => {
            places.insert(entry.id.clone(), found.len());
            found.push(entry);
        }
    };
    for (index, message) in messages.iter().enumerate() {
        if !matches!(message.role(), Role::Assistant | Role::ToolResult) {
            continue;
        }
        let text = message.texts().collect::<Vec<_>>().join("\n");
        for (place, part) in tags::split(&text).into_iter().enumerate() {
            let tags::Part::Tag(tag) = part else { continue };
            let Some(data) = tag.data() else { continue };
            match tag.kind {
                tags::TagKind::Quiz if is_quiz(&data) => {
                    let (topic, slug) = (data["topic"].as_str().unwrap_or_default(), &data["slug"]);
                    let slug = slug.as_str().unwrap_or_default().to_owned();
                    let count = data["questions"].as_array().map_or(0, Vec::len);
                    let plural = if count == 1 { "" } else { "s" };
                    let quiz =
                        source(format!("quiz:{slug}"), "quiz", "quiz", format!("{topic} quiz"), json::text(&data));
                    keep(ArtifactSource {
                        description: Some(format!("{count} interactive question{plural} from chat.")),
                        source_id: Some(slug),
                        ..quiz
                    });
                }
                tags::TagKind::Image => {
                    let drawing = |svg: &str| format!("data:image/svg+xml;charset=utf-8,{}", encoded(svg));
                    let content = data["dataUrl"].as_str().map(ToOwned::to_owned);
                    let Some(content) = content.or_else(|| data["svg"].as_str().map(drawing)) else { continue };
                    let title = data["title"].as_str().unwrap_or("Generated learning image").to_owned();
                    let name = format!("image:{}:{place}", index + 1);
                    let picture = source(name, "image", "image", title, content);
                    keep(ArtifactSource { description: data["alt"].as_str().map(ToOwned::to_owned), ..picture });
                }
                _ => {}
            }
        }
        for segment in split(&text, &Scope::reply(id, index, message.timestamp())) {
            let Segment::Block(block) = segment else { continue };
            if !block.is_closed || trim(block.source).is_empty() {
                continue;
            }
            let (kind, what) = if block.source.contains("Quiz(") {
                ("quiz", "interactive quiz")
            } else if block.source.contains("StudyPlan(") {
                ("lesson-plan", "interactive plan")
            } else {
                ("openui", "generated interaction")
            };
            let name = format!("openui:{}", block.header.id);
            let activity = source(name, kind, "openui", format!("{lesson} · {what}"), block.source.to_owned());
            keep(ArtifactSource {
                description: Some("Saved GenUI surface from Keating chat.".to_owned()),
                source_id: Some(block.header.id),
                ..activity
            });
        }
    }
    found
}

fn lesson_name(title: &str) -> &str {
    if title.is_empty() { "Untitled lesson" } else { title }
}

fn is_quiz(data: &Value) -> bool {
    data["topic"].is_string() && data["slug"].is_string() && data["questions"].as_array().is_some_and(|q| !q.is_empty())
}

/// `encodeURIComponent`
fn encoded(text: &str) -> String {
    let mut written = String::with_capacity(text.len() * 2);
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                written.push(char::from(byte));
            }
            _ => written.push_str(&format!("%{byte:02X}")),
        }
    }
    written
}
