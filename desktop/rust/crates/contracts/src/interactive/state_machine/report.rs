//! What a machine says about itself, and what a learner shares of their work.

use std::fmt::Write as _;

use super::{
    End, MachineRun, StateKind, StateMachine, Task, Transition,
    run::{Difference, InputLine, Slip, Walk},
};
use crate::{
    document::interactive::Share,
    interactive::{Note, Tone, counted, listed, small},
    text::collapse,
};

/// The words after a space, or nothing.
fn also(words: Option<&str>) -> String {
    words.map_or_else(String::new, |words| format!(" {words}"))
}

fn or_none(list: &[String], between: &str) -> String {
    if list.is_empty() { "none".into() } else { list.join(between) }
}

impl StateMachine {
    /// `HTTP request out of Link opened`.
    fn out_of(&self, one: &Transition) -> String {
        format!("{} out of {}", self.event(one.event), self.state(one.from))
    }

    fn end(&self, end: End) -> &str {
        match end {
            End::At(state) => self.state(state),
            End::Stuck => "stuck",
        }
    }
}

impl MachineRun {
    /// `3 of 5 transitions placed`.
    pub fn count(&self) -> String {
        let (machine, inputs) = (&self.machine, self.machine.inputs.len());
        match machine.task {
            Task::Build => {
                let placed = self.transitions.iter().filter(|one| one.event.is_some()).count();
                format!("{placed} of {} transitions placed", machine.answer.len())
            }
            Task::Trace => format!("{} of {inputs} inputs", self.walk.ends.iter().flatten().count()),
            Task::Fix => format!("{inputs} inputs to check"),
        }
    }

    pub(super) fn usual_hint(&self) -> String {
        match self.machine.task {
            Task::Build if self.transitions.iter().all(|one| one.is_given) => {
                "Drag a state onto the state it leads to: that draws an arrow. Then drop an event from the shelf onto the arrow. Drag a state into open space to tidy.".into()
            }
            Task::Build => {
                "Drag event chips between arrows, onto a state to re-aim them, or back to the shelf to remove them.".into()
            }
            Task::Trace => {
                let (event, all) = (self.next_event(), self.machine.inputs[self.walk.input].events.len());
                let (step, here) = (self.walk.step + 1, self.machine.state(self.walk.at));
                format!("Step {step} of {all}: read “{event}”. Drag the marker from {here} along the {event} arrow.")
            }
            Task::Fix => {
                "One transition is wrong. Run the inputs to see where they go astray, then drag the wrong event chip onto the state it should lead to.".into()
            }
        }
    }

    /// How each input goes, beside its name.
    pub fn input_lines(&self) -> Vec<InputLine> {
        let inputs = 0..self.machine.inputs.len();
        match self.machine.task {
            Task::Trace => inputs.map(|input| self.walked_line(input)).collect(),
            _ if !self.is_checked() || self.pace().is_some() => vec![],
            _ => {
                let line = |input: usize| {
                    let is_right = self.is_passed(input);
                    let wish = if is_right { String::new() } else { format!("; {}", self.expected(input)) };
                    InputLine { words: format!("{}{wish}", self.went(input)), is_right: Some(is_right) }
                };
                inputs.map(line).collect()
            }
        }
    }

    fn walked_line(&self, input: usize) -> InputLine {
        let mut words = match self.walk.ends[input] {
            Some(End::At(state)) => format!("ends at {}", self.machine.state(state)),
            Some(End::Stuck) => "stuck".into(),
            None if input == self.walk.input => format!("at {}", self.machine.state(self.walk.at)),
            None => "not yet".into(),
        };
        match self.walk.slips.iter().filter(|slip| slip.input == input).count() {
            0 => {}
            slips => words += &format!(" · {}", counted(slips, "slip")),
        }
        InputLine { words, is_right: None }
    }

    /// `stuck at 25¢ in on Refund`.
    fn went(&self, input: usize) -> String {
        let path = self.path(input);
        let (last, read) = (self.machine.state(path[path.len() - 1]), &self.machine.inputs[input].events);
        match self.end(input) {
            End::At(_) => format!("ends at {last}"),
            End::Stuck => format!("stuck at {last} on {}", self.machine.event(Some(read[path.len() - 1]))),
        }
    }

