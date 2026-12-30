//! Holds the lesson code to what was recorded from the web app.

use keating_cases::{gives, hold};
use keating_contracts::{
    document::Document,
    openui::{
        self, Form, ProblemKind, Retention, Scope, Segment, Settings, segments, shown,
        tags::{self, Part, TagKind},
    },
    review_notice::Notice,
    text,
};
use serde_json::{Value, json};

mod changes;

fn scope(value: &Value) -> Scope {
    let name = |field: &str| value[field].as_str().unwrap().to_owned();
    let former = value["formerMessageIds"].as_array().into_iter().flatten();
    let former = former.map(|name| name.as_str().unwrap().to_owned()).collect();
    Scope { session: name("sessionId"), message: name("messageId"), former }
}

fn segment(segment: &Segment) -> Value {
    match segment {
        Segment::Text(text) => json!(text),
        Segment::Block(block) => json!({
            "id": block.header.id,
            "legacyIds": block.header.legacy_ids,
            "lifecycle": block.header.retention,
            "revision": block.header.revision,
            "form": match block.form { Form::Program => "source", Form::Json => "document" },
            "source": block.source,
            "closed": block.is_closed,
        }),
    }
}

/// The lengths of the segments, for every beginning of a reply.
fn arriving(reply: &str) -> Vec<String> {
    let nowhere = Scope { session: "s".into(), message: "m".into(), ..Scope::default() };
    let ends = reply.char_indices().map(|(end, _)| end).chain([reply.len()]);
    let lengths = |segment: &Segment| match segment {
        Segment::Text(text) => format!("t{}", text::length(text)),
        Segment::Block(block) if block.is_closed => format!("B{}", text::length(block.source)),
        Segment::Block(block) => format!("b{}", text::length(block.source)),
    };
    ends.map(|end| segments::split(&reply[..end], &nowhere).iter().map(lengths).collect::<Vec<_>>().join(" ")).collect()
}

#[test]
fn replies_are_split_like_on_the_web() {
    hold("openui-segments", |call, args, _| match call {
        "segments" => {
            let (reply, scope) = (args.get::<String>(0), scope(&args.get(1)));
            gives(openui::split(&reply, &scope).iter().map(segment).collect::<Vec<_>>())
        }
        "arriving" => gives(arriving(&args.get::<String>(0))),
        "shown" => {
            let shown = shown::read(&args.get::<String>(0));
            let notice = shown.notice.map(|notice| match notice {
                Notice::Unverified => "unverified",
                Notice::Withheld => "withheld",
            });
            let sources = shown.sources.iter().map(|source| json!({"title": source.title, "url": source.url}));
            gives(json!({"notice": notice, "text": shown.text, "sources": sources.collect::<Vec<_>>()}))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn older_tags_are_found_like_on_the_web() {
    let name = |kind| match kind {
        TagKind::Quiz => "quiz",
        TagKind::Scene => "scene",
        TagKind::Question => "question",
        TagKind::Goal => "goal",
        TagKind::Image => "image",
        TagKind::QuizResult => "quiz-result",
        TagKind::QuizGrade => "quiz-grade",
        TagKind::Animation => "animation",
        TagKind::CodeExplainer => "code-explainer",
        TagKind::Deck => "deck",
        TagKind::PlanRevision => "plan-revision",
        TagKind::Interactive => "interactive",
    };
    let part = |part: &Part| match part {
        Part::Text(text) => json!({"type": "text", "content": text}),
        Part::Tag(tag) if tag.kind == TagKind::Scene => {
            json!({"type": "scene", "markdown": tag.text().unwrap_or_else(|| tag.payload.to_owned())})
        }
        Part::Tag(tag) => json!({"type": name(tag.kind), "json": tag.payload}),
    };
    hold("interactive-tags", |_, args, _| {
        gives(tags::split(&args.get::<String>(0)).iter().map(part).collect::<Vec<_>>())
    });
}

const WRITTEN_AT: &str = "2026-08-25T10:00:00.000Z";

fn compiled(source: &str) -> Result<Document, String> {
    let settings = Settings {
        id: "Lesson 1",
        revision: 2,
        retention: Retention::Resumable,
        written_at: WRITTEN_AT,
        local_clock: |local| local,
    };
    openui::compile(source, &settings).map_err(|problem| {
        let kind = match problem.kind {
            ProblemKind::Partial => "partial",
            ProblemKind::Invalid => "invalid",
            ProblemKind::Unsafe => "unsafe",
            ProblemKind::Unsupported => "unsupported",
        };
        format!("{kind}: {problem}")
    })
}

#[test]
fn programs_describe_the_same_documents_as_on_the_web() {
    hold("openui-source", |call, args, _| {
        let source: String = args.get(0);
        match call {
            "compiled" => gives(compiled(&source).map_or_else(Value::from, |document| document.json().clone())),
            "beginnings" => {
                let mut before = String::new();
                let ends = source.char_indices().map(|(end, _)| end).chain([source.len()]);
                gives(
                    ends.enumerate()
                        .filter_map(|(letters, end)| {
                            let outcome = compiled(&source[..end]);
                            let outcome =
                                outcome.map_or_else(|why| why, |document| format!("{} nodes", document.nodes.len()));
                            let is_new = outcome != before;
                            before.clone_from(&outcome);
                            is_new.then(|| format!("{letters} {outcome}"))
                        })
                        .collect::<Vec<_>>(),
                )
            }
            _ => panic!("{call} is not written in Rust"),
        }
    });
}

#[test]
fn documents_have_the_same_limits_as_on_the_web() {
    let document = |node: &Value| {
        json!({
            "schemaVersion": 1, "id": "lesson", "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["web"],
            "nodes": [node], "createdAt": WRITTEN_AT, "updatedAt": WRITTEN_AT,
        })
    };
    hold("ui-document", |call, args, _| match call {
        "accepted" if Document::read(document(&args.get(0))).is_none() => gives("The node itself is refused."),
        "accepted" => gives(changes::accepted(args, |node| Document::read(document(&node)).is_some())),
        "acceptedDocument" => gives(changes::accepted(args, |document| Document::read(document).is_some())),
        _ => panic!("{call} is not written in Rust"),
    });
}

/// An unfinished exam and a model to count with are kept under the text of their node, so its fields have to stand in
/// the order in which the web app writes them.
#[test]
fn saved_work_knows_its_activity() {
    let rules = keating_cases::contract("rules/openui-source.json");
    let documents = rules["cases"].as_array().unwrap().iter().filter(|case| case["result"]["nodes"].is_array());
    let mut count = 0;
    for case in documents {
        let Some(source) = case["args"][0].as_str() else { continue };
        let (found, wanted) = (compiled(source).unwrap(), &case["result"]["nodes"]);
        for (found, wanted) in found.json()["nodes"].as_array().unwrap().iter().zip(wanted.as_array().unwrap()) {
            let (found, wanted) =
                if wanted["mode"] == "exam" { (found, wanted) } else { (&found["model"], &wanted["model"]) };
            assert_eq!(found.to_string(), wanted.to_string());
            count += usize::from(!wanted.is_null());
        }
    }
    assert!(count > 20, "{count}");
}
