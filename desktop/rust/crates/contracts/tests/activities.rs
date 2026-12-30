//! Holds what a learner does, and what is saved of it, to what was recorded from the web app.

use std::{collections::HashMap, sync::Arc};

use keating_cases::{Args, gives, hold};
use keating_contracts::{
    activity::{
        Action, Deed, ExamRun, PracticeResult, SimulationRun, Work, diagram, keep,
        message::{self, Message},
        simulation,
    },
    document::{
        Document, LanguagePractice, Manipulative, Node, Quiz, Simulation,
        diagram::{Graph, Spec},
        manipulative,
        practice::{Round, RoundTask},
        simulation::Parameter,
    },
    openui::{self, Activity, Header, Problem, ProblemKind, Retention, Settings, State},
    question::{Answer, Draft, Question, Response},
};
use serde_json::{Value, json};

mod changes;

const WRITTEN_AT: &str = "2026-08-25T10:00:00.000Z";

fn document(args: &Args, index: usize) -> Arc<Document> {
    Document::read(args.get(index)).expect("a document").into()
}

fn action(document: &Document, intent: &Value) -> Option<Action> {
    let (node_id, deed) = Deed::read_intent(intent)?;
    Action::new(document, &node_id, &deed)
}

fn header(metadata: &Value) -> Header {
    Header {
        id: metadata["id"].as_str().unwrap().to_owned(),
        legacy_ids: serde_json::from_value(metadata["legacyIds"].clone()).unwrap(),
        retention: serde_json::from_value(metadata["lifecycle"].clone()).unwrap_or_default(),
        revision: metadata["revision"].as_u64().unwrap(),
    }
}

/// What is saved under a name, given as a text or as data.
fn shelf(saved: &HashMap<String, Value>) -> impl Fn(&str) -> Option<String> {
    |name| saved.get(name).map(|value| value.as_str().map_or_else(|| value.to_string(), ToOwned::to_owned))
}

fn worked(document: Arc<Document>, steps: &[Value]) -> Value {
    let mut work = Work::new(document);
    let mut is_saved = false;
    let went: Vec<_> = steps
        .iter()
        .map(|step| {
            let now = step["now"].as_str().unwrap();
            let next = match step.get("intent") {
                Some(intent) => Deed::read_intent(intent).and_then(|(node_id, deed)| {
                    let tutor = step["sentence"].as_str().map(|sentence| ("session", sentence));
                    work.after(&node_id, &deed, now, tutor).ok()
                }),
                None => {
                    let waiting = work.waiting().next().map(|(delivery, _)| delivery.id().to_owned());
                    waiting.and_then(|id| work.delivered(&id, now))
                }
            };
            let went = next.is_some();
            is_saved |= went;
            work = next.unwrap_or_else(|| work.clone());
            went
        })
        .collect();
    json!({"went": went, "saved": is_saved.then(|| work.json())})
}

