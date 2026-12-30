use keating_cases::{gives, hold};
use keating_contracts::{
    activity::Deed,
    document::{
        Document, Manipulative, Node,
        manipulative::{Column, Model, State, shown},
    },
};
use serde_json::{Value, json};

use crate::changes_in;

struct Counting {
    given: Manipulative,
    state: State,
    is_kept: bool,
    /// What the tutor has.
    last: Option<State>,
    shared: Value,
}

fn read(node: Value) -> Manipulative {
    let document = json!({
        "schemaVersion": 1, "id": "lesson", "revision": 1, "lifecycle": "ready", "retention": "workspace",
        "supportedSurfaces": ["web"], "nodes": [node],
        "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z",
    });
    let Node::Manipulative(given) = Document::read(document).expect("it can be read").nodes.remove(0) else { panic!() };
    given
}

impl Counting {
    fn step(&mut self, step: &Value) {
        self.shared = Value::Null;
        let before = self.state.clone();
        match (step.as_str(), &self.given.model, &mut self.state) {
            (None, Model::NumberLine(line), State::NumberLine { value }) => {
                let scale = line.scale();
                *value = match step["key"].as_str().unwrap() {
                    "ArrowRight" | "ArrowUp" => scale.farther(*value, 1.0),
                    "ArrowLeft" | "ArrowDown" => scale.farther(*value, -1.0),
                    "PageUp" => scale.farther(*value, 5.0),
                    "PageDown" => scale.farther(*value, -5.0),
                    "Home" => line.min,
                    "End" => line.max,
                    _ => return,
                };
                // The web app writes a point down whenever a key was pressed that moves it.
                self.is_kept = true;
            }
            (Some("Share my answer"), ..) => {
                let deed = Deed::ShareManipulative { state: self.state.clone() };
                self.shared = json!({"intent": deed.intent("model"), "sentence": self.given.describe(&self.state)});
                self.last = Some(self.state.clone());
            }
            (Some(name), model, _) if name == format!("Start {} again", model.title().to_lowercase()) => {
                // With nothing to take back the button is closed.
                if !self.state.is_same(&model.start()) {
                    self.state = model.start();
                }
            }
            (Some("Hour back"), _, state) => state.turn(-60),
            (Some("Hour forward"), _, state) => state.turn(60),
            (Some("Five minutes back"), _, state) => state.turn(-5),
            (Some("Five minutes forward"), _, state) => state.turn(5),
            (Some(name), Model::PlaceValue { .. }, state) => {
                let column = Column::ALL.into_iter().find(|column| name.ends_with(&format!(" a {}", column.block())));
                state.build(column.unwrap(), if name.starts_with("Add") { 1 } else { -1 });
            }
            (Some(name), ..) => {
                let groups = self.given.groups(&self.state);
                let is_it = |cell: &str| {
                    cell == name
                        || cell == format!("{name}, filled")
                        || cell.starts_with(&format!("{name}, counted as "))
                };
                let mut places = groups
                    .iter()
                    .enumerate()
                    .filter_map(|(group, found)| Some((group, found.cells.iter().position(|cell| is_it(&cell.name))?)));
                let (group, place) = places.next_back().expect("there is something with this name");
                self.state.press(group, place as u64);
            }
            _ => panic!("{step} is no step of this model"),
        }
        self.is_kept |= self.state != before;
    }

    fn look(&self) -> Value {
        let Self { given, state, .. } = self;
        let (is_task, is_kept) = (given.prompt.is_some(), self.is_kept);
        let groups = given.groups(state);
        let time = given.in_short(state);
        let parts = match &given.model {
            Model::NumberLine(line) => vec![line.in_words()],
            Model::PlaceValue { .. } => {
                state.blocks().iter().map(|(column, count)| format!("{}: {count}", column.name())).collect()
            }
            Model::Clock { .. } if is_task => vec![format!("Your clock shows {time}")],
            Model::Clock { .. } => vec![format!("A clock showing {time}")],
            // The web app says "6 fishs", and "1 dots" as well.
            Model::Array { .. } => vec![format!("{}s", groups[0].name.trim_end_matches('s'))],
            _ => groups.iter().map(|group| group.name.clone()).collect(),
        };
        let cells = groups.iter().flat_map(|group| &group.cells);
        let cells: Vec<_> =
            cells.map(|cell| format!("{}{}", if cell.count.is_some() { "+" } else { "-" }, cell.name)).collect();
        let count = match &given.model {
            Model::PlaceValue { .. } => Some(format!("Your number{}", state.total())),
            Model::Array { .. } => {
                Some(format!("Counted {}", groups[0].cells.iter().flat_map(|cell| cell.count).count()))
            }
            _ => None,
        };
        let point = if let State::NumberLine { value } = state { Some(shown(*value)) } else { None };
        // What cannot be pressed at the moment, in the order of the page.
        let mut closed = vec![];
        if state.is_same(&given.model.start()) {
            closed.push(format!("Start {} again", given.model.title().to_lowercase()));
        }
        if matches!(given.model, Model::PlaceValue { .. }) {
            for (column, count) in state.blocks() {
                let limits = [(0, "Take away"), (19, "Add")].into_iter().filter(|(limit, _)| *limit == count);
                closed.extend(limits.map(|(_, what)| format!("{what} a {}", column.block())));
            }
        }
        if self.last.as_ref().is_some_and(|last| last.is_same(state)) {
            closed.push("Shared".to_owned());
        }
        json!({
            "state": is_kept.then_some(state),
            "parts": parts,
            "point": point.filter(|_| is_task),
            "count": count.filter(|_| is_task),
            "cells": if is_task { cells } else { vec![] },
            "closed": if is_task { closed } else { vec![] },
            "shared": self.shared,
        })
    }
}

#[test]
fn things_are_counted_like_on_the_web() {
    hold("manipulatives", |_, args, _| {
        let given = read(args.get(0));
        let state = given.model.start();
        let mut counting = Counting { given, state, is_kept: false, last: None, shared: Value::Null };
        let first = counting.look();
        let steps = args.get::<Vec<Value>>(1);
        let looks = steps.iter().map(|step| {
            counting.step(step);
            counting.look()
        });
        gives(changes_in([first].into_iter().chain(looks.collect::<Vec<_>>())))
    });
}
