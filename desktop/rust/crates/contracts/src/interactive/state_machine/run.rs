//! A machine while a learner works on it.

use std::{sync::Arc, time::Duration};

use super::{End, Input, StateKind, StateMachine, Task, Transition, leaving};
use crate::interactive::{Note, Tone, counted};

/// How many edits can be taken back.
const MOST_STEPS: usize = 31;

#[derive(Debug, Clone, PartialEq)]
pub struct MachineRun {
    pub(super) machine: Arc<StateMachine>,
    pub(super) transitions: Vec<Transition>,
    last_id: usize,
    before: Vec<Vec<Transition>>,
    /// After a check: the input that is shown on the machine, and how many of its steps.
    shown: Option<(usize, usize)>,
    pub(super) walk: Walk,
    note: Option<Note>,
    has_begun: bool,
}

/// How far a learner has stepped the inputs through the machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Walk {
    pub input: usize,
    /// How many events of it have been read.
    pub step: usize,
    pub at: usize,
    pub ends: Vec<Option<End>>,
    pub slips: Vec<Slip>,
}

/// A wrong move of the marker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Slip {
    pub input: usize,
    pub step: usize,
    pub at: usize,
    pub chose: End,
    pub right: End,
}

/// What a learner can take in hand.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Held {
    /// A state, to draw an arrow from it.
    State(usize),
    /// An event from the shelf.
    Event(usize),
    /// A transition, by the event on the arrow.
    Transition(usize),
    /// What shows where an input is.
    Marker,
}

/// Where it can be dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    State(usize),
    Arrow { from: usize, to: usize },
    Shelf,
}

/// An arrow, with its transitions in the order in which they stand on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arrow {
    pub from: usize,
    pub to: usize,
    pub transitions: Vec<usize>,
}

/// How an input went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputLine {
    /// `ends at Page received`.
    pub words: String,
    /// Nothing while the learner steps it through the machine.
    pub is_right: Option<bool>,
}

/// How the machine differs from the right one. Only `missing` counts the rules of the answer.
pub(super) struct Difference {
    pub right: usize,
    /// Transitions that lead to a wrong state, each with its rule.
    pub astray: Vec<(usize, usize)>,
    pub extra: Vec<usize>,
    pub missing: Vec<usize>,
    /// Arrows without an event.
    pub bare: Vec<usize>,
}

impl Difference {
    pub fn is_none(&self) -> bool {
        self.astray.is_empty() && self.extra.is_empty() && self.missing.is_empty() && self.bare.is_empty()
    }
}

impl MachineRun {
    pub fn new(machine: Arc<StateMachine>) -> Self {
        let ends = vec![None; machine.inputs.len()];
        Self {
            transitions: machine.drawn.clone(),
            last_id: machine.drawn.len(),
            before: vec![],
            shown: None,
            walk: Walk { input: 0, step: 0, at: machine.start, ends, slips: vec![] },
            note: None,
            has_begun: false,
            machine,
        }
    }

    pub fn machine(&self) -> &StateMachine {
        &self.machine
    }

    /// The transitions as they are now. They go by their places in this list until the next edit.
    pub fn transitions(&self) -> &[Transition] {
        &self.transitions
    }

    pub fn arrows(&self) -> Vec<Arrow> {
        let mut arrows: Vec<Arrow> = vec![];
        for (place, one) in self.transitions.iter().enumerate() {
            match arrows.iter_mut().find(|arrow| (arrow.from, arrow.to) == (one.from, one.to)) {
                Some(arrow) => arrow.transitions.push(place),
                None => arrows.push(Arrow { from: one.from, to: one.to, transitions: vec![place] }),
            }
        }
        for arrow in &mut arrows {
            arrow.transitions.sort_by_key(|place| self.transitions[*place].event);
        }
        arrows
    }

    /// Everywhere that something can be dropped now.
    pub fn targets(&self, held: Held) -> Vec<Target> {
        let states = (0..self.machine.states.len()).map(Target::State);
        let arrows = self.arrows().into_iter().map(|Arrow { from, to, .. }| Target::Arrow { from, to });
        match held {
            Held::Marker if self.can_step() => states.collect(),
            Held::State(_) if self.can_edit() => states.collect(),
            Held::Event(_) if self.can_edit() => arrows.collect(),
            Held::Transition(moved) if self.can_edit() && !self.transitions[moved].is_given => {
                let Transition { from, to, .. } = self.transitions[moved];
                let others = arrows.chain(states).chain([Target::Shelf]);
                others.filter(|target| ![Target::Arrow { from, to }, Target::State(to)].contains(target)).collect()
            }
            _ => vec![],
        }
    }