    fn expected(&self, input: usize) -> String {
        match self.machine.inputs[input].end {
            End::At(state) => format!("should end at {}", self.machine.state(state)),
            End::Stuck => "should get stuck".into(),
        }
    }

    /// What the check found, when all steps have been shown.
    pub(super) fn result(&self) -> Note {
        let (machine, found) = (&self.machine, self.difference());
        let is_built = machine.task == Task::Build;
        if self.is_right() {
            let all = format!("all {} transitions are right", found.right);
            let how = if is_built { &all } else { "every input ends where it should" };
            return Tone::Good.note(format!("The machine works: {how}.{}", also(machine.takeaway.as_deref())));
        }
        let issue = self.issue(&found);
        Tone::Warning.note(match (0..machine.inputs.len()).find(|input| !self.is_passed(*input)) {
            _ if is_built => format!("{} of {} transitions are right. {issue}", found.right, machine.answer.len()),
            Some(input) => {
                let (label, went) = (&machine.inputs[input].label, self.went(input));
                format!("“{label}” {went} but {}.{}", self.expected(input), self.astray(input))
            }
            None => format!("Every input ends where it should, but {}", small(&issue)),
        })
    }

    /// Where an input first leaves the way that it takes through the right machine.
    fn astray(&self, input: usize) -> String {
        let (machine, path) = (&self.machine, self.path(input));
        let mut steps = machine.inputs[input].events.iter().zip(&path).enumerate();
        let leaves = |(step, (event, from)): (usize, (&usize, &usize))| {
            let to = path.get(step + 1).copied();
            let rule = machine.answer.iter().find(|rule| (rule.from, rule.event) == (*from, *event));
            (to != rule.map(|rule| rule.to)).then_some((*event, *from, to))
        };
        steps.find_map(leaves).map_or_else(String::new, |(event, from, to)| {
            let (event, from) = (machine.event(Some(event)), machine.state(from));
            let to = to.map_or("nowhere", |to| machine.state(to));
            format!(" It goes astray at {event} out of {from}, which leads to {to}.")
        })
    }

    /// The first thing to look at.
    fn issue(&self, found: &Difference) -> String {
        let machine = &self.machine;
        if let [bare, ..] = found.bare[..] {
            let Transition { from, to, .. } = self.transitions[bare];
            return format!(
                "The arrow from {} to {} has no event yet. Drop one on it, or drag its “?” back to the shelf.",
                machine.state(from),
                machine.state(to)
            );
        }
        if let [(place, rule), ..] = found.astray[..] {
            let (one, rule) = (&self.transitions[place], &machine.answer[rule]);
            let (right, now) = (machine.state(rule.to), machine.state(one.to));
            let why = also(rule.why.as_deref());
            return format!("{} is right, but it should lead to {right}, not {now}.{why}", machine.out_of(one));
        }
        if let [extra, ..] = found.extra[..] {
            let one = &self.transitions[extra];
            let (name, here) = (machine.event(one.event), machine.state(one.from));
            let homes: Vec<_> = machine.answer.iter().filter(|rule| Some(rule.event) == one.event).collect();
            return match homes[..] {
                [] => format!("{here} doesn’t respond to {name} in this machine."),
                [home] if home.why.is_some() => {
                    format!("{name} doesn’t happen at {here}.{}", also(home.why.as_deref()))
                }
                _ => {
                    let homes: Vec<_> = homes.iter().map(|rule| machine.state(rule.from).to_owned()).collect();
                    format!("{name} doesn’t happen at {here}. It belongs to {}.", listed(&homes))
                }
            };
        }
        found.missing.first().map_or_else(String::new, |rule| {
            let rule = &machine.answer[*rule];
            let (event, from) = (machine.event(Some(rule.event)), machine.state(rule.from));
            format!("Nothing yet says what {event} does at {from}.{}", also(rule.why.as_deref()))
        })
    }

    /// What the learner has done so far, or nothing while they have done nothing.
    pub fn share(&self) -> Option<Share> {
        self.has_begun().then(|| match self.machine.task {
            Task::Build => self.built(),
            Task::Trace => self.traced(),
            Task::Fix => self.mended(),
        })
    }

    /// The machine as text: `Closed -connect()→ SYN sent`.
    fn drawing(&self) -> String {
        let machine = &self.machine;
        let named = self.transitions.iter().filter(|one| one.event.is_some());
        let line = |one: &Transition| {
            format!("{} -{}→ {}", machine.state(one.from), machine.event(one.event), machine.state(one.to))
        };
        or_none(&named.map(line).collect::<Vec<_>>(), "; ")
    }

