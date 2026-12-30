use std::{iter, sync::Arc};

use keating_cases::{gives, hold};
use keating_contracts::interactive::{
    Tone,
    equation::{EquationRun, Id, Line, Move, MoveKind, NOWHERE, Node, Spot, Workbench},
};
use serde_json::{Map, Value, json};

use crate::{accepted, changes_in};

fn open(config: &Map<String, Value>) -> EquationRun {
    EquationRun::new(Arc::new(Workbench::read(config).expect("these settings can be read")))
}

/// Every node of a line with its place: the whole first, then its parts.
fn places(line: &Line) -> Vec<(Id, String)> {
    fn visit(node: &Node, place: String, found: &mut Vec<(Id, String)>) {
        assert!(found.iter().all(|(id, _)| *id != node.id), "a node stands twice in one line");
        found.push((node.id, place.clone()));
        for (at, part) in node.parts().into_iter().enumerate() {
            visit(part, format!("{place}.{at}"), found);
        }
    }
    let mut found = vec![];
    visit(&line.left, "left".into(), &mut found);
    if let Some(right) = &line.right {
        visit(right, "right".into(), &mut found);
    }
    found
}

/// The moves of a line by what the learner takes in hand, each with the place where that stands.
fn offers(run: &EquationRun) -> Vec<(String, &Move)> {
    let places = places(run.line());
    let place = |id: Id| places.iter().find(|(own, _)| *own == id).map(|(_, place)| place.clone());
    run.moves().iter().map(|one| (place(one.subject).expect("it stands in the line"), one)).collect()
}

fn offered(run: &EquationRun) -> Vec<String> {
    let places = places(run.line());
    let place = |id: &Id| &*places.iter().find(|(own, _)| own == id).expect("it stands in the line").1;
    let spot = |one: &Move| match &one.spot {
        Spot::There => "there".into(),
        Spot::Past { nodes, is_left } => {
            let nodes = nodes.iter().map(place).collect::<Vec<_>>().join(" ");
            format!("{} past {nodes}", if *is_left { "left" } else { "right" })
        }
        Spot::On(node) => format!("on {} with {}", place(node), place(&one.carries)),
        Spot::Over(node) => format!("over {}", place(node)),
        Spot::Below(node) => format!("below {}", place(node)),
        Spot::BelowOrEdge(node) => format!("below-or-parens {}", place(node)),
        Spot::Before(node) => format!("before {}", place(node)),
        Spot::After(node) => format!("after {}", place(node)),
        Spot::LeftOf(node) => format!("left of {}", place(node)),
    };
    let nodes = |line: &Line| {
        let old = |(id, _)| places.iter().position(|(old, _)| *old == id).map_or(".".into(), |place| place.to_string());
        self::places(line).into_iter().map(old).collect::<Vec<_>>().join(" ")
    };
    let words = |(held, one): (String, &Move)| {
        [held, spot(one), one.label.clone(), one.does.clone(), one.line.text(), nodes(&one.line)].join(" | ")
    };
    offers(run).into_iter().map(words).collect()
}

fn menu(run: &EquationRun) -> Vec<String> {
    let name = |one: &Move| match one.kind {
        MoveKind::Slip(_) => one.label.clone(),
        _ => format!("{} → {}", one.label, one.line.text()),
    };
    run.menu().iter().map(name).collect()
}

fn moves(config: &Map<String, Value>) -> Value {
    let mut run = open(config);
    json!({
        "title": run.bench().title,
        "task": run.bench().task(),
        "line": run.line().text(),
        "offered": offered(&run),
        "menu": menu(&run),
        "hint": run.hint(),
    })
}

struct Game {
    run: EquationRun,
    said: String,
    preview: String,
    shared: Value,
}

impl Game {
    fn step(&mut self, step: &Value) {
        self.shared = Value::Null;
        self.preview.clear();
        let run = &mut self.run;
        let number = |value: &Value| value.as_u64().unwrap() as usize;
        let said = match step {
            Value::Array(step) => {
                let offers = offers(run).into_iter().filter(|(held, _)| *held == step[0]);
                let one = offers.map(|(_, one)| one.clone()).nth(number(&step[1]));
                one.and_then(|one| {
                    self.preview = match one.kind {
                        MoveKind::Stay => NOWHERE.to_owned(),
                        _ => format!("→{}{}", one.line.text(), one.does),
                    };
                    run.make(&one)
                })
            }
            Value::Object(step) => match step.iter().next().unwrap() {
                (name, place) if name == "menu" => {
                    run.menu().get(number(place)).cloned().and_then(|one| run.make(&one))
                }
                (name, place) if name == "answer" => run.choose(number(place)),
                (_, place) => run.rewind(number(place)),
            },
            step => match step.as_str().unwrap() {
                "Hint" => run.hint(),
                "Undo" => run.undo(),
                "Start over" => Some(run.restart()),
                "Share" => {
                    self.shared = json!(run.share());
                    None
                }
                step => panic!("there is no button {step}"),
            },
        };
        self.said = said.unwrap_or(std::mem::take(&mut self.said));
    }

