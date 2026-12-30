//! A machine that is always in one of a few states, and that events move from
//! one to the next. A learner draws its arrows, steps inputs through it, or
//! finds its mistake. The Rust version of
//! `web/src/components/interactive-replies/state-machine`.

mod canvas;
mod report;
mod route;
mod run;

use std::{
    collections::{HashSet, VecDeque},
    iter,
};

use serde::Deserialize;
use serde_json::{Map, Value};

pub use canvas::{Canvas, Measure, Words};
pub use route::Route;
pub use run::{Arrow, Held, InputLine, MachineRun, Target};

use crate::fields::{Fields, are_distinct, list, one_of, open, some, text, trimmed};

/// A machine as the tutor wrote it. States, events and inputs go by their places.
#[derive(Debug, Clone, PartialEq)]
pub struct StateMachine {
    pub title: String,
    /// What the machine leaves out.
    pub assumes: Option<String>,
    pub task: Task,
    pub states: Vec<State>,
    pub events: Vec<String>,
    /// What to run through the machine.
    pub inputs: Vec<Input>,
    start: usize,
    answer: Vec<Rule>,
    /// What is there at the beginning.
    drawn: Vec<Transition>,
    takeaway: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Task {
    /// To draw the arrows.
    Build,
    /// To follow each input through a machine that is right.
    Trace,
    /// To find the wrong transition and to put it right.
    Fix,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct State {
    pub label: String,
    pub kind: Option<StateKind>,
    pub icon: Option<Icon>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StateKind {
    Start,
    Goal,
    Error,
}

/// The icons of a state, under their names in Lucide.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Icon {
    #[serde(rename = "link")]
    Link2,
    #[serde(rename = "search")]
    Search,
    #[serde(rename = "pin")]
    MapPin,
    #[serde(rename = "lock")]
    LockKeyhole,
    #[serde(rename = "unlock")]
    LockKeyholeOpen,
    #[serde(rename = "hourglass")]
    Hourglass,
    #[serde(rename = "file")]
    FileCheck2,
    #[serde(rename = "coin")]
    Coins,
    #[serde(rename = "cup")]
    CupSoda,
    #[serde(rename = "check")]
    CircleCheck,
    #[serde(rename = "x")]
    Ban,
    #[serde(rename = "send")]
    Send,
    #[serde(rename = "inbox")]
    Inbox,
    #[serde(rename = "power")]
    Power,
    #[serde(rename = "play")]
    Play,
    #[serde(rename = "flag")]
    Flag,
    #[serde(rename = "alert")]
    TriangleAlert,
    #[serde(rename = "dot")]
    CircleDot,
    #[serde(rename = "handshake")]
    Handshake,
    #[serde(rename = "server")]
    Server,
}

/// An event that leads from one state to another. No event leads from a state to two others.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Transition {
    /// It stays the same wherever the learner lets it lead.
    pub id: usize,
    /// Nothing while the learner has drawn the arrow but put no event on it.
    pub event: Option<usize>,
    pub from: usize,
    pub to: usize,
    /// Whether the tutor put it there and it has to stay.
    pub is_given: bool,
}

/// A transition of the right machine.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Rule {
    event: usize,
    from: usize,
    to: usize,
    why: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub label: String,
    pub events: Vec<usize>,
    note: Option<String>,
    /// Where the right machine is when the input has been read.
    end: End,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    At(usize),
    /// No arrow fits, so that the input is rejected.
    Stuck,
}

