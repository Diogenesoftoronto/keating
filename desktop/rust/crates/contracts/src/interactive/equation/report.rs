//! What stands beside the line, and what a learner shares of their work.

use std::slice;

use super::{
    EquationRun, Finding, Goal, Workbench, exact,
    expression::{Form, Line, Node, Side, Term},
    moves::{Crossing, MoveKind, Slip, coefficients},
    route::Route,
    run::{Event, Step, next},
};
use crate::{
    document::interactive::Share,
    interactive::{Tone, counted, listed, small},
    number,
};

/// A number for each letter.
type Numbers = Vec<(char, f64)>;

/// `a = 2, b = 3`.
fn named(numbers: &Numbers) -> String {
    let named = |(letter, value): &(char, f64)| format!("{letter} = {}", written(*value));
    if numbers.is_empty() {
        return "these numbers".into();
    }
    numbers.iter().map(named).collect::<Vec<_>>().join(", ")
}

/// A number in a sentence: `−3`, `7/3` or `0.71`.
fn written(value: f64) -> String {
    if !value.is_finite() {
        return "undefined".into();
    }
    let (sign, size) = (if value <= -1e-9 { "−" } else { "" }, value.abs());
    let is_whole = |number: f64| (number - number::round(number)).abs() < 1e-9;
    match (1..=60).map(f64::from).find(|below| is_whole(size * below)) {
        Some(1.0) => format!("{sign}{}", number::text(number::round(size))),
        Some(below) => format!("{sign}{}/{below}", number::text(number::round(size * below))),
        None => format!("{sign}{}", number::fixed(size, 2)),
    }
}

/// Terms as they stand in one sum: `3x − 5`.
fn together(terms: &[Term]) -> Node {
    Node::new(Form::Sum(terms.to_vec()))
}

impl Workbench {
    /// Numbers to try a line with: the solution, or small ones.
    fn numbers(&self) -> Numbers {
        match self.solution {
            Some(solution) => vec![(self.letter, solution)],
            None => self.line.letters().into_iter().zip([2.0, 3.0, 5.0, 7.0].into_iter().cycle()).collect(),
        }
    }

    /// That a line still holds.
    pub(super) fn balance(&self, line: &Line) -> String {
        let numbers = self.numbers();
        let value = |node: &Node| written(node.value(&numbers));
        let (at, left) = (named(&numbers), value(&line.left));
        match (self.goal, &line.right) {
            (Goal::Isolate, Some(right)) => format!("Still balanced at {at}: {left} = {}.", value(right)),
            (Goal::Equivalent, Some(right)) => format!("Still true at {at}: {left} = {}.", value(right)),
            _ => format!("Same value as {} at {at}: {left}.", self.line.left.text()),
        }
    }

    /// That the last line is right.
    pub(super) fn check(&self, line: &Line) -> String {
        let (Some(solution), Line { left, right: Some(right) }) = (self.solution, &self.line) else {
            return self.balance(line);
        };
        let side = |node: &Node| format!("{} = {}", node.text(), written(node.value(&self.numbers())));
        let solution = written(solution);
        format!("Check in the original: {} and {} when {} = {solution}.", side(left), side(right), self.letter)
    }

    pub(super) fn done(&self, line: &Line) -> String {
        let text = line.text();
        match self.goal {
            Goal::Isolate => format!("{} is on its own: {text}.", self.letter),
            Goal::Equivalent => "Both sides read the same, so the two expressions are equal for every value.".into(),
            Goal::Simplify => format!("Fully simplified: {text}."),
            Goal::Expand => format!("Fully expanded: {text}."),
            Goal::Factor => format!("Factored: {text}."),
        }
    }

    /// That a number was a common factor, but not the largest.
    pub(super) fn not_yet(&self, number: &str, line: &Line) -> Option<Finding> {
        if self.goal != Goal::Factor || self.goal.is_reached(line, self.letter) {
            return None;
        }
        let text = line.text();
        let inside = text.trim_start_matches(|letter: char| letter.is_ascii_digit());
        Some(Finding {
            head: format!("{number} is a common factor: {text}."),
            body: format!(
                "But the numbers in {inside} still share a factor, so it isn't fully factored. Drop the {number} back on the bracket, or Undo, and take out a bigger one."
            ),
            tone: Tone::Plain,
        })
    }

