//! Makes a document out of a program. The Rust version of the mapping in
//! `packages/learner-contracts/src/openui-source.ts`: every component becomes a
//! node as JSON, and the whole is then read like any other document.

use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use super::{
    Retention, counting,
    language::{self, Element, Given, Problem, Props},
};
use crate::{
    document::{
        Citation, Document, MIN_EXAM_QUESTIONS,
        diagram::KINDS,
        expression::Expression,
        interactive::{InteractiveKind, is_config},
    },
    json,
    question::math,
    text, time,
};

/// What a clock on the learner's wall shows, turned into UTC. Both are in milliseconds since 1970.
pub type LocalClock = fn(i64) -> i64;

pub struct Settings<'a> {
    pub id: &'a str,
    pub revision: u64,
    pub retention: Retention,
    /// When the reply was written, as `time::format` writes it.
    pub written_at: &'a str,
    pub local_clock: LocalClock,
}

type Result<T> = std::result::Result<T, Problem>;

const TASK: [&str; 9] =
    ["id", "title", "brief", "criteria", "lifecycle", "estimatedMinutes", "steps", "dueAt", "availableFrom"];
const DIAGRAM: [&str; 9] =
    ["id", "title", "brief", "components", "connections", "checks", "criteria", "lifecycle", "kinds"];
const RESPONSE: [&str; 6] = ["id", "title", "brief", "criteria", "timeLimitSeconds", "lifecycle"];

