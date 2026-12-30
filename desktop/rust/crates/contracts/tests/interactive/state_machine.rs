use std::{collections::BTreeMap, iter, sync::Arc};

use keating_cases::{gives, hold};
use keating_contracts::interactive::{
    Tone,
    state_machine::{Arrow, End, Held, MachineRun, StateMachine, Target},
};
use serde_json::{Map, Value, json};

use crate::{accepted, changes_in, ids};

struct Game {
    run: MachineRun,
    states: Vec<String>,
    events: Vec<String>,
    said: String,
    preview: String,
    shared: Value,
}

impl Game {
    fn new(config: &Map<String, Value>) -> Self {
        let machine = StateMachine::read(config).expect("these settings can be read");
        let run = MachineRun::new(Arc::new(machine));
        let (states, events) = (ids(&config["states"]), ids(&config["events"]));
        Self { run, states, events, said: String::new(), preview: String::new(), shared: Value::Null }
    }

    fn state(&self, id: &str) -> usize {
        self.states.iter().position(|state| state == id).unwrap()
    }

    fn event(&self, id: &str) -> usize {
        self.events.iter().position(|event| event == id).unwrap()
    }

    fn held(&self, name: &str) -> Held {
        match name.split_once(':') {
            Some(("state", state)) => Held::State(self.state(state)),
            Some(("event", event)) => Held::Event(self.event(event)),
            Some(("transition", place)) => Held::Transition(place.parse().unwrap()),
            _ => Held::Marker,
        }
    }

    fn target(&self, name: &str) -> Target {
        match name.split_once(':') {
            Some(("state", state)) => Target::State(self.state(state)),
            Some((_, arrow)) => {
                let (from, to) = arrow.split_once('>').unwrap();
                Target::Arrow { from: self.state(from), to: self.state(to) }
            }
            None => Target::Shelf,
        }
    }

    fn step(&mut self, step: &Value) {
        self.shared = Value::Null;
        self.preview.clear();
        let said = match step {
            Value::Array(step) => {
                let (held, target) = (self.held(step[0].as_str().unwrap()), self.target(step[1].as_str().unwrap()));
                if self.run.targets(held).contains(&target) {
                    self.preview = self.run.preview(held, target);
                }
                self.run.drop(held, target)
            }
            Value::Object(step) => match step.get("show") {
                Some(input) => {
                    self.run.show(input.as_u64().unwrap() as usize);
                    None
                }
                None => {
                    let [from, event, to] = [0, 1, 2].map(|place| step["add"][place].as_str().unwrap());
                    self.run.add(self.state(from), self.event(event), self.state(to))
                }
            },
            step => match step.as_str().unwrap() {
                "Check" => self.run.check(),
                "Wait" => {
                    self.run.advance();
                    None
                }
                "Skip" => {
                    self.run.skip();
                    None
                }
                "Next input" => self.run.next_input(),
                "Stuck" => self.run.step(End::Stuck),
                "Undo" => self.run.undo(),
                "Start over" => self.run.restart(),
                "Share" => {
                    self.shared = json!(self.run.share());
                    None
                }
                step => panic!("there is no button {step}"),
            },
        };
        self.said = said.unwrap_or(std::mem::take(&mut self.said));
    }

    fn look(&self) -> Value {
        let Self { run, states, events, .. } = self;
        let (all, hint) = (0..run.transitions().len(), run.hint());
        let ids = |state: Option<usize>| state.map(|state| states[state].clone()).into_iter().collect::<Vec<_>>();
        let transition = |one: &keating_contracts::interactive::state_machine::Transition| {
            let event = one.event.map_or("?", |event| &events[event]);
            format!("{} {event} {}", states[one.from], states[one.to])
        };
        let mut steps: Vec<_> =
            all.clone().filter_map(|place| Some(format!("{}: {place}", run.step_on(place)?))).collect();
        steps.sort();
        let lines = run.input_lines().into_iter().enumerate().map(|(input, line)| {
            let kind = match line.is_right {
                Some(true) => "ok",
                Some(false) => "bad",
                None => "open",
            };
            let now = if run.shown_input() == Some(input) { " now" } else { "" };
            format!("{kind}{now}: {}", line.words)
        });
        let buttons = [
            run.check_label().map(ToOwned::to_owned),
            run.can_go_on().then(|| "Next input".to_owned()),
            run.stuck_label(),
            run.pace().map(|_| "Skip".to_owned()),
            run.can_undo().then(|| "Undo".to_owned()),
            run.has_begun().then(|| "Start over".to_owned()),
        ];
        json!({
            "count": run.count(),
            "hint": hint.words,
            "tone": match hint.tone {
                Tone::Plain => "plain",
                Tone::Good => "good",
                Tone::Warning => "warn",
            },
            "preview": self.preview,
            "said": self.said,
            "pause": run.pace().map(|pace| pace.as_millis() as u64),
            "transitions": run.transitions().iter().map(transition).collect::<Vec<_>>(),
            "lines": lines.collect::<Vec<_>>(),
            "at": ids(run.at()),
            "trouble": ids(run.trouble()),
            "reached": (0..states.len()).filter(|state| run.is_reached(*state)).map(|state| &states[state]).collect::<Vec<_>>(),
            "wrong": all.filter(|place| run.is_wrong(*place)).collect::<Vec<_>>(),
            "steps": steps,
            "buttons": buttons.into_iter().flatten().collect::<Vec<_>>(),
            "shared": self.shared,
        })
    }

    /// Everything that can be taken in hand, with the places where it can be dropped.
    fn offers(&self) -> BTreeMap<String, Vec<String>> {
        let Self { run, states, events, .. } = self;
        let held = (0..states.len()).map(|state| (format!("state:{}", states[state]), Held::State(state)));
        let held = held.chain((0..events.len()).map(|event| (format!("event:{}", events[event]), Held::Event(event))));
        let transitions = 0..run.transitions().len();
        let held = held.chain(transitions.map(|place| (format!("transition:{place}"), Held::Transition(place))));
        let target = |target: Target| match target {
            Target::State(state) => format!("state:{}", states[state]),
            Target::Arrow { from, to } => format!("arrow:{}>{}", states[from], states[to]),
            Target::Shelf => "shelf".to_owned(),
        };
        let offers = held.chain([("marker".to_owned(), Held::Marker)]);
        let offers = offers.map(|(name, held)| (name, run.targets(held).into_iter().map(target).collect::<Vec<_>>()));
        offers.filter(|(_, targets)| !targets.is_empty()).collect()
    }
}

fn played(config: &Map<String, Value>, steps: &[Value]) -> Value {
    let mut game = Game::new(config);
    let first = game.look();
    let looks = steps.iter().map(|step| {
        game.step(step);
        game.look()
    });
    let looks = changes_in(iter::once(first).chain(looks));
    let arrows = game.run.arrows();
    let arrow = |Arrow { from, to, transitions }: &Arrow| {
        format!("{}>{}: {transitions:?}", game.states[*from], game.states[*to])
    };
    json!({"looks": looks, "arrows": arrows.iter().map(arrow).collect::<Vec<_>>(), "offers": game.offers()})
}

#[test]
fn a_machine_is_built_traced_and_mended_like_on_the_web() {
    hold("state-machine", |call, args, _| match call {
        "accepted" => gives(accepted(args, StateMachine::read)),
        "played" => {
            let (config, games) = (args.get::<Map<String, Value>>(0), args.get::<Vec<Vec<Value>>>(1));
            gives(games.iter().map(|steps| played(&config, steps)).collect::<Vec<_>>())
        }
        _ => panic!("{call} is not written in Rust"),
    });
}