    /// What is wrong with a slip, and why.
    pub(super) fn explain(&self, slip: &Slip, wrong: &Line) -> [String; 2] {
        let numbers = self.numbers();
        let (at, value) = (named(&numbers), |node: &Node| written(node.value(&numbers)));
        // Now and then a wrong line is true for the one number that is tried. Then nothing is said about it.
        let differ = |pair: &[String; 2]| pair[0] != pair[1];
        let sides = wrong.right.as_ref().map(|right| [value(&wrong.left), value(right)]).filter(differ);
        match slip {
            Slip::Unlike { terms, result } => {
                let [one, two] = terms;
                let is_first = !one.node.letters().is_empty();
                let (moving, fixed) = if is_first { (one, two) } else { (two, one) };
                let letter = moving.node.letters().first().copied().unwrap_or(self.letter);
                let number = numbers.iter().find(|(name, _)| *name == letter).map_or(1.0, |(_, number)| *number);
                // With 1 for the letter, both are always the same.
                let (number, ending) = match number {
                    1.0 => (2.0, ""),
                    _ if wrong.right.is_some() => (number, ", and the two sides stop matching"),
                    _ => (number, ""),
                };
                let value = |node: &Node| written(node.value(&[(letter, number)]));
                let (both, alone) = (together(terms), together(slice::from_ref(result)));
                let [first, second, third, moving, fixed] = [one, two, result, moving, fixed].map(Term::signed);
                [
                    format!("{first} and {second} aren't like terms, so they can't become {third}."),
                    format!(
                        "{moving} changes when {letter} changes; {fixed} stays put. At {letter} = {}, {} is {}, but {third} is {}{ending}.",
                        written(number),
                        both.text(),
                        value(&both),
                        value(&alone),
                    ),
                ]
            }
            Slip::DivideOne { number, sum, rest } => {
                let number = number::text(*number);
                let breaks = sides.map_or_else(String::new, |[left, right]| {
                    format!(" With {at} this line gives {left} = {right}, so the balance breaks.")
                });
                [
                    format!("Dividing by {number} has to reach every term on that side, not just one."),
                    format!("({sum})/{number} isn't {rest}.{breaks} Move the other term across first, then divide."),
                ]
            }
            Slip::Power { power, result } => {
                let numbers = Some([value(power), value(result)]).filter(differ);
                let (power, result, count) = (power.text(), result.text(), power.exponent().unwrap_or_default());
                let example = numbers.map_or_else(String::new, |[left, right]| {
                    format!(" With {at}: {power} = {left}, but {result} = {right}.")
                });
                let (what, name) = match count {
                    2.0 => ("Squaring a sum means multiplying it by itself", "square"),
                    _ => ("A power of a sum is the whole sum times itself", "power"),
                };
                [
                    format!("{power} isn't {result}."),
                    format!(
                        "{what}, which makes cross terms.{example} Drag the {count} down under the bracket to write the {name} out."
                    ),
                ]
            }
            Slip::NotCommon { number, coefficient, sum } => {
                let (rest, coefficient) = (written(coefficient / number), number::text(*coefficient));
                [
                    format!("{number} doesn't go into {coefficient}, so it isn't a common factor of {}.", sum.text()),
                    format!(
                        "Taking {number} out means every term has to be {number} times a whole number, but {coefficient} ÷ {number} = {rest}. Pick a number that goes into every number in front."
                    ),
                ]
            }
            Slip::Sign(Crossing { term, text, was_negative, to, .. }) => {
                let off = sides.map_or_else(String::new, |[left, right]| {
                    format!("At {at} that's {left} = {right}: off balance. ")
                });
                let (how, sign) = match was_negative {
                    true => (format!("adding {text} to"), '+'),
                    false => (format!("subtracting {text} from"), '−'),
                };
                let from = to.other().name();
                [
                    format!("If {term} kept its sign, the line would read {}.", wrong.text()),
                    format!(
                        "{off}Clearing {term} from the {from} means {how} both sides, so it arrives as {sign}{text}."
                    ),
                ]
            }
        }
    }

