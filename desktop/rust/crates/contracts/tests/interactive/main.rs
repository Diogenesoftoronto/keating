//! Holds the activities that a learner takes in hand to what was recorded from
//! the web app's own components: which settings they show, and what a learner
//! reads and shares after each step.

#[path = "../changes/mod.rs"]
mod changes;
mod equation;
mod manipulatives;
mod sort_board;
mod state_machine;

use keating_cases::Args;
use serde_json::{Map, Value};

/// The numbers of the changes that leave settings which can be shown.
fn accepted<T>(args: &Args, read: fn(&Map<String, Value>) -> Option<T>) -> Vec<usize> {
    changes::accepted(args, |config| config.as_object().and_then(read).is_some())
}

/// The names of the things in a list.
fn ids(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap().to_owned()).collect()
}

/// The first look whole, and of every later one what is different.
fn changes_in(looks: impl IntoIterator<Item = Value>) -> Vec<Value> {
    let mut before = Map::new();
    let new = |look: Value| {
        let Value::Object(now) = look else { panic!("a look has fields") };
        let new = now.iter().filter(|(name, value)| before.get(*name) != Some(*value));
        let new = new.map(|(name, value)| (name.clone(), value.clone())).collect();
        before = now;
        Value::Object(new)
    };
    looks.into_iter().map(new).collect()
}

/// Holds pictures to the recorded ones, of which only the first is whole. The two languages count with numbers of
/// different lengths, so a small part of a pixel does not matter.
#[track_caller]
fn hold_pictures(name: &str, draw: impl Fn(&[Value]) -> Vec<Value>) {
    let file = keating_cases::contract(&format!("rules/{name}.json"));
    let mut wrong = vec![];
    for (place, case) in keating_cases::list(&file["cases"]).iter().enumerate() {
        let (drawn, recorded) = (draw(keating_cases::list(&case["args"])), keating_cases::list(&case["result"]));
        assert_eq!(drawn.len(), recorded.len());
        let mut expected = Map::new();
        for (step, (drawn, new)) in drawn.iter().zip(recorded).enumerate() {
            expected.extend(new.as_object().unwrap().clone());
            let different = expected.iter().filter(|(part, value)| !is_near(&drawn[*part], value));
            let different: Vec<_> =
                different.map(|(part, value)| format!("{part}: {} for {value}", drawn[part])).collect();
            if !different.is_empty() {
                wrong.push(format!("case {place}, step {step}: {}", different.join("\n    ")));
                break;
            }
        }
    }
    assert!(wrong.is_empty(), "{} pictures went wrong:\n{}", wrong.len(), wrong.join("\n"));
}

fn is_near(found: &Value, expected: &Value) -> bool {
    match (found, expected) {
        (Value::Array(found), Value::Array(expected)) => {
            found.len() == expected.len()
                && found.iter().zip(expected).all(|(found, expected)| is_near(found, expected))
        }
        (Value::Number(found), Value::Number(expected)) => {
            (found.as_f64().unwrap() - expected.as_f64().unwrap()).abs() < 0.02
        }
        _ => found == expected,
    }
}