#[test]
fn a_learner_can_do_and_find_again_the_same_as_on_the_web() {
    hold("ui-action", |call, args, _| match call {
        "fitting" => {
            let (document, intents) = (document(args, 0), args.get::<Vec<Value>>(1));
            let fits = |intent: &Value| action(&document, intent).is_some_and(|action| action.fits(&document));
            gives(
                intents
                    .iter()
                    .enumerate()
                    .filter(|(_, intent)| fits(intent))
                    .map(|(place, _)| place)
                    .collect::<Vec<_>>(),
            )
        }
        "acceptedAction" => gives(changes::accepted(args, |action| Action::read(action).is_some())),
        "worked" => gives(worked(document(args, 0), &args.get::<Vec<Value>>(1))),
        "resumed" => {
            let (saved, legacy_ids) = (args.get(0), args.get::<Vec<String>>(2));
            gives(Work::resume(document(args, 1), &legacy_ids, shelf(&saved)).json())
        }
        "migrated" => {
            let (saved, source, names) = (args.get(0), args.get::<String>(1), args.get::<Value>(2));
            let header = Header { retention: Retention::Workspace, ..header(&names) };
            let settings = Settings {
                id: &header.id,
                revision: header.revision,
                retention: header.retention,
                written_at: WRITTEN_AT,
                local_clock: |local| local,
            };
            let state = State::Ready(openui::compile(&source, &settings).unwrap().into());
            let activity = Activity { header, is_program: true, source, state };
            gives(Work::open(&activity, shelf(&saved)).unwrap().document.json())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

/// A message without the whole documents in it. `worked` holds those.
fn short(message: &Message) -> Value {
    let lines: Vec<_> = message.text.split('\n').collect();
    let mut content: Value = serde_json::from_str(lines[1]).unwrap();
    assert_eq!((lines.len(), content["id"].as_str()), (3, Some(message.id.as_str())));
    let payload = content["payload"].as_object_mut().unwrap();
    let parts = ["action", "sourceDocument", "receipt"].map(|name| payload.shift_remove(name).unwrap_or_default());
    let after = &parts[2]["result"]["resultingDocument"]["revision"];
    content["revisions"] = json!([parts[1]["revision"], after]);
    content["opening"] = lines[0].into();
    content["closing"] = lines[2].into();
    content
}

#[test]
fn the_tutor_hears_the_same_as_on_the_web() {
    let now = "2026-08-25T10:05:00.000Z";
    hold("learner-message", |call, args, _| match call {
        "told" => {
            let (node_id, deed) = Deed::read_intent(&args.get(1)).unwrap();
            let (sentence, metadata) = (args.get::<String>(2), args.get::<Value>(3));
            let tutor = Some((metadata["sessionId"].as_str().unwrap(), sentence.as_str()));
            let work = Work::new(document(args, 0)).after(&node_id, &deed, now, tutor).unwrap();
            let (delivery, receipt) = work.waiting().next().unwrap();
            gives(short(&message::about(delivery, receipt, &header(&metadata), args.get(4)).unwrap()))
        }
        "askedAgain" => {
            let kind = match args.get::<String>(1).as_str() {
                "invalid" => ProblemKind::Invalid,
                "unsupported" => ProblemKind::Unsupported,
                kind => panic!("{kind}"),
            };
            let (problem, metadata) = (Problem { kind, message: args.get(0) }, args.get::<Value>(3));
            let session_id = metadata["sessionId"].as_str().unwrap();
            let asked = message::repair(&header(&metadata), session_id, &problem, args.get(2), "learner:repair-1", now);
            gives(short(&asked.unwrap()))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

fn node(node: &Value) -> Node {
    let document = json!({
        "schemaVersion": 1, "id": "lesson", "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["web"],
        "nodes": [node], "createdAt": WRITTEN_AT, "updatedAt": WRITTEN_AT,
    });
    // The names in these cases say something about keys, not about documents.
    let named = document.to_string().replace("s é", "s-1").replace("m é", "m-1");
    Document::read(serde_json::from_str(&named).unwrap()).expect("a node").nodes.remove(0)
}

fn simulation_in(args: &Args) -> Simulation {
    let Node::Simulation(simulation) = node(&args.get(0)) else { panic!() };
    simulation
}

fn manipulative_in(args: &Args) -> Manipulative {
    let Node::Manipulative(manipulative) = node(&args.get(0)) else { panic!() };
    manipulative
}

/// What is kept, as the text that stands on the shelf.
fn kept(value: &Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), ToOwned::to_owned)
}

fn view(run: &SimulationRun) -> Value {
    json!({"parameterId": run.parameter().id, "readoutId": run.readout().id})
}

fn explored(simulation: &Simulation, settings: &Value, wanted: &Value) -> Value {
    let mut run = SimulationRun::new(simulation.clone().into());
    let start = view(&run);
    for (place, parameter) in simulation.parameters.iter().enumerate() {
        if let Some(value) = settings[&parameter.id].as_f64() {
            run.set(place, value);
        }
    }
    let place = |id: &Value, usual: &Value, names: Vec<&String>| {
        names.iter().position(|name| **name == *id).or_else(|| names.iter().position(|name| **name == *usual)).unwrap()
    };
    let parameters = simulation.parameters.iter().map(|parameter| &parameter.id).collect();
    let readouts = simulation.readouts.iter().map(|readout| &readout.id).collect();
    run.show(
        place(&wanted["parameterId"], &start["parameterId"], parameters),
        place(&wanted["readoutId"], &start["readoutId"], readouts),
    );
    json!({
        "start": start,
        "key": simulation::key("Lektion é/1", "s é"),
        "saved": run.json(),
        "share": Deed::ShareSimulation(run.share()).intent("s é"),
        "curve": run.curve(),
    })
}

/// An exam from its start at 1000.
fn examined(quiz: &Quiz, steps: &[Value], end: u64) -> Value {
    let quiz = Arc::new(quiz.clone());
    let mut run = ExamRun::new(quiz.clone(), 1000);
    for step in steps {
        let at = step["at"].as_u64().unwrap();
        if let Some(place) = step.get("go") {
            run.go_to(place.as_u64().map(|place| place as usize), at);
        }
        if let Some(response) = step.get("answer") {
            let mut response = response.clone();
            if let Some(rows) = response.get_mut("rows") {
                rows.as_array_mut().unwrap().retain(|row| row["optionId"] != "");
            }
            let answer = Response::read(&response).unwrap().answer;
            run.edit(at, |question, draft| *draft = Draft::resume(question, &answer));
        }
        if step["flag"] == true {
            run.flag();
        }
    }
    let written = json!({"type": "quiz", "id": quiz.id});
    let again = ExamRun::read(quiz.clone(), &written, &run.json(&written).to_string()).expect("the exam goes on");
    assert_eq!(again.result("lesson", end), run.result("lesson", end));
    run.result("lesson", end).intent(&quiz.id)
}

#[test]
fn activities_are_used_and_kept_like_on_the_web() {
    hold("activity-use", |call, args, _| match call {
        "explored" => gives(explored(&simulation_in(args), &args.get(1), &args.get(2))),
        "resettled" => {
            let simulation = simulation_in(args);
            let run = SimulationRun::resume(simulation.into(), &kept(&args.get(1)));
            let mut found = view(&run);
            found["values"] = run.json()["values"].clone();
            gives(found)
        }
        "counted" => {
            let state = manipulative::State::read(&args.get(1)).unwrap();
            let key = keep::manipulative_key("Lektion é/1", "m é");
            gives(json!({"key": key, "saved": manipulative_in(args).keep(&state)}))
        }
        "recounted" => gives(manipulative_in(args).resume(Some(&kept(&args.get(1))))),
        "typed" => {
            let (document, node_id) = (document(args, 0), args.get::<String>(1));
            let typed = keep::typed(&document, &node_id, &args.get::<String>(2));
            gives(typed.map(|typed| {
                json!({"intent": typed.deed.intent(&node_id), "sentence": typed.sentence, "label": typed.label})
            }))
        }
        "answeredMessage" => {
            let (node, beside) = (args.get::<Value>(0), args.get::<String>(1));
            let question = Question::read(&node).expect("a question");
            gives(question.answered(&Answer::Choice { option_ids: vec!["a".to_owned()], text: Some(beside) }))
        }
        "examined" => {
            let Node::Quiz(exam) = node(&args.get(0)) else { panic!() };
            gives(examined(&exam, &args.get::<Vec<Value>>(1), args.get(2)))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn numbers_of_a_simulation_are_written_like_on_the_web() {
    let digits = |args: &Args| args.get::<Option<u64>>(1);
    hold("simulation-numbers", |call, args, _| match call {
        "formatSimulationNumber" => gives(simulation::exact(args.get(0), digits(args))),
        "formatSimulationCompact" => {
            let digits = digits(args).map_or(2, |digits| digits as usize);
            gives(simulation::compact(args.get(0), digits, args.get::<Option<String>>(2).as_deref()))
        }
        "parameterPrecision" => {
            let step = args.get::<Value>(0)["step"].as_f64();
            let (id, label) = (String::new(), String::new());
            gives(Parameter { id, label, unit: None, min: 0.0, max: 1.0, step, value: 0.0 }.digits())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

fn practice(value: &Value) -> LanguagePractice {
    let Node::LanguagePractice(practice) = node(value) else { panic!() };
    practice
}

fn round(args: &Args) -> Round {
    let practice_of_one = json!({"type": "language-practice", "id": "l", "title": "L", "language": "French", "rounds": [args.get::<Value>(0)]});
    practice(&practice_of_one).rounds.remove(0)
}

#[test]
fn language_practice_is_checked_like_on_the_web() {
    hold("language-practice", |call, args, _| match call {
        "languageReferenceAnswer" => gives(round(args).reference()),
        "languageMiss" | "checkLanguageAnswer" => {
            let (round, is_miss) = (round(args), call == "languageMiss");
            if matches!(round.task, RoundTask::WordOrder { .. }) {
                let chosen: Vec<String> = args.get(1);
                return if is_miss { gives(round.miss_order(&chosen)) } else { gives(round.accepts_order(&chosen)) };
            }
            let answer: String = args.get(1);
            if is_miss { gives(round.miss(&answer)) } else { gives(round.accepts(&answer)) }
        }
        "languageCompletion" => {
            let practice = practice(&args.get(0));
            let whole = json!({
                "type": "complete-language-practice", "nodeId": "l", "rounds": args.get::<Value>(1), "correct": 0,
                "objectiveTotal": 0, "pronunciationPracticed": 0, "totalMs": args.get::<u64>(2),
            });
            // Only the rounds are taken from this. The sums in it are wrong on purpose where they can be.
            let rounds = serde_json::from_value::<Vec<Value>>(whole["rounds"].clone()).unwrap();
            let count = |outcome: &str| rounds.iter().filter(|round| round["outcome"] == outcome).count();
            let mut whole = whole;
            whole["correct"] = count("correct").into();
            whole["objectiveTotal"] = count("correct").into();
            whole["pronunciationPracticed"] = count("practiced").into();
            let Some((_, Deed::CompleteLanguagePractice(given))) = Deed::read_intent(&whole) else { panic!() };
            let result = PracticeResult::new(&practice, given.rounds, given.total_ms);
            gives(Deed::CompleteLanguagePractice(result).intent("l"))
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

fn drawn(spec: &Spec, steps: &[Vec<String>], explanation: &str) -> Value {
    let mut graph = spec.graph.clone();
    for step in steps {
        let step: Vec<_> = step.iter().map(String::as_str).collect();
        match step[..] {
            ["add", label, kind] => _ = graph.add(label, kind),
            ["connect", from, to] => _ = graph.connect(from, to, ""),
            ["connect", from, to, label] => _ = graph.connect(from, to, label),
            ["remove", id] => graph.remove(id),
            ["disconnect", id] => graph.disconnect(id),
            _ => panic!("{step:?}"),
        }
    }
    let is_named = graph.components.iter().all(|component| !component.label.trim().is_empty());
    let again = diagram::draft(&graph, "So far").and_then(|draft| diagram::read_draft(&draft, spec));
    assert_eq!(again, (is_named && spec.has_kinds_of(&graph)).then(|| (graph.clone(), "So far".to_owned())));
    let handed_in = spec.hand_in(&graph, explanation);
    if let Ok(written) = &handed_in {
        let again = diagram::Submission::read(written, spec).unwrap();
        assert_eq!((&again.graph, again.explanation.as_str(), again.is_complete()), (&graph, explanation, true));
    }
    let is_unfinished = |problem: &str| problem.starts_with("Give every component a name");
    let handed_in = handed_in
        .unwrap_or_else(|problem| if is_unfinished(problem) { "incomplete".to_owned() } else { "rejected".to_owned() });
    json!({"graph": graph, "handedIn": handed_in})
}

#[test]
fn diagrams_are_drawn_and_handed_in_like_on_the_web() {
    hold("diagram-work", |call, args, _| {
        let spec = Spec::read(&args.get(0)).unwrap();
        match call {
            "drawn" => gives(drawn(&spec, &args.get::<Vec<Vec<String>>>(1), &args.get::<String>(2))),
            "redrawn" => gives(diagram::Submission::read(&args.get::<String>(1), &spec).map(
                |found| json!({"graph": found.graph, "checks": found.findings, "explanation": found.explanation}),
            )),
            "drawnBefore" => gives(
                diagram::read_draft(&args.get(1), &spec)
                    .map(|(graph, explanation): (Graph, String)| json!({"graph": graph, "explanation": explanation})),
            ),
            _ => panic!("{call} is not written in Rust"),
        }
    });
}