    /// The answer to what the learner wanted to know, once the goal is reached.
    fn answer(&self, end: &Line) -> String {
        let (start, result) = (self.line.text(), end.text());
        let plain = format!("{start} = {result}.");
        match (self.goal, &self.guess, &self.line.right) {
            (Goal::Isolate, ..) => {
                self.solution.map_or(plain, |solution| format!("{} = {}.", self.letter, written(solution)))
            }
            (Goal::Equivalent, _, Some(right)) => {
                let letters: Vec<_> = self.line.letters().iter().map(char::to_string).collect();
                let always = if letters.is_empty() {
                    String::new()
                } else {
                    format!(" for every value of {}", listed(&letters))
                };
                let [left, right, end] = [&self.line.left, right, &end.left].map(Node::text);
                format!("Yes: both sides become {end}, so {left} and {right} are equal{always}.")
            }
            (Goal::Factor, ..) => {
                let number = end.left.factors().iter().find(|factor| matches!(factor.form, Form::Number(_)));
                let Some((number, numbers)) = number.zip(coefficients(&self.line.left)) else { return plain };
                let numbers: Vec<_> = numbers.into_iter().map(number::text).collect();
                format!(
                    "{plain} {} is the largest number that goes into {}, and multiplying back out gives {start} again.",
                    number.text(),
                    listed(&numbers)
                )
            }
            (_, Some(guess), _) => self.compared(guess, end, &plain),
            _ => plain,
        }
    }

    /// Whether the learner's guess was right, and else what is different.
    fn compared(&self, guess: &Node, end: &Line, plain: &str) -> String {
        let (start, name) = (&self.line.left, guess.text());
        if exact::are_same(&end.left, guess) == Some(true) {
            return format!("Yes: {}, which is the same as {name}.", plain.trim_end_matches('.'));
        }
        let (have, want) = (end.left.terms(), guess.terms());
        let not_in = |terms: &[Term], others: &[Term]| -> Vec<String> {
            let is_new = |term: &&Term| others.iter().all(|other| other.key() != term.key());
            terms
                .iter()
                .filter(is_new)
                .map(|term| term.signed().replacen('−', "− ", usize::from(term.is_negative)))
                .collect()
        };
        let (extra, missing) = (not_in(&have, &want), not_in(&want, &have));
        let differences = [
            (!extra.is_empty()).then(|| format!("it has {} as well", extra.join(" and "))),
            (!missing.is_empty()).then(|| format!("it has no {}", missing.join(" or "))),
        ];
        let differences: Vec<_> = differences.into_iter().flatten().collect();
        let differences = if differences.is_empty() { "the terms differ".into() } else { differences.join(", and ") };
        let numbers = exact::where_different(start, guess).unwrap_or_else(|| self.numbers());
        let value = |node: &Node| written(node.value(&numbers));
        format!(
            "No. {plain} Compared with {name}, {differences}. At {}: {} = {}, but {name} = {}.",
            named(&numbers),
            start.text(),
            value(start),
            value(guess)
        )
    }
}

impl Slip {
    /// What the learner tried.
    fn phrase(&self) -> String {
        match self {
            Self::Unlike { terms, result } => format!("turning {} into {}", together(terms).text(), result.signed()),
            Self::DivideOne { number, sum, .. } => {
                format!("dividing only one term of {sum} by {}", number::text(*number))
            }
            Self::Power { power, result } => format!("writing {} as {}", power.text(), result.text()),
            Self::NotCommon { number, coefficient, .. } => {
                format!("taking out {number}, which doesn't go into {}", number::text(*coefficient))
            }
            Self::Sign(crossing) => format!("letting {} keep its sign as it crossed", crossing.term),
        }
    }

    /// Its name for the tutor, and what it teaches.
    fn lesson(&self) -> (&'static str, &'static str) {
        match self {
            Self::Unlike { .. } => {
                ("unlike", "Only like terms combine: one changes with the letter and the other doesn't.")
            }
            Self::DivideOne { .. } => ("divide-one", "A division has to reach every term on that side."),
            Self::Power { .. } => ("power", "A squared bracket is the bracket times itself, cross terms and all."),
            Self::Sign(_) => ("sign", "Moving a term across means doing the opposite to both sides."),
            Self::NotCommon { .. } => {
                ("not-common", "A common factor has to go into every number in front, not just one of them.")
            }
        }
    }
}

