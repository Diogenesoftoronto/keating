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

fn scope(value: &Value) -> Scope {
    let name = |field: &str| value[field].as_str().unwrap().to_owned();
    Scope { session: name("sessionId"), message: name("messageId") }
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
    let nowhere = Scope { session: "s".into(), message: "m".into() };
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

/// Makes one change. `desktop/test/support/lessons.ts` says what a change is.
fn changed(whole: &Value, change: &[Value]) -> Value {
    let mut copy = whole.clone();
    let path = format!("/{}", change[0].as_str().unwrap().replace('.', "/"));
    let (parent, last) = path.rsplit_once('/').unwrap();
    match (copy.pointer_mut(parent).unwrap(), &change[1..]) {
        (place, [count, _]) => {
            let items = place[last].as_array_mut().unwrap();
            for index in items.len()..count.as_u64().unwrap() as usize {
                let mut item = items.last().unwrap().clone();
                for name in ["id", "planId"] {
                    if let Some(name) = item.get_mut(name) {
                        *name = format!("n{index}").into();
                    }
                }
                items.push(item);
            }
        }
        (Value::Object(fields), [value]) => drop(fields.insert(last.to_owned(), value.clone())),
        (Value::Object(fields), _) => drop(fields.shift_remove(last)),
        (Value::Array(items), [value]) => items[last.parse::<usize>().unwrap()] = value.clone(),
        (Value::Array(items), _) => drop(items.remove(last.parse().unwrap())),
        _ => panic!("there is no {path}"),
    }
    copy
}

#[test]
fn documents_have_the_same_limits_as_on_the_web() {
    let document = |node: &Value| {
        json!({
            "schemaVersion": 1, "id": "lesson", "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["web"],
            "nodes": [node], "createdAt": WRITTEN_AT, "updatedAt": WRITTEN_AT,
        })
    };
    hold("ui-document", |call, args, _| {
        let (whole, changes) = (args.get::<Value>(0), args.get::<Vec<Vec<Value>>>(1));
        let is_valid = |value: Value| match call {
            "accepted" => Document::read(document(&value)).is_some(),
            "acceptedDocument" => Document::read(value).is_some(),
            _ => panic!("{call} is not written in Rust"),
        };
        if call == "accepted" && !is_valid(whole.clone()) {
            return gives("The node itself is refused.");
        }
        let numbers = changes.iter().enumerate().filter(|(_, change)| is_valid(changed(&whole, change)));
        gives(numbers.map(|(number, _)| number).collect::<Vec<_>>())
    });
}