    /// `ac → stuck` for every input, with what `more` says about it.
    fn runs(&self, more: impl Fn(usize) -> &'static str) -> String {
        let run = |input: usize| {
            format!("{} → {}{}", self.machine.inputs[input].label, self.machine.end(self.end(input)), more(input))
        };
        (0..self.machine.inputs.len()).map(run).collect::<Vec<_>>().join(", ")
    }

    fn built(&self) -> Share {
        let (machine, found) = (&self.machine, self.difference());
        let (right, all) = (found.right, machine.answer.len());
        let takeaway = machine.takeaway.as_deref().unwrap_or("");
        let at = |event: Option<usize>, from| format!("{} at {}", machine.event(event), machine.state(from));
        let astray = found.astray.iter().map(|(place, _)| machine.out_of(&self.transitions[*place]));
        let extra = found.extra.iter().map(|place| &self.transitions[*place]).map(|one| at(one.event, one.from));
        let wrong: Vec<_> = astray.chain(extra).collect();
        let missing = found.missing.iter().map(|rule| &machine.answer[*rule]);
        let missing: Vec<_> = missing.map(|rule| at(Some(rule.event), rule.from)).collect();

        let mut data = format!(
            "transitions: {}; right {right}/{all}; wrong {}; missing {}",
            self.drawing(),
            or_none(&wrong, ", "),
            or_none(&missing, ", ")
        );
        if self.is_checked() {
            data += &format!("; runs {}", self.runs(|_| ""));
        }
        if found.is_none() {
            let goals = machine.states.iter().filter(|state| state.kind == Some(StateKind::Goal));
            let goals: Vec<_> = goals.map(|state| state.label.clone()).collect();
            let reaches = if goals.is_empty() { String::new() } else { format!(", and it reaches {}", listed(&goals)) };
            let learner = format!("My machine works: all {all} transitions are right{reaches}.");
            return Share::new(&learner, &data, &format!("Yes, that’s the machine. {takeaway}"));
        }
        let doubts =
            if wrong.is_empty() { String::new() } else { format!("; I’m not sure about {}", listed(&wrong)) };
        let learner = format!("I have {right} of {all} transitions right so far{doubts}.");
        let praise = match right {
            0 => "Let’s look at one transition at a time.".into(),
            _ => {
                format!("Good start: {} {} right.", counted(right, "transition"), if right == 1 { "is" } else { "are" })
            }
        };
        let mut reply = format!("{praise} {}", self.issue(&found));
        if missing.len() > 1 {
            // The first one has just been named when nothing else is wrong.
            let is_named = wrong.is_empty() && found.bare.is_empty();
            let rest = counted(missing.len() - usize::from(is_named), "transition");
            reply += &format!(" After that, {rest} still to draw.");
        }
        Share::new(&learner, &data, &collapse(&reply))
    }

    fn mended(&self) -> Share {
        let machine = &self.machine;
        let is_there = |list: &[Transition], one: &Transition| {
            list.iter().any(|other| (other.from, other.event, other.to) == (one.from, one.event, one.to))
        };
        let added: Vec<_> =
            self.transitions.iter().filter(|one| one.event.is_some() && !is_there(&machine.drawn, one)).collect();
        let has_moved = |one: &Transition| added.iter().any(|new| (new.from, new.event) == (one.from, one.event));
        let removed = machine.drawn.iter().filter(|one| !is_there(&self.transitions, one) && !has_moved(one));
        let changes = added.iter().map(|one| format!("{} now goes to {}", machine.out_of(one), machine.state(one.to)));
        let changes: Vec<_> = changes.chain(removed.map(|one| format!("removed {}", machine.out_of(one)))).collect();

        let all = machine.inputs.len();
        let passed = (0..all).filter(|input| self.is_passed(*input)).count();
        let learner = match changes[..] {
            [] => format!("I haven’t changed anything yet; {passed} of {all} inputs end where they should."),
            _ => format!("I changed it so {}. {passed} of {all} inputs now end where they should.", listed(&changes)),
        };
        let runs = self.runs(|input| if self.is_passed(input) { " (ok)" } else { " (wrong)" });
        let data = format!("changes: {}; machine: {}; runs {runs}", or_none(&changes, "; "), self.drawing());

        let found = self.difference();
        let reply = if found.is_none() {
            // What is there now is right.
            let first = machine.drawn.iter().find(|one| !is_there(&self.transitions, one));
            let wrong = first.map_or_else(String::new, |one| {
                let why = also(one.event.and_then(|event| machine.why(one.from, event)));
                format!(" {} was going to {}.{why}", machine.out_of(one), machine.state(one.to))
            });
            format!("That’s the fix.{wrong}{}", also(machine.takeaway.as_deref()))
        } else {
            let so_far = if passed == all {
                "Every input now ends where it should, but the machine isn’t quite the intended one.".into()
            } else {
                format!("Not yet: {} of {all} inputs still go wrong.", all - passed)
            };
            format!("{so_far} {}", self.issue(&found))
        };
        Share::new(&learner, &data, &collapse(&reply))
    }