    fn look(&self) -> Value {
        let run = &self.run;
        let note = run.finding().map(|finding| {
            let tone = match finding.tone {
                Tone::Plain => "info",
                Tone::Good if run.is_done() => "done",
                Tone::Good => "ok",
                Tone::Warning => "slip",
            };
            json!({"tone": tone, "head": finding.head, "body": finding.body})
        });
        // The web app has no Undo for a question on the first line.
        let can_undo = run.can_undo() && run.cursor() > 0;
        let buttons = [(run.can_hint(), "Hint"), (can_undo, "Undo"), (run.has_begun(), "Start over")];
        json!({
            "line": run.line().text(),
            "done": run.is_done(),
            "preview": self.preview,
            "count": run.count(),
            "guide": run.guide(),
            "note": note,
            "question": run.choice().filter(|_| run.finding().is_none()).map(|choice| &choice.question),
            "answers": run.choice().map_or(vec![], |choice| choice.answers.clone()),
            "lines": (0..run.steps().len()).map(|step| run.step_name(step)).collect::<Vec<_>>(),
            "said": self.said,
            "buttons": buttons.into_iter().filter(|(is_there, _)| *is_there).map(|(_, name)| name).collect::<Vec<_>>(),
            "shared": self.shared,
        })
    }
}

fn played(config: &Map<String, Value>, steps: &[Value]) -> Value {
    let mut game = Game { run: open(config), said: String::new(), preview: String::new(), shared: Value::Null };
    let first = game.look();
    let looks = steps.iter().map(|step| {
        game.step(step);
        game.look()
    });
    let looks = changes_in(iter::once(first).chain(looks));
    json!({"looks": looks, "menu": menu(&game.run)})
}

fn run(expression: &str, goal: &str, more: Value) -> EquationRun {
    let mut config = json!({"expression": expression, "goal": goal});
    config.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    open(config.as_object().unwrap())
}

/// Makes the first move of the list whose name begins like this.
fn choose(run: &mut EquationRun, name: &str) -> String {
    let one = run.menu().iter().find(|one| one.label.starts_with(name)).unwrap_or_else(|| panic!("no {name}")).clone();
    run.make(&one).unwrap()
}

/// What the web app says wrongly in rare cases.
#[test]
fn every_reason_fits_the_line() {
    // The letter that changes is the one of the term.
    let mut several = run("12a - 18b + 30", "factor", json!({}));
    let said = choose(&mut several, "Combine −18b and 30");
    assert!(
        said.contains("−18b changes when b changes; 30 stays put. At b = 3, −18b + 30 is −24, but 12b is 36."),
        "{said}"
    );

    // At x = 1 both would be the same.
    let mut one = run("3x - 5 = x - 3", "isolate", json!({}));
    let said = choose(&mut one, "Combine 3x and −5");
    assert!(said.contains("At x = 2, 3x − 5 is 1, but −2x is −4. The"), "{said}");

    // At x = 0 the line stays true with the wrong sign.
    let mut zero = run("5x + 3 = 2x + 3", "isolate", json!({"fadeAfter": 0}));
    choose(&mut zero, "Move 2x to the left");
    let said = zero.choose(0).unwrap();
    assert!(
        said.ends_with(". Clearing 2x from the right means subtracting 2x from both sides, so it arrives as −2x."),
        "{said}"
    );

    for (count, name) in [(3, "Cube each term"), (4, "Raise each term to the power 4")] {
        let mut power = run(&format!("(x + 1)^{count}"), "expand", json!({}));
        let said = choose(&mut power, name);
        assert!(said.contains(&format!("Drag the {count} down under the bracket to write the power out.")), "{said}");
    }
}

#[test]
fn what_is_shared_is_whole() {
    // The factor may stand behind the bracket.
    let mut factored = run("6x + 9", "factor", json!({}));
    choose(&mut factored, "Take out");
    factored.choose(1);
    let last = factored.moves().iter().find(|one| one.label == "Put 3 last").unwrap().clone();
    factored.make(&last);
    assert!(factored.is_done() && factored.menu().is_empty());
    assert!(
        factored
            .share()
            .unwrap()
            .analysis
            .contains("6x + 9 = (2x + 3)·3. 3 is the largest number that goes into 6 and 9")
    );

    // The guess has a letter of its own.
    let mut guessed = run("3x + 2y - x", "simplify", json!({"compareWith": "2x + z"}));
    choose(&mut guessed, "Combine 3x and −x");
    let analysis = guessed.share().unwrap().analysis;
    assert!(analysis.contains("At x = 2, y = 3, z = 5: 3x + 2y − x = 10, but 2x + z = 9."), "{analysis}");
}

#[test]
fn a_question_is_taken_back_first() {
    let mut run = run("3x - 5 = x + 7", "isolate", json!({"fadeAfter": 0}));
    choose(&mut run, "Move −5");
    assert_eq!(run.choice().unwrap().answers, ["+5", "−5"]);
    assert!(run.moves().is_empty() && run.menu().is_empty() && !run.can_hint());
    // A wrong answer leaves the question.
    run.choose(1);
    assert!(run.choice().is_some() && run.finding().unwrap().tone == Tone::Warning);
    assert_eq!(run.undo().unwrap(), "Back to line 1: 3x − 5 = x + 7.");
    assert!(run.choice().is_none() && !run.can_undo());
    // A move of a line that is gone does nothing.
    let old = run.moves()[1].clone();
    choose(&mut run, "Move 7");
    run.choose(1);
    assert_eq!(run.make(&old), None);
}

#[test]
fn an_equation_is_changed_move_by_move_like_on_the_web() {
    hold("equation", |call, args, _| match call {
        "accepted" => gives(accepted(args, Workbench::read)),
        "moves" => gives(moves(&args.get(0))),
        "played" => {
            let (config, games) = (args.get::<Map<String, Value>>(0), args.get::<Vec<Vec<Value>>>(1));
            gives(games.iter().map(|steps| played(&config, steps)).collect::<Vec<_>>())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
