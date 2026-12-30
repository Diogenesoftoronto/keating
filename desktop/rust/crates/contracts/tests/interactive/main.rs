//! Holds the activities that a learner takes in hand to what was recorded from
//! the web app's own components: which settings they show, and what a learner
//! reads and shares after each step.

#[path = "../changes/mod.rs"]
mod changes;
mod sort_board;

use keating_cases::Args;
use serde_json::{Map, Value};

/// The numbers of the changes that leave settings which can be shown.
fn accepted<T>(args: &Args, read: fn(&Map<String, Value>) -> Option<T>) -> Vec<usize> {
    changes::accepted(args, |config| config.as_object().and_then(read).is_some())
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