impl StateMachine {
    /// Reads the settings of an activity.
    pub fn read(config: &Map<String, Value>) -> Option<Self> {
        Fields::of(config).closed(|fields| {
            let (states, events) = (fields.raw("states")?, fields.raw("events")?);
            let (state_ids, event_ids) = (ids(states)?, ids(events)?);
            let states = some(8, State::read)(states).filter(|states| states.len() > 1)?;
            let events = some(8, |event| open(event, |event| event.get("label", trimmed(22))))(events)?;
            let mut starts = states.iter().enumerate().filter(|(_, state)| state.kind == Some(StateKind::Start));
            let (Some((start, _)), None) = (starts.next(), starts.next()) else { return None };
            if state_ids.contains(&"stuck") {
                return None;
            }

            let state = |id: &Value| state_ids.iter().position(|state| id == state);
            let event = |id: &Value| event_ids.iter().position(|event| id == event);
            let rule = |rule: &Value| {
                open(rule, |rule| {
                    let (event, from, to) =
                        (rule.get("event", event)?, rule.get("from", state)?, rule.get("to", state)?);
                    Some(Rule { event, from, to, why: rule.maybe("why", text(260))? })
                })
            };
            let is_clear = |rules: &Vec<Rule>| are_distinct(rules.iter().map(|rule| (rule.from, rule.event)));
            let answer = fields.get("answer", some(24, rule))?;
            let given = fields.maybe("given", list(24, rule))?;
            if !is_clear(&answer) || !given.iter().all(is_clear) {
                return None;
            }

            let end = |end: &Value| if end == "stuck" { Some(End::Stuck) } else { state(end).map(End::At) };
            let input = |input: &Value| {
                open(input, |input| {
                    let read = input.get("input", some(12, event))?;
                    let names = || read.iter().map(|event| events[*event].as_str()).collect::<Vec<_>>().join(" ");
                    Some(Input {
                        label: input.maybe("label", text(40))?.unwrap_or_else(names),
                        note: input.maybe("note", text(260))?,
                        end: input.get("expect", end)?,
                        events: read,
                    })
                })
            };
            let mut inputs = fields.maybe("traces", list(6, input))?.unwrap_or_default();

            let task = fields.get("mode", one_of)?;
            let transitions = |rules: &[Rule], is_given| {
                let one = |(id, rule): (usize, &Rule)| {
                    let Rule { event, from, to, .. } = *rule;
                    Transition { id, event: Some(event), from, to, is_given }
                };
                rules.iter().enumerate().map(one).collect::<Vec<_>>()
            };
            let right = transitions(&answer, true);
            let is_passed =
                |input: &Input, machine: &[Transition]| input.end_of(&input.path(start, machine)) == input.end;
            let is_reached = |state: usize| way(start, &answer, |at| at == state).is_some();
            if !inputs.iter().all(|input| is_passed(input, &right)) || !(0..states.len()).all(is_reached) {
                return None;
            }
            let keys =
                |rules: &[Rule]| rules.iter().map(|rule| (rule.from, rule.event, rule.to)).collect::<HashSet<_>>();
            let (drawn, is_sound) = match task {
                Task::Build => {
                    let given = given.unwrap_or_default();
                    let is_part = keys(&given).is_subset(&keys(&answer)) && given.len() < answer.len();
                    (transitions(&given, true), is_part)
                }
                Task::Trace => (right, true),
                Task::Fix => {
                    let given = given?;
                    let drawn = transitions(&given, false);
                    let changes = keys(&given).symmetric_difference(&keys(&answer)).count();
                    let is_wrong = inputs.iter().any(|input| !is_passed(input, &drawn));
                    (drawn, (1..=4).contains(&changes) && is_wrong)
                }
            };
            if inputs.is_empty() && task == Task::Build {
                let (goal, events) = way(start, &answer, |state| states[state].kind == Some(StateKind::Goal))?;
                inputs.push(Input { label: "the main path".into(), events, note: None, end: End::At(goal) });
            }
            if inputs.is_empty() || !is_sound {
                return None;
            }
            Some(Self {
                title: fields.get("title", trimmed(90))?,
                assumes: fields.maybe("assumes", trimmed(200))?,
                takeaway: fields.maybe("takeaway", text(320))?,
                task,
                states,
                events,
                inputs,
                start,
                answer,
                drawn,
            })
        })
    }

    fn state(&self, state: usize) -> &str {
        &self.states[state].label
    }

    fn event(&self, event: Option<usize>) -> &str {
        event.map_or("?", |event| &self.events[event])
    }

    /// Why the right machine has a transition.
    fn why(&self, from: usize, event: usize) -> Option<&str> {
        self.answer.iter().find(|rule| (rule.from, rule.event) == (from, event))?.why.as_deref()
    }
}

/// The names in a list, each of them once.
fn ids(value: &Value) -> Option<Vec<&str>> {
    let is_id = |id: &&str| {
        let is_known = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-');
        id.len() <= 24 && id.starts_with(|first: char| first.is_ascii_alphabetic()) && id.bytes().all(is_known)
    };
    let ids: Vec<_> = value.as_array()?.iter().map(|item| item["id"].as_str().filter(is_id)).collect::<Option<_>>()?;
    are_distinct(&ids).then_some(ids)
}

/// The shortest way to the first state of a kind, and its events.
fn way(start: usize, rules: &[Rule], is_wanted: impl Fn(usize) -> bool) -> Option<(usize, Vec<usize>)> {
    let (mut ways, mut seen) = (VecDeque::from([(start, vec![])]), vec![start]);
    while let Some((at, events)) = ways.pop_front() {
        if is_wanted(at) {
            return Some((at, events));
        }
        for rule in rules.iter().filter(|rule| rule.from == at) {
            if !seen.contains(&rule.to) {
                seen.push(rule.to);
                ways.push_back((rule.to, events.iter().copied().chain([rule.event]).collect()));
            }
        }
    }
    None
}

impl State {
    fn read(value: &Value) -> Option<Self> {
        open(value, |state| {
            Some(Self {
                label: state.get("label", trimmed(28))?,
                kind: state.maybe("kind", one_of)?,
                icon: state.maybe("icon", one_of)?,
            })
        })
    }
}

impl Input {
    /// The states that a machine goes through, until the input is read or no arrow fits.
    fn path(&self, start: usize, machine: &[Transition]) -> Vec<usize> {
        let next = |at: &mut usize, event: &usize| {
            *at = machine[leaving(machine, *at, *event)?].to;
            Some(*at)
        };
        iter::once(start).chain(self.events.iter().scan(start, next)).collect()
    }

    fn end_of(&self, path: &[usize]) -> End {
        if path.len() > self.events.len() { End::At(path[path.len() - 1]) } else { End::Stuck }
    }
}

/// The transition that an event takes from a state.
fn leaving(machine: &[Transition], from: usize, event: usize) -> Option<usize> {
    machine.iter().position(|one| (one.from, one.event) == (from, Some(event)))
}