    /// What dropping something there would do, for the learner who holds it.
    pub fn preview(&self, held: Held, target: Target) -> String {
        let state = |state: usize| self.machine.state(state);
        let event = |event: Option<usize>| self.machine.event(event);
        match (held, target) {
            (Held::State(from), Target::State(to)) if self.has_arrow(from, to) => {
                format!("{} already has an arrow to {}.", state(from), state(to))
            }
            (Held::State(from), Target::State(to)) if from == to => format!("Drop to draw a loop on {}.", state(from)),
            (Held::State(from), Target::State(to)) => {
                format!("Drop to draw an arrow {} → {}.", state(from), state(to))
            }
            (Held::Event(held), Target::Arrow { from, to }) => {
                let other = leaving(&self.transitions, from, held).map(|place| self.transitions[place].to);
                let moved = other
                    .filter(|other| *other != to)
                    .map_or_else(String::new, |other| format!(" (moves it off {} → {})", state(from), state(other)));
                format!("Drop to label {} → {} with {}{moved}.", state(from), state(to), event(Some(held)))
            }
            (Held::Transition(moved), target) => {
                let Transition { event: name, from, to, .. } = self.transitions[moved];
                let name = event(name);
                match target {
                    Target::Arrow { from, to } => format!("Drop to move {name} onto {} → {}.", state(from), state(to)),
                    Target::State(to) if to == from => format!("Drop to make {name} loop on {}.", state(from)),
                    Target::State(to) => format!("Drop to send {name} from {} to {}.", state(from), state(to)),
                    Target::Shelf => format!("Drop to remove {name} from {} → {}.", state(from), state(to)),
                }
            }
            (Held::Marker, Target::State(to)) => format!("Drop to move the marker to {}.", state(to)),
            _ => String::new(),
        }
    }

    pub fn drop(&mut self, held: Held, target: Target) -> Option<String> {
        if !self.targets(held).contains(&target) {
            return None;
        }
        match (held, target) {
            (Held::State(from), Target::State(to)) => Some(self.draw(from, to)),
            (Held::Event(event), Target::Arrow { from, to }) => self.add(from, event, to),
            (Held::Transition(moved), Target::Arrow { from, to }) => Some(match self.transitions[moved].event {
                Some(event) => self.place(from, event, to, Some(moved)),
                None => self.remove(moved),
            }),
            (Held::Transition(moved), Target::State(to)) => Some(self.aim(moved, to)),
            (Held::Transition(moved), Target::Shelf) => Some(self.remove(moved)),
            (Held::Marker, Target::State(to)) => self.step(End::At(to)),
            _ => None,
        }
    }

    /// Adds a transition, or changes where it leads.
    pub fn add(&mut self, from: usize, event: usize, to: usize) -> Option<String> {
        self.can_edit().then(|| self.place(from, event, to, None))
    }

    fn draw(&mut self, from: usize, to: usize) -> String {
        let machine = self.machine.clone();
        let (start, end) = (machine.state(from), machine.state(to));
        if self.has_arrow(from, to) {
            return format!("{start} already has an arrow to {end}. Drop an event on it.");
        }
        let mut next = self.transitions.clone();
        next.push(Transition { id: self.new_id(), event: None, from, to, is_given: false });
        self.change(next);
        self.note = Some(Tone::Plain.note("Now drop an event from the shelf onto the new arrow."));
        let drawn =
            if from == to { format!("Loop drawn on {start}") } else { format!("Arrow drawn from {start} to {end}") };
        format!("{drawn}. Drop an event on it.")
    }