    fn traced(&self) -> Share {
        let (machine, walk) = (&self.machine, &self.walk);
        let Walk { ends, slips, .. } = walk;
        let label = |input: usize| machine.inputs[input].label.as_str();
        let here = machine.state(walk.at);
        let done: Vec<_> = ends.iter().enumerate().filter_map(|(input, end)| Some((input, (*end)?))).collect();
        let wrong = |before: &str| match slips.len() {
            0 => String::new(),
            count => format!(", {before} {}", counted(count, "wrong move")),
        };
        let learner = if done.is_empty() {
            format!("I’m {} steps into “{}”, at {here}{}.", walk.step, label(walk.input), wrong("after"))
        } else {
            let went = |(input, end): &(usize, End)| match end {
                End::At(state) => format!("{} ended at {}", label(*input), machine.state(*state)),
                End::Stuck => format!("{} got stuck", label(*input)),
            };
            let names: Vec<_> = done.iter().map(|(input, _)| format!("“{}”", label(*input))).collect();
            let ends = listed(&done.iter().map(went).collect::<Vec<_>>());
            format!("I stepped {} through the machine: {ends}{}.", listed(&names), wrong("with"))
        };

        let so_far = ends.iter().enumerate().map(|(input, end)| match end {
            Some(end) => format!("{} → {}", label(input), machine.end(*end)),
            None if input == walk.input => format!("{} → at {here} after {}", label(input), walk.step),
            None => format!("{} → not tried", label(input)),
        });
        let read = |slip: &Slip| machine.event(Some(machine.inputs[slip.input].events[slip.step]));
        let mistakes = slips.iter().map(|slip| {
            let Slip { input, step, at, chose, right } = *slip;
            let (chose, right) = (machine.end(chose), machine.end(right));
            let (label, step, event, at) = (label(input), step + 1, read(slip), machine.state(at));
            format!("“{label}” step {step}: chose {chose} for {event} at {at} (right: {right})")
        });
        let data = format!(
            "traces: {}; mistakes: {}",
            so_far.collect::<Vec<_>>().join(", "),
            or_none(&mistakes.collect::<Vec<_>>(), "; ")
        );

        let reply = match slips.first() {
            None => {
                let notes = done.iter().filter_map(|(input, _)| machine.inputs[*input].note.as_deref());
                let notes = notes.fold(String::new(), |all, note| all + " " + note);
                format!("Every step right.{notes}{}", also(machine.takeaway.as_deref()))
            }
            Some(slip) => {
                let (event, from) = (read(slip), machine.state(slip.at));
                let mut reply = format!(
                    "Look again at step {} of “{}”: you were at {from} and read {event}.",
                    slip.step + 1,
                    label(slip.input)
                );
                let _ = match (slip.right, slip.chose) {
                    (End::Stuck, _) => {
                        write!(reply, " There’s no {event} arrow there, so the machine is stuck.")
                    }
                    (right, End::Stuck) => {
                        write!(reply, " The {event} arrow from {from} goes to {}.", machine.end(right))
                    }
                    (right, chose) => {
                        let [right, chose] = [right, chose].map(|end| machine.end(end));
                        write!(reply, " The {event} arrow from {from} goes to {right}, not {chose}.")
                    }
                };
                let input = &machine.inputs[slip.input];
                reply + &also(machine.why(slip.at, input.events[slip.step])) + &also(input.note.as_deref())
            }
        };
        Share::new(&learner, &data, &collapse(&reply))
    }
}