/// The list without what is in it already.
fn each_once<T: PartialEq>(items: impl Iterator<Item = T>) -> Vec<T> {
    items.fold(vec![], |mut list, item| {
        if !list.contains(&item) {
            list.push(item);
        }
        list
    })
}

impl EquationRun {
    /// The moves that led to the line. A new order does not count.
    fn made(&self) -> Vec<&Step> {
        self.steps[..=self.cursor].iter().filter(|step| step.is_move()).collect()
    }

    pub(super) fn moves_made(&self) -> String {
        counted(self.made().len(), "move")
    }

    /// `2 moves`, or `Done in 3 moves`.
    pub fn count(&self) -> String {
        match self.is_done() {
            true => format!("Done in {}", self.moves_made()),
            false if self.made().is_empty() => "Drag a term".into(),
            false => self.moves_made(),
        }
    }

    /// How to begin, until there is something else to read.
    pub fn guide(&self) -> Option<&'static str> {
        let is_new = self.made().is_empty() && self.finding().is_none() && self.choice().is_none();
        is_new.then(|| self.bench.guide())
    }

    /// What a screen reader says for a line in the list.
    pub fn step_name(&self, step: usize) -> String {
        let Step { line, label, .. } = &self.steps[step];
        let after = if step == 0 { String::new() } else { format!(", after: {label}") };
        let place = if step == self.cursor { " (current)" } else { ", go back here" };
        format!("Line {}: {}{after}{place}", step + 1, line.text())
    }

    /// What the tutor gets. There is nothing to show before the learner has begun.
    pub fn share(&self) -> Option<Share> {
        if !self.has_begun() {
            return None;
        }
        let (bench, end) = (&*self.bench, &self.here().line);
        let (made, name) = (self.made(), end.text());
        let (count, moves) = (made.len(), self.moves_made());
        let is_reached = bench.goal.is_reached(end, bench.letter);
        let best = bench.route(&bench.line);
        let detours = self.detours();
        let answer = is_reached.then(|| bench.answer(end));

        let slips =
            || self.events.iter().filter_map(|event| if let Event::Slip(slip) = event { Some(slip) } else { None });
        let kinds = each_once(slips().map(Slip::lesson));
        let phrases = each_once(slips().map(Slip::phrase));
        let events = |wanted: fn(&Event) -> bool| self.events.iter().filter(|event| wanted(event)).count();
        let signs = events(|event| matches!(event, Event::Sign { .. }));
        let right = events(|event| matches!(event, Event::Sign { is_right: true }));
        let rewinds = events(|event| matches!(event, Event::Rewind));

        let mut reply: Vec<String> = answer.iter().cloned().collect();
        if is_reached {
            reply.extend(self.compared_with(best.as_ref(), &detours));
        } else {
            reply.push(match count {
                1.. => format!("You're at {name}."),
                _ if self.cursor > 0 => {
                    format!("You've reordered the terms to {name}, so the equation itself is still unchanged.")
                }
                _ => format!("The equation is still unchanged: {name}."),
            });
            if let Some(Route { moves, first: Some(first) }) = bench.route(end) {
                reply.push(format!(
                    "{moves} more move{} would finish it; next, {}.",
                    if moves == 1 { "" } else { "s" },
                    next(&first)
                ));
            }
        }
        if let [phrase, more @ ..] = &phrases[..] {
            let saw = match (bench.line.right.is_some(), more.is_empty()) {
                (true, true) => "it break the balance",
                (true, false) => "each one break the balance",
                (false, true) => "why it doesn't work",
                (false, false) => "why they don't work",
            };
            let tried = if more.is_empty() { phrase.clone() } else { listed(&phrases) };
            reply.push(format!("Along the way you tried {tried}, and saw {saw}."));
        }
        if let [(_, lesson)] = kinds[..] {
            reply.push(lesson.into());
        }
        if signs > 0 && kinds.iter().all(|(kind, _)| *kind != "sign") {
            let terms = if signs == 1 { "a term" } else { "terms" };
            reply.push(format!("When {terms} crossed the =, you chose the new sign yourself."));
        }
        if rewinds > 0 {
            let times = match rewinds {
                1 => "once".into(),
                2 => "twice".into(),
                _ => format!("{rewinds} times"),
            };
            reply.push(format!("You rewound {times} to look back, which is a good way to test an idea."));
        }
        if let Some(solution) = bench.solution.filter(|_| is_reached) {
            let side = written(bench.line.left.value(&bench.numbers()));
            let solution = written(solution);
            reply.push(format!("Check in the original: both sides come to {side} when {} = {solution}.", bench.letter));
        }
        if count == 0 && phrases.is_empty() {
            reply.push(
                "Pick up any term and try a move; nothing you try can break the equation without me saying why.".into(),
            );
        }

        let learner = match (is_reached, bench.goal) {
            (false, _) => format!("I got as far as {name}."),
            (true, Goal::Equivalent) => format!("I showed both sides are the same in {moves}."),
            (true, _) => format!("I got {name} in {moves}."),
        };
        let kinds: Vec<_> = kinds.into_iter().map(|(kind, _)| kind).collect();
        let labels: Vec<_> = made.iter().map(|step| &*step.label).collect();
        let shortest = best.map_or_else(|| "?".into(), |best| best.moves.to_string());
        let data = [
            format!("goal={}", bench.goal.name()),
            format!("start=\"{}\"", bench.line.text()),
            format!("end=\"{name}\""),
            format!("reached={is_reached}"),
            format!("moves={count}"),
            format!("shortest={shortest}"),
            format!("detours={}", detours.len()),
            format!("rewinds={rewinds}"),
            format!("slips={}", if kinds.is_empty() { "none".into() } else { kinds.join(",") }),
            format!("signs={right}/{signs}"),
            format!("hints={}", events(|event| matches!(event, Event::Hint))),
            format!("path={}", labels.join(" > ")),
        ];
        let answer = answer.map(|answer| format!("answer=\"{answer}\""));
        let data = data.into_iter().chain(answer).collect::<Vec<_>>().join("; ");
        Some(Share::new(&learner, &data, &reply.join(" ")))
    }

    /// The moves after which the goal was no nearer.
    fn detours(&self) -> Vec<usize> {
        let left = |step: &Step| self.bench.route(&step.line).map(|route| route.moves);
        let left: Vec<_> = self.steps[..=self.cursor].iter().map(left).collect();
        let is_detour = |step: &usize| {
            self.steps[*step].is_move()
                && left[step - 1].zip(left[*step]).is_some_and(|(before, after)| after >= before)
        };
        (1..left.len()).filter(is_detour).collect()
    }

    /// The learner's way beside the shortest.
    fn compared_with(&self, best: Option<&Route>, detours: &[usize]) -> Vec<String> {
        let (made, bench) = (self.made(), &self.bench);
        let Some(best) = best else { return vec![] };
        if made.len() <= best.moves {
            return vec![format!("You did it in {}, as short as this one gets.", self.moves_made())];
        }
        let mut words =
            vec![format!("You got there in {}; the shortest route takes {}.", self.moves_made(), best.moves)];
        if !detours.is_empty() {
            let place = |step: &usize| format!("line {} ({})", step + 1, small(&self.steps[*step].label));
            let places: Vec<_> = detours.iter().take(2).map(place).collect();
            // A number that goes to the side where the letter will be has to come back.
            let side = if matches!(self.here().line.left.form, Form::Letter(_)) { Side::Left } else { Side::Right };
            let is_number = |step: &usize| matches!(&self.steps[*step].kind, MoveKind::Cross(crossing) if crossing.is_number_to(side));
            let why = match bench.goal {
                Goal::Isolate if detours.iter().any(is_number) => format!(
                    "which carried a number to the side where {} ends up, so it had to cross back later",
                    bench.letter
                ),
                Goal::Isolate => format!("which didn't bring {} closer to being alone", bench.letter),
                _ => "which didn't bring the goal closer".into(),
            };
            let extra = if made.len() - best.moves == 1 { "move" } else { "moves" };
            words.push(format!("The extra {extra} came at {}, {why}.", places.join(" and ")));
        }
        let first = best.first.as_ref().filter(|first| made.first().is_none_or(|made| made.label != first.label));
        words.extend(first.map(|first| format!("A quicker start: {}.", small(&first.label))));
        words
    }
}