    /// Puts an event on an arrow. It comes from the shelf, or from another arrow when it has been there.
    fn place(&mut self, from: usize, event: usize, to: usize, moved: Option<usize>) -> String {
        let machine = self.machine.clone();
        let (start, end, name) = (machine.state(from), machine.state(to), machine.event(Some(event)));
        let other = leaving(&self.transitions, from, event).filter(|other| Some(*other) != moved);
        let old = other.map(|other| self.transitions[other]);
        match old {
            Some(old) if old.to == to => return format!("That arrow already carries {name}."),
            Some(old) if old.is_given => {
                let words = format!("{name} out of {start} is already given (it goes to {}).", machine.state(old.to));
                self.note = Some(Tone::Warning.note(&words));
                return words;
            }
            _ => {}
        }
        let mut next = self.transitions.clone();
        let is_here = |one: &Transition| (one.from, one.to) == (from, to);
        let bare = || self.transitions.iter().position(|one| is_here(one) && one.event.is_none());
        let new = |id: usize| Transition { id, event: Some(event), from, to, is_given: false };
        match moved.or_else(bare) {
            Some(place) => next[place] = new(next[place].id),
            None => next.push(new(self.new_id())),
        }
        if let Some(other) = other {
            next.remove(other);
        }
        next.retain(|one| !is_here(one) || one.event.is_some());
        self.change(next);
        match old {
            Some(old) => format!("{name} from {start} now goes to {end} instead of {}.", machine.state(old.to)),
            None => format!("{name}: {start} → {end}."),
        }
    }

    /// Lets a transition lead to another state.
    fn aim(&mut self, moved: usize, to: usize) -> String {
        let machine = self.machine.clone();
        let Transition { event, from, .. } = self.transitions[moved];
        let (start, end) = (machine.state(from), machine.state(to));
        match event {
            Some(event) => {
                self.place(from, event, to, Some(moved));
                format!("{} from {start} now goes to {end}.", machine.event(Some(event)))
            }
            None if self.has_arrow(from, to) => self.remove(moved),
            None => {
                let mut next = self.transitions.clone();
                next[moved].to = to;
                self.change(next);
                format!("Arrow now goes from {start} to {end}.")
            }
        }
    }

    fn remove(&mut self, place: usize) -> String {
        let machine = self.machine.clone();
        let mut next = self.transitions.clone();
        let Transition { event, from, to, .. } = next.remove(place);
        self.change(next);
        match event {
            Some(event) => {
                format!("Removed {} from {} → {}.", machine.event(Some(event)), machine.state(from), machine.state(to))
            }
            None => "Empty arrow removed.".into(),
        }
    }

    fn new_id(&mut self) -> usize {
        self.last_id += 1;
        self.last_id
    }

    fn change(&mut self, next: Vec<Transition>) {
        self.before.push(std::mem::replace(&mut self.transitions, next));
        if self.before.len() > MOST_STEPS {
            self.before.remove(0);
        }
        self.shown = None;
        self.note = None;
        self.has_begun = true;
    }

    fn has_arrow(&self, from: usize, to: usize) -> bool {
        self.transitions.iter().any(|one| (one.from, one.to) == (from, to))
    }

    pub fn can_edit(&self) -> bool {
        self.machine.task != Task::Trace
    }

    pub fn can_undo(&self) -> bool {
        !self.before.is_empty()
    }

    pub fn undo(&mut self) -> Option<String> {
        self.transitions = self.before.pop()?;
        self.shown = None;
        self.note = None;
        Some("Undone.".into())
    }

    pub fn has_begun(&self) -> bool {
        self.has_begun
    }

    pub fn restart(&mut self) -> Option<String> {
        self.has_begun.then(|| {
            *self = Self::new(self.machine.clone());
            "Started over.".into()
        })
    }

    /// The input that the learner steps through the machine, and how many of its events have been read.
    pub fn read(&self) -> Option<(&Input, usize)> {
        (self.machine.task == Task::Trace).then(|| (self.walked(), self.walk.step))
    }

    fn walked(&self) -> &Input {
        &self.machine.inputs[self.walk.input]
    }

    /// Whether the marker can move.
    pub fn can_step(&self) -> bool {
        self.machine.task == Task::Trace && self.walk.ends[self.walk.input].is_none()
    }

    /// The button for an event that no arrow takes: `No Refund arrow`. It is there when an input ends like that.
    pub fn stuck_label(&self) -> Option<String> {
        let can_be_stuck = self.can_step() && self.machine.inputs.iter().any(|input| input.end == End::Stuck);
        can_be_stuck.then(|| format!("No {} arrow", self.next_event()))
    }

    pub(super) fn next_event(&self) -> &str {
        self.machine.event(self.walked().events.get(self.walk.step).copied())
    }