/// The arguments of a component in their order. An unknown component has none.
fn fields(component: &str) -> Option<&'static [&'static str]> {
    Some(match component {
        "LearningSurface" => &["content", "title", "description", "lifecycle"],
        "Explanation" => &["markdown", "title"],
        "Callout" => &["markdown", "tone", "title"],
        "Question" => &["questions", "lifecycle", "topic", "intro"],
        "Quiz" => &["id", "topic", "questions", "lifecycle", "timeLimit"],
        "Exam" => &["id", "topic", "questions", "lifecycle", "examTimeLimit"],
        "LanguagePractice" => &["id", "title", "language", "rounds", "lifecycle"],
        "Flashcards" => &["id", "topic", "title", "cards", "lifecycle", "description"],
        "StudyPlan" => &["id", "title", "items", "lifecycle", "overview", "relatedPlans"],
        "ConceptMap" => &["code", "lifecycle", "title"],
        "SystemDesign" | "Diagram" => &DIAGRAM,
        "LearningImage" => &["src", "alt", "lifecycle", "title", "caption"],
        // Old lessons can still hold it. Tutors no longer learn about it.
        "LearningAnimation" => &["topic", "html", "lifecycle", "summary"],
        "SharedNotes" => &["id", "title", "lifecycle", "initialValue", "placeholder"],
        "AudioResponse" | "VideoResponse" => &RESPONSE,
        "Assignment" => &TASK,
        "Practice" => &["id", "title", "brief", "exercises", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"],
        "Draft" => &["id", "title", "prompt", "rubric", "lifecycle", "targetWords", "round", "dueAt", "availableFrom"],
        "Fieldwork" => {
            &["id", "title", "objective", "protocol", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"]
        }
        "Connect" => &["id", "title", "idea", "actions", "lifecycle", "estimatedMinutes", "dueAt", "availableFrom"],
        "PersonBrief" => &["id", "name", "profile", "questions", "sources", "lifecycle", "meetingAt"],
        "Simulation" => &["id", "title", "parameters", "readouts", "lifecycle", "brief"],
        "CodingChallenge" => {
            &["id", "title", "prompt", "language", "starterCode", "entrypoint", "tests", "lifecycle", "hint"]
        }
        "Lab" => &["id", "title", "brief", "adapter", "checkpoints", "lifecycle"],
        "MusicLab" => &["id", "title", "code", "lifecycle", "brief", "controls", "visualization"],
        _ if interactive(component).is_some() => &["title", "config", "brief"],
        _ => return counting::fields(component),
    })
}

fn interactive(component: &str) -> Option<InteractiveKind> {
    use InteractiveKind::*;
    Some(match component {
        "StateMachine" => StateMachine,
        "Construction" => Construction,
        "FractionLine" => FractionLine,
        "EquationWorkbench" => Equation,
        "PermutationLab" => Permutation,
        "LinkedModel" => LinkedModel,
        "SortBoard" => SortBoard,
        "DataExplorer" => DataExplorer,
        "PlanTimeline" => PlanTimeline,
        "EvidenceBoard" => EvidenceBoard,
        "Anatomy3D" => Anatomy,
        "PharmLab" => Pharmacology,
        "MethodsLab" => Methods,
        "PhysicsLab" => Physics,
        _ => return None,
    })
}

/// Makes the document that a program describes.
pub fn compile(source: &str, settings: &Settings) -> Result<Document> {
    let root = language::read(source, fields)?;
    if root.component != "LearningSurface" {
        return Err(Problem::invalid("OpenUI source has no LearningSurface root."));
    }
    let element = |item: &'_ Given| matches!(item, Given::Element(_));
    let Some(content) = root.props.list("content").filter(|items| items.iter().all(element)) else {
        return Err(Problem::invalid("OpenUI LearningSurface content is invalid."));
    };
    let elements =
        content.iter().filter_map(|item| if let Given::Element(element) = item { Some(element) } else { None });
    let nodes =
        elements.enumerate().map(|(place, element)| node(element, place, settings)).collect::<Result<Vec<_>>>()?;
    let document = json!({
        "schemaVersion": 1,
        "id": name(settings.id, "openui-document"),
        "revision": settings.revision,
        "lifecycle": "ready",
        "retention": settings.retention,
        "supportedSurfaces": ["web", "desktop", "mobile", "terminal"],
        "nodes": nodes,
        "createdAt": settings.written_at,
        "updatedAt": settings.written_at,
    });
    let document = with(
        document,
        [("title", given(root.props.filled("title"))), ("description", given(root.props.filled("description")))],
    );
    Document::read(document)
        .ok_or_else(|| Problem::invalid("Compiled OpenUI document does not satisfy the shared learner contract."))
}

/// Adds the fields that have a value.
pub(super) fn with<const COUNT: usize>(mut record: Value, optional: [(&str, Option<Value>); COUNT]) -> Value {
    if let Value::Object(fields) = &mut record {
        fields.extend(optional.into_iter().filter_map(|(name, value)| Some((name.to_owned(), value?))));
    }
    record
}

pub(super) fn given(value: Option<impl Into<Value>>) -> Option<Value> {
    value.map(Into::into)
}

const MAX_NAME: usize = 128;

/// A name that the contract accepts, made from any text.
fn name(text: &str, fallback: &str) -> String {
    let mut name = String::new();
    let mut is_after_other = false;
    for letter in text.nfkd() {
        let is_allowed = letter.is_ascii_alphanumeric() || ".-_:".contains(letter);
        if is_allowed || !is_after_other {
            name.push(if is_allowed { letter } else { '-' });
        }
        is_after_other = !is_allowed;
    }
    let name = text::cut(name.trim_matches('-'), MAX_NAME);
    if name.is_empty() { fallback } else { name }.to_owned()
}

/// The name of a part, counted from one.
fn child(parent: &str, kind: &str, place: usize) -> String {
    let number = place + 1;
    name(&format!("{parent}-{kind}-{number}"), &format!("{kind}-{number}"))
}

fn named(props: &Props, fallback: &str) -> String {
    name(props.text("id").unwrap_or(fallback), fallback)
}

/// A number that is not below zero.
fn amount(props: &Props, name: &str) -> Option<Value> {
    props.number(name).filter(|number| *number >= 0.0).map(json::number)
}

fn node(element: &Element, place: usize, settings: &Settings) -> Result<Value> {
    let props = &element.props;
    let fallback = format!("openui-node-{}", place + 1);
    let id = name(&element.name, &fallback);
    let text = |name: &str| props.text(name).unwrap_or_default();
    let titled = |fallback: &'static str| props.text("title").unwrap_or(fallback).to_owned();
    let listed = |field: &str| props.list(field).unwrap_or_default();
    let filled = |name: &str| given(props.filled(name));
    let written = |name: &str| given(props.text(name));
    let trimmed = |name: &str| given(props.text(name).map(crate::text::trim).filter(|text| !text.is_empty()));
    let questions = |is_quiz: bool| {
        listed("questions")
            .iter()
            .enumerate()
            .map(|(place, item)| question(&id, item.props(), place, is_quiz))
            .collect::<Result<Vec<_>>>()
    };
    let task = |kind, parts| task(kind, &id, props, parts, settings.local_clock);

    Ok(match element.component.as_str() {
        "Explanation" => {
            let title = props.filled("title").map(|title| format!("### {title}\n\n")).unwrap_or_default();
            json!({"type": "markdown", "id": id, "markdown": format!("{title}{}", text("markdown"))})
        }
        "Callout" => with(
            json!({"type": "callout", "id": id, "markdown": text("markdown"), "tone": props.text("tone").unwrap_or("info")}),
            [("title", filled("title"))],
        ),
        "Question" => with(
            json!({"type": "question-group", "id": id, "questions": questions(false)?}),
            [("topic", written("topic")), ("intro", written("intro"))],
        ),
        "Quiz" => with(
            json!({
                "type": "quiz", "id": named(props, &id), "title": props.text("topic").unwrap_or("Quiz"),
                "questions": questions(true)?,
            }),
            [("timeLimit", amount(props, "timeLimit"))],
        ),
        "Exam" => {
            if listed("questions").len() < MIN_EXAM_QUESTIONS {
                return Err(Problem::invalid(format!("Exam requires at least {MIN_EXAM_QUESTIONS} questions.")));
            }
            json!({
                "type": "quiz", "mode": "exam", "id": named(props, &id), "title": props.text("topic").unwrap_or("Exam"),
                "examTimeLimit": props.json("examTimeLimit").unwrap_or_else(|| 1800.into()),
                "questions": questions(true)?,
            })
        }
        "LanguagePractice" => with(
            json!({
                "type": "language-practice", "id": named(props, &id), "title": titled("Language practice"),
                "language": text("language"),
            }),
            [("rounds", props.json("rounds"))],
        ),
        "Flashcards" => {
            let card = |(place, item): (usize, &Given)| {
                let (card, fallback) = (item.props(), child(&id, "card", place));
                with(
                    json!({
                        "id": named(card, &fallback), "front": card.text("front").unwrap_or("Front"),
                        "back": card.text("back").unwrap_or("Back"),
                    }),
                    [("tags", given(card.texts("tags")))],
                )
            };
            with(
                json!({
                    "type": "deck", "id": named(props, &id), "title": titled("Flashcards"),
                    "topic": props.text("topic").unwrap_or("Study"),
                    "cards": listed("cards").iter().enumerate().map(card).collect::<Vec<_>>(),
                }),
                [("description", written("description"))],
            )
        }
        "StudyPlan" => {
            let items = listed("items").iter().enumerate().map(|(place, item)| plan_item(item.props(), place, &id));
            let links = |links: &[Given]| links.iter().enumerate().map(plan_link).collect::<Value>();
            with(
                json!({
                    "type": "study-plan", "id": named(props, &id), "title": titled("Study plan"),
                    "items": items.collect::<Vec<_>>(),
                }),
                [("overview", filled("overview")), ("relatedPlans", props.list("relatedPlans").map(links))],
            )
        }
        "ConceptMap" => {
            with(json!({"type": "concept-map", "id": id, "source": text("code")}), [("title", filled("title"))])
        }
        component @ ("Diagram" | "SystemDesign") => {
            let is_system = component == "SystemDesign";
            // The kinds of a system design are the last ones of the usual list.
            let kinds = props.json("kinds").or_else(|| is_system.then(|| KINDS[7..].into()));
            let part = |name| (name, props.json(name));
            let diagram = with(json!({}), [part("components"), part("connections"), part("checks"), ("kinds", kinds)]);
            with(
                json!({
                    "type": "task", "kind": "practice", "id": named(props, &id), "brief": text("brief"),
                    "title": titled(if is_system { "System design" } else { "Diagram" }), "diagram": diagram,
                    "submission": {"format": "text", "label": "Explain your diagram and choices"},
                }),
                [part("criteria")],
            )
        }
        "LearningImage" => json!({
            "type": "image", "id": id, "alt": props.text("alt").unwrap_or("Learning image"),
            "resource": {
                "id": name(&format!("{id}-resource"), "resource-1"), "title": titled("Learning image"), "format": "uri",
                "uri": text("src"),
            },
        }),
        "LearningAnimation" => {
            let topic = props.text("topic").unwrap_or("learning");
            let reason = format!("Open the {topic} animation in Keating web");
            json!({
                "type": "handoff", "id": id, "target": "web", "reason": props.text("summary").unwrap_or(&reason),
                "context": "This persisted interaction contains executable HTML. The portable learner contract records a \
                            trusted-surface handoff without embedding or executing that HTML.",
            })
        }
        "Simulation" => simulation(props, &named(props, &id)),
        "CodingChallenge" => with(
            json!({
                "type": "coding-challenge", "id": named(props, &id), "title": titled("Coding challenge"),
                "prompt": text("prompt"), "language": text("language"), "starterCode": text("starterCode"),
                "entrypoint": text("entrypoint"), "tests": [],
            }),
            [("tests", props.json("tests")), ("hint", filled("hint"))],
        ),
        "Lab" => with(
            json!({"type": "lab", "id": named(props, &id), "title": text("title"), "brief": text("brief")}),
            [("adapter", props.json("adapter")), ("checkpoints", props.json("checkpoints"))],
        ),
        "MusicLab" => with(
            json!({"type": "music-lab", "id": named(props, &id), "title": titled("Music lab"), "code": text("code")}),
            [
                ("brief", filled("brief")),
                ("controls", props.json("controls")),
                ("visualization", props.json("visualization")),
            ],
        ),
        component @ ("AudioResponse" | "VideoResponse") => {
            let kind = if component == "AudioResponse" { "audio" } else { "video" };
            let limit = [("timeLimitSeconds", props.json("timeLimitSeconds"))];
            let submission = json!({
                "format": "text", "label": "What would you improve on your next attempt?",
                "placeholder": "Replay your attempt, notice one thing, and explain your next step.",
                "capture": with(json!({"kind": kind}), limit),
            });
            task(
                "practice",
                TaskParts { submission: Some(submission), ..TaskParts::new("brief", "criteria", "", ["", ""]) },
            )
        }
        "Assignment" => {
            let words = ["Your submission", "Paste or describe the work you produced."];
            task("assignment", TaskParts::new("brief", "criteria", "steps", words))
        }
        "Practice" => {
            let words = ["What happened while you practised?", "Where did you get stuck, and what did you notice?"];
            task("practice", TaskParts::new("brief", "", "exercises", words))
        }
        "Draft" => {
            let words = json!({"format": "text", "label": "Your draft", "placeholder": "Write your draft here."});
            let submission = Some(with(words, [("targetWords", amount(props, "targetWords"))]));
            task("draft", TaskParts { submission, ..TaskParts::new("prompt", "rubric", "", ["", ""]) })
        }
        "Fieldwork" => {
            let words = ["Your findings", "Record what you observed, and anything that surprised you."];
            task("fieldwork", TaskParts::new("objective", "", "protocol", words))
        }
        "Connect" => {
            let words = [
                "What happened when you shared it?",
                "Where did you take it, what did people say, and what changed in your own understanding?",
            ];
            task("connect", TaskParts::new("idea", "", "actions", words))
        }
        // The meeting is the moment by which the questions are needed. The learner can still write about it later.
        "PersonBrief" => {
            let words = [
                "After you talk: what did you learn?",
                "What surprised you, what did they care about, and what will you follow up on?",
            ];
            let parts = TaskParts::new("profile", "sources", "questions", words);
            task("person", TaskParts { title: "name", due_at: "meetingAt", ..parts })
        }
        "SharedNotes" => with(
            json!({
                "type": "notes", "id": named(props, &id), "title": titled("Learner notes"), "value": text("initialValue"),
            }),
            [("placeholder", filled("placeholder"))],
        ),
        component => {
            if let Some(kind) = interactive(component) {
                // Only the outer shape. The screen that draws it knows what belongs inside.
                let Some(config) = props.json("config").filter(is_config) else {
                    let message = format!("{component} needs a JSON config object within the shared bounds.");
                    return Err(Problem::invalid(message));
                };
                let title = trimmed("title").unwrap_or_else(|| kind.title().into());
                return Ok(with(
                    json!({"type": "interactive", "id": named(props, &id), "kind": kind, "title": title, "config": config}),
                    [("brief", trimmed("brief"))],
                ));
            }
            if counting::fields(component).is_some() {
                let Some((title, model)) = counting::model(component, props) else {
                    return Err(Problem::invalid(format!("{component} needs at least one usable model entry.")));
                };
                return Ok(with(
                    json!({"type": "manipulative", "id": named(props, &id), "title": titled(title), "model": model}),
                    [("brief", trimmed("brief")), ("prompt", trimmed("prompt"))],
                ));
            }
            let message = format!("OpenUI component {component} has no shared semantic mapping.");
            return Err(Problem { kind: language::ProblemKind::Unsupported, message });
        }
    })
}

/// In which fields of a component the parts of a task stand.
struct TaskParts {
    title: &'static str,
    brief: &'static str,
    criteria: &'static str,
    items: &'static str,
    due_at: &'static str,
    /// Above the field for the learner's work, and inside it while it is empty.
    words: [&'static str; 2],
    submission: Option<Value>,
}

impl TaskParts {
    fn new(brief: &'static str, criteria: &'static str, items: &'static str, words: [&'static str; 2]) -> Self {
        Self { title: "title", brief, criteria, items, due_at: "dueAt", words, submission: None }
    }
}

fn task(kind: &str, id: &str, props: &Props, parts: TaskParts, clock: LocalClock) -> Value {
    let id = named(props, id);
    let title = props.text(parts.title).unwrap_or(match kind {
        "practice" => "Practice set",
        "draft" => "Draft",
        "fieldwork" => "Fieldwork",
        "connect" => "Share with others",
        "person" => "Person brief",
        _ => "Assignment",
    });
    let item = |(place, item): (usize, &Given)| {
        let (item, fallback) = (item.props(), child(&id, "item", place));
        with(
            json!({
                "id": named(item, &fallback),
                "title": item.text("title").map_or_else(|| format!("Step {}", place + 1), ToOwned::to_owned),
            }),
            [("detail", given(item.filled("detail")))],
        )
    };
    let items = props.list(parts.items).map(|items| items.iter().enumerate().map(item).collect::<Value>());
    let [label, placeholder] = parts.words;
    let submission =
        parts.submission.unwrap_or_else(|| json!({"format": "text", "label": label, "placeholder": placeholder}));
    let when = |name: &str| given(props.text(name).and_then(|moment| any_moment(moment, clock)));
    with(
        json!({
            "type": "task", "kind": kind, "id": id, "title": title, "brief": props.text(parts.brief).unwrap_or_default(),
            "submission": submission,
        }),
        [
            ("criteria", given(props.texts(parts.criteria).filter(|criteria| !criteria.is_empty()))),
            ("items", items),
            ("estimatedMinutes", amount(props, "estimatedMinutes")),
            ("dueAt", when(parts.due_at)),
            ("availableFrom", when("availableFrom")),
            ("round", amount(props, "round")),
        ],
    )
}

/// A moment as ISO 8601 allows it, in the way that the shared data writes it. A
/// day means its start in UTC, and a time without a zone is the learner's own.
fn any_moment(text: &str, clock: LocalClock) -> Option<String> {
    let (day, time) = text::trim(text).split_once(['T', 't', ' ']).unwrap_or((text::trim(text), ""));
    let (time, zone) = time.split_at(time.find(['Z', 'z', '+', '-']).unwrap_or(time.len()));
    let (seconds, fraction) = time.split_once('.').unwrap_or((time, "0"));
    let day = format!("{day}{}", ["-01-01", "-01", ""].get(day.len().saturating_sub(4).div_ceil(3))?);
    let seconds = format!("{seconds}{}", ["00:00:00", "", ":00", ""].get(seconds.len().div_ceil(3))?);
    let fraction = fraction.get(..3).map_or_else(|| format!("{fraction:0<3}"), ToOwned::to_owned);
    let written = time::parse(&format!("{day}T{seconds}.{fraction}Z"))?;
    let moment = match zone {
        "" if time.is_empty() => written,
        "" => clock(written),
        "Z" | "z" => written,
        _ => {
            let (sign, distance) = zone.split_at(1);
            let (hours, minutes) = distance.split_once(':').or_else(|| distance.split_at_checked(2))?;
            let millis = (hours.parse::<i64>().ok()? * 60 + minutes.parse::<i64>().ok()?) * 60_000;
            if sign == "-" { written + millis } else { written - millis }
        }
    };
    time::format(moment)
}

fn plan_item(item: &Props, place: usize, parent: &str) -> Value {
    let fallback = child(parent, "item", place);
    let id = named(item, &fallback);
    let children = item.list("children").filter(|children| !children.is_empty()).map(|children| {
        children.iter().enumerate().map(|(place, item)| plan_item(item.props(), place, &id)).collect::<Value>()
    });
    let needs =
        item.texts("dependsOn").map(|needs| needs.into_iter().map(|need| name(need, "dependency")).collect::<Value>());
    with(
        json!({"id": id, "title": item.text("title").unwrap_or("Study item"), "status": "not_started"}),
        [
            ("detail", given(item.text("detail"))),
            ("dependsOn", needs),
            ("estimatedMinutes", item.number("estimatedMinutes").map(json::number)),
            ("outcomes", given(item.texts("outcomes"))),
            ("children", children),
        ],
    )
}

fn plan_link((place, link): (usize, &Given)) -> Value {
    let (link, fallback) = (link.props(), format!("related-plan-{}", place + 1));
    let relation =
        link.text("relation").filter(|relation| matches!(*relation, "prerequisite" | "follow-up" | "related"));
    with(
        json!({
            "planId": name(link.text("planId").unwrap_or(&fallback), &fallback),
            "title": link.text("title").unwrap_or("Related plan"),
        }),
        [("relation", given(relation)), ("detail", given(link.text("detail")))],
    )
}

fn simulation(props: &Props, id: &str) -> Value {
    let parts = |name: &str| props.list(name).unwrap_or_default().iter().map(Given::props).enumerate();
    let labelled = |part: &Props, kind: &str, place: usize| {
        let label = format!("{}{} {}", kind[..1].to_uppercase(), &kind[1..], place + 1);
        let fallback = child(id, kind, place);
        with(
            json!({"id": named(part, &fallback), "label": part.text("label").unwrap_or(&label)}),
            [("unit", given(part.filled("unit")))],
        )
    };
    let parameters: Vec<_> = parts("parameters")
        .map(|(place, part)| {
            let min = part.number("min").unwrap_or(0.0);
            let max = part.number("max").filter(|max| *max > min).unwrap_or(min + 1.0);
            let value = part.number("value").unwrap_or(min).max(min).min(max);
            with(
                labelled(part, "parameter", place),
                [
                    ("min", Some(json::number(min))),
                    ("max", Some(json::number(max))),
                    ("step", part.number("step").filter(|step| *step > 0.0).map(json::number)),
                    ("value", Some(json::number(value))),
                ],
            )
        })
        .collect();
    let names: Vec<_> = parameters.iter().filter_map(|parameter| parameter["id"].as_str()).collect();
    // A number that cannot be calculated is left out. The rest of the lesson is still worth showing.
    let readouts = parts("readouts").filter_map(|(place, part)| {
        let source = part.text("expr").unwrap_or_default();
        Expression::parse(source, &names)?;
        let precision = part.number("precision").filter(|digits| digits.fract() == 0.0 && (0.0..=6.0).contains(digits));
        Some(with(
            labelled(part, "readout", place),
            [
                ("expr", Some(source.into())),
                ("precision", precision.map(json::number)),
                ("emphasis", part.flag("emphasis").filter(|is_marked| *is_marked).map(Into::into)),
            ],
        ))
    });
    with(
        json!({
            "type": "simulation", "id": id, "title": props.text("title").unwrap_or("Simulation"),
            "readouts": readouts.collect::<Vec<_>>(), "parameters": parameters,
        }),
        [("brief", given(props.filled("brief")))],
    )
}

struct Choice {
    id: String,
    label: String,
}

/// The name of the choice that an answer in the key means: by its name, or by what it says.
fn choice_named(answer: &str, choices: Option<&[Choice]>, field: &str) -> Result<String> {
    let Some(choices) = choices else { return Ok(answer.to_owned()) };
    if choices.iter().any(|choice| choice.id == answer) {
        return Ok(answer.to_owned());
    }
    let quoted = || json::text(&answer.into());
    let same: [&dyn Fn(&Choice) -> bool; 2] =
        [&|choice| choice.label == answer, &|choice| choice.label.to_lowercase() == answer.to_lowercase()];
    for is_same in same {
        let mut found = choices.iter().filter(|choice| is_same(choice));
        match (found.next(), found.next()) {
            (Some(choice), None) => return Ok(choice.id.clone()),
            (Some(_), Some(_)) => return Err(Problem::invalid(format!("{field} label {} is ambiguous.", quoted()))),
            _ => {}
        }
    }
    Err(Problem::invalid(format!("{field} value {} does not match a choice.", quoted())))
}

/// Rows that do not show their own answer. Tutors tend to write steps in the
/// right order, and matching choices beside their rows. How the rows are dealt
/// depends on nothing but the rows, so that a lesson opens the same way again
/// and a saved arrangement still fits.
fn unsolved<T>(mut rows: Vec<T>, words: impl Fn(&T) -> &str, is_solved: impl Fn(&[T]) -> bool) -> Vec<T> {
    if rows.len() < 2 || !is_solved(&rows) {
        return rows;
    }
    let written = rows.iter().map(words).collect::<Vec<_>>().join("\n");
    let mix = |state: u32, letter| (state ^ u32::from(letter)).wrapping_mul(0x0100_0193);
    let mut state = written.chars().fold(0x811c_9dc5, mix).max(1);
    for last in (1..rows.len()).rev() {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        rows.swap(last, state as usize % (last + 1));
    }
    if is_solved(&rows) {
        rows.rotate_left(1);
    }
    rows
}

/// The right order in the words of the rows. A key that no arrangement can reach
/// would call every learner wrong, so it is refused.
fn order_key(rows: &[&str], key: &[&str]) -> Result<Vec<String>> {
    let plain = |text: &str| text::collapse(text).to_lowercase();
    let mut left = rows.to_vec();
    let refused = |row: &str, why: &str| {
        let row = json::text(&row.into());
        Problem::invalid(format!("Ordering answers must name every item once: {row} {why}."))
    };
    let mut ordered = Vec::new();
    for entry in key {
        let place = left.iter().position(|row| row == entry).or_else(|| {
            let mut near =
                left.iter().enumerate().filter(|(_, row)| plain(row) == plain(entry)).map(|(place, _)| place);
            near.next().filter(|_| near.next().is_none())
        });
        let place = place.ok_or_else(|| refused(entry, "does not"))?;
        ordered.push(left.remove(place).to_owned());
    }
    left.first().map_or(Ok(ordered), |row| Err(refused(row, "is missing")))
}

/// One question. A quiz calls some of the fields by other names than a question in the conversation.
fn question(parent: &str, item: &Props, place: usize, is_quiz: bool) -> Result<Value> {
    let fallback = child(parent, "question", place);
    let id = if is_quiz {
        let own = item.text("id").map_or_else(|| format!("question-{}", place + 1), ToOwned::to_owned);
        name(&format!("{parent}-{own}"), &fallback)
    } else {
        fallback
    };
    let kind = item.text("type").unwrap_or(if is_quiz { "short_answer" } else { "choice" });
    let key = item.texts("correctAnswers");

    let (mut items, mut order) = (item.texts("items").map(Value::from), None);
    if kind == "ordering" {
        // The rows of a quiz may come as `options`, like in its other questions.
        let rows =
            ["items", "options", "choices"].into_iter().find_map(|field| item.texts(field)).or_else(|| key.clone());
        let solution = rows.as_ref().zip(key.as_ref()).map(|(rows, key)| order_key(rows, key)).transpose()?;
        items = given(match &solution {
            Some(solution) => rows.map(|rows| unsolved(rows, |row| row, |shown| shown == solution)),
            None => rows,
        });
        order = given(solution);
    }

    let choice = |(place, label): (usize, &str)| Choice { id: child(&id, "choice", place), label: label.to_owned() };
    let mut choices: Option<Vec<_>> = match item.texts(if is_quiz { "options" } else { "choices" }) {
        _ if kind == "ordering" => None,
        Some(labels) => Some(labels.into_iter().enumerate().map(choice).collect()),
        None if kind == "true_false" => Some(
            [("true", "True"), ("false", "False")]
                .map(|(value, label)| Choice {
                    id: name(&format!("{id}-{value}"), &format!("{value}-1")),
                    label: label.into(),
                })
                .into(),
        ),
        None => None,
    };
    let named = |answers: Vec<&str>, field: &str| {
        answers.into_iter().map(|answer| choice_named(answer, choices.as_deref(), field)).collect::<Result<Vec<_>>>()
    };
    let matches = item.texts("correctMatches").map(|matches| named(matches, "correctMatches")).transpose()?;
    let answer = item.text("correctAnswer");
    let problem = item.json("mathProblem").map(|problem| {
        let problem = math::Problem::read(&problem).filter(|problem| problem.accepts_key(answer.unwrap_or_default()));
        problem.ok_or_else(|| Problem::invalid("OpenUI source could not be compiled safely."))
    });
    let problem = problem.transpose()?;
    let answer = match answer {
        Some(answer) if problem.is_none() => Some(choice_named(answer, choices.as_deref(), "correctAnswer")?),
        answer => answer.map(ToOwned::to_owned),
    };
    let key = match key {
        Some(key) if kind != "ordering" => given(Some(named(key, "correctAnswers")?)),
        _ => order,
    };
    if let (Some(matches), "matching") = (&matches, kind) {
        let is_solved = |shown: &[Choice]| {
            matches.iter().enumerate().all(|(row, answer)| shown.get(row).is_some_and(|choice| choice.id == *answer))
        };
        choices = choices.map(|shown| unsolved(shown, |choice| &choice.label, is_solved));
    }

    let blank = |blank: &Given| {
        let field = |name: &'static str| (name, given(blank.props().text(name)));
        with(json!({}), [field("placeholder"), field("hint")])
    };
    let citations = item.list("citations").unwrap_or_default().iter().filter_map(Given::json);
    let citations: Vec<_> = citations.filter(|citation| Citation::read(citation).is_some()).take(8).collect();
    let words = |name: &'static str| (name, given(item.text(name)));
    let flag = |name: &'static str| (name, given(item.flag(name)));
    let number = |name: &'static str| (name, item.number(name).map(json::number));
    let prompt = match &problem {
        Some(problem) => problem.prompt(),
        None => item.text("question").unwrap_or("Question").to_owned(),
    };
    let choices = choices.map(|choices| {
        choices.into_iter().map(|choice| json!({"id": choice.id, "label": choice.label})).collect::<Value>()
    });
    let is_multiple = item.flag("multiSelect").or((kind == "multi_select").then_some(true));
    // Rows to put in order bring their key with them.
    let (order, key) = if kind == "ordering" { (key, None) } else { (None, key) };
    let question = with(
        json!({"id": id, "prompt": prompt}),
        [
            ("mathProblem", problem.map(|problem| problem.json())),
            ("kind", Some(kind.into())),
            words("header"),
            ("choices", choices),
            ("items", items),
            ("correctAnswers", order),
            ("blanks", item.list("blanks").map(|blanks| blanks.iter().map(blank).collect())),
            words("hint"),
            flag("allowText"),
            ("multiSelect", given(is_multiple)),
            flag("requireReasons"),
            words("itemLabel"),
            words("choiceLabel"),
            words("reasonLabel"),
            flag("uniqueMatches"),
            ("correctMatches", given(matches)),
            words("level"),
            ("correctAnswer", given(answer)),
            ("correctAnswers", key),
            words("explanation"),
            words("rubric"),
            number("timeLimit"),
            number("min"),
            number("max"),
            number("step"),
            ("citations", (!citations.is_empty()).then(|| citations.into())),
        ],
    );
    Ok(question)
}