    /// Follows the next event of the input, or says that it leads nowhere.
    pub fn step(&mut self, chose: End) -> Option<String> {
        if !self.can_step() {
            return None;
        }
        let machine = self.machine.clone();
        let Walk { input, step, at, .. } = self.walk;
        let Input { events, label, note, .. } = &machine.inputs[input];
        let (event, here) = (machine.event(Some(events[step])), machine.state(at));
        let right = leaving(&self.transitions, at, events[step])
            .map_or(End::Stuck, |place| End::At(self.transitions[place].to));
        self.has_begun = true;
        if chose != right {
            let is_first = !self.walk.slips.iter().any(|slip| (slip.input, slip.step) == (input, step));
            let words = match (right, chose) {
                (End::Stuck, _) => format!(
                    "No {event} arrow leaves {here}, so the machine can’t move: it is stuck. Press “No {event} arrow”."
                ),
                (_, End::Stuck) => format!("There is a {event} arrow out of {here}. Follow it."),
                (_, End::At(chose)) if is_first => {
                    format!("Not {}. From {here}, follow the arrow labelled {event}.", machine.state(chose))
                }
                (End::At(right), End::At(chose)) => {
                    let why = machine.why(at, events[step]).map_or_else(String::new, |why| format!(" {why}"));
                    let [right, chose] = [right, chose].map(|state| machine.state(state));
                    format!("From {here}, {event} leads to {right}, not {chose}.{why}")
                }
            };
            self.walk.slips.push(Slip { input, step, at, chose, right });
            self.note = Some(Tone::Warning.note(&words));
            return Some(words);
        }
        self.walk.step += 1;
        if let End::At(to) = right {
            self.walk.at = to;
        }
        let here = machine.state(self.walk.at);
        if right != End::Stuck && self.walk.step < events.len() {
            self.note = None;
            return Some(format!("{event}: moved to {here}."));
        }
        self.walk.ends[input] = Some(right);
        let end = if right == End::Stuck { "gets stuck" } else { "ends" };
        let note = note.as_ref().map_or_else(String::new, |note| format!(" {note}"));
        let slips = self.slips(input);
        let (tone, slips) = match slips {
            0 => (Tone::Good, String::new()),
            _ => (Tone::Warning, format!(" ({} on the way.)", counted(slips, "wrong move"))),
        };
        let words = format!("“{label}” {end} at {here}.{note}{slips}");
        self.note = Some(tone.note(&words));
        Some(words)
    }

    fn slips(&self, input: usize) -> usize {
        self.walk.slips.iter().filter(|slip| slip.input == input).count()
    }

    pub fn can_go_on(&self) -> bool {
        self.machine.task == Task::Trace && !self.can_step() && self.walk.ends.contains(&None)
    }

    /// Goes to the next input that has not been stepped through.
    pub fn next_input(&mut self) -> Option<String> {
        if !self.can_go_on() {
            return None;
        }
        let is_open = |input: &usize| self.walk.ends[*input].is_none();
        let input = (self.walk.input..self.walk.ends.len()).chain(0..self.walk.input).find(is_open)?;
        self.walk = Walk { input, step: 0, at: self.machine.start, ..self.walk.clone() };
        self.note = None;
        Some(format!("Input {}: {}.", input + 1, self.walked().label))
    }

    /// The button that runs the inputs, unless the learner steps them through.
    pub fn check_label(&self) -> Option<&'static str> {
        match self.machine.task {
            Task::Build => Some("Run and check"),
            Task::Trace => None,
            Task::Fix => Some("Run the inputs"),
        }
    }

    /// Compares the machine with the right one, and begins to show an input that goes wrong.
    pub fn check(&mut self) -> Option<String> {
        self.check_label()?;
        let failed = (0..self.machine.inputs.len()).find(|input| !self.is_passed(*input));
        self.shown = Some((failed.unwrap_or(0), 0));
        self.note = None;
        Some(if self.is_right() { "The machine works." } else { "Checked. See the feedback below the canvas." }.into())
    }

    /// Shows one of the inputs of the check from its beginning.
    pub fn show(&mut self, input: usize) {
        if self.shown.is_some() {
            self.shown = Some((input, 0));
        }
    }

    /// How long to wait before [`Self::advance`], while an input is shown.
    pub fn pace(&self) -> Option<Duration> {
        let (input, step) = self.shown?;
        let steps = self.steps(input);
        (step < steps).then(|| Duration::from_millis((1250 / steps as u64).min(220)))
    }

    /// Shows one more step.
    pub fn advance(&mut self) {
        if let (Some(_), Some((_, step))) = (self.pace(), &mut self.shown) {
            *step += 1;
        }
    }

    /// Shows all steps at once, as for a learner who wants no motion.
    pub fn skip(&mut self) {
        while self.pace().is_some() {
            self.advance();
        }
    }

    /// The input of the check that is shown, or the one that the learner steps through the machine.
    pub fn shown_input(&self) -> Option<usize> {
        if self.machine.task == Task::Trace { Some(self.walk.input) } else { self.shown.map(|(input, _)| input) }
    }

    /// The state in which the shown input is.
    pub fn at(&self) -> Option<usize> {
        if self.machine.task == Task::Trace {
            return Some(self.walk.at);
        }
        let (input, step) = self.shown?;
        let path = self.path(input);
        Some(path[step.min(path.len() - 1)])
    }

    /// The first step that took a transition, counted from one.
    pub fn step_on(&self, transition: usize) -> Option<usize> {
        let (input, steps) = self.shown?;
        let (path, events) = (self.path(input), &self.machine.inputs[input].events);
        let took = |step: &usize| leaving(&self.transitions, path[step - 1], events[step - 1]) == Some(transition);
        (1..path.len()).take(steps).find(took)
    }

    /// Where the shown input went wrong or got stuck.
    pub fn trouble(&self) -> Option<usize> {
        let (input, _) = self.shown.filter(|_| self.pace().is_none())?;
        let is_stuck = self.end(input) == End::Stuck;
        (is_stuck || !self.is_passed(input)).then(|| self.at())?
    }

    /// Whether the check found a transition wrong. While mending, one that should not be there does not count.
    pub fn is_wrong(&self, transition: usize) -> bool {
        let found = self.difference();
        self.shown.is_some()
            && (found.astray.iter().any(|(place, _)| *place == transition)
                || found.bare.contains(&transition)
                || self.machine.task == Task::Build && found.extra.contains(&transition))
    }

    /// Whether everything is right: after a check, or when all inputs have been stepped through.
    pub fn is_done(&self) -> bool {
        match self.machine.task {
            Task::Trace => !self.walk.ends.contains(&None),
            _ => self.shown.is_some() && self.is_right(),
        }
    }

    /// Whether to mark a state as a goal that the machine reaches.
    pub fn is_reached(&self, state: usize) -> bool {
        self.shown.is_some()
            && self.pace().is_none()
            && self.is_right()
            && self.machine.states[state].kind == Some(StateKind::Goal)
    }

    pub(super) fn is_checked(&self) -> bool {
        self.shown.is_some()
    }

    pub(super) fn path(&self, input: usize) -> Vec<usize> {
        self.machine.inputs[input].path(self.machine.start, &self.transitions)
    }

    pub(super) fn end(&self, input: usize) -> End {
        self.machine.inputs[input].end_of(&self.path(input))
    }

    pub(super) fn is_passed(&self, input: usize) -> bool {
        self.end(input) == self.machine.inputs[input].end
    }

    /// The number of events that an input gets to. The one it is stuck at counts.
    fn steps(&self, input: usize) -> usize {
        self.path(input).len().min(self.machine.inputs[input].events.len())
    }

    pub(super) fn is_right(&self) -> bool {
        self.difference().is_none() && (0..self.machine.inputs.len()).all(|input| self.is_passed(input))
    }

    pub(super) fn difference(&self) -> Difference {
        let (mut astray, mut missing) = (vec![], vec![]);
        for (place, rule) in self.machine.answer.iter().enumerate() {
            match leaving(&self.transitions, rule.from, rule.event) {
                Some(found) if self.transitions[found].to != rule.to => astray.push((found, place)),
                Some(_) => {}
                None => missing.push(place),
            }
        }
        let answer = &self.machine.answer;
        let is_known =
            |one: &Transition| answer.iter().any(|rule| (rule.from, Some(rule.event)) == (one.from, one.event));
        let all = |wanted: &dyn Fn(&Transition) -> bool| {
            (0..self.transitions.len()).filter(|place| wanted(&self.transitions[*place])).collect()
        };
        Difference {
            right: answer.len() - astray.len() - missing.len(),
            astray,
            missing,
            extra: all(&|one| one.event.is_some() && !is_known(one)),
            bare: all(&|one| one.event.is_none()),
        }
    }

    /// What to do now, or what the check found.
    pub fn hint(&self) -> Note {
        if let Some((input, _)) = self.shown {
            return match self.pace() {
                Some(_) => Tone::Plain.note(format!("Running “{}”…", self.machine.inputs[input].label)),
                None => self.result(),
            };
        }
        self.note.clone().unwrap_or_else(|| Tone::Plain.note(self.usual_hint()))
    }
}
