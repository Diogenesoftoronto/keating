//! A learner at the workbench.

use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

use super::{
    Workbench,
    expression::{Id, Line, Side},
    moves::{Crossing, Factor, Move, MoveKind, Slip, Spot, moves},
    route::Route,
};
use crate::{
    interactive::{Tone, counted, small},
    number,
};

/// A line, and the move that led to it.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub line: Line,
    /// `Move −5 to the right side`, or `start`.
    pub label: String,
    pub(super) kind: MoveKind,
}

/// A question that the learner has to answer before they go on. There is a `?` in the line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub question: String,
    pub answers: Vec<String>,
}

/// How a move went, or what to try.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    /// The words to begin with, set off from the others.
    pub head: String,
    pub body: String,
    pub tone: Tone,
}

#[derive(Debug, Clone)]
enum Asked {
    /// Which sign a term gets on the other side.
    Sign(Box<Move>, Box<Crossing>),
    /// Which number to take out.
    Factor(Vec<Move>),
}

#[derive(Debug, Clone)]
struct Open {
    line: Line,
    choice: Choice,
    asked: Asked,
}

/// What the tutor hears about beside the moves.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Event {
    Slip(Slip),
    Sign { is_right: bool },
    Rewind,
    Hint,
}

#[derive(Debug, Clone)]
pub struct EquationRun {
    pub(super) bench: Arc<Workbench>,
    pub(super) steps: Vec<Step>,
    pub(super) cursor: usize,
    pub(super) events: Vec<Event>,
    /// How many terms changed their sign without a question.
    crossings: u64,
    open: Option<Open>,
    finding: Option<Finding>,
    moves: Vec<Move>,
    menu: Vec<Move>,
}

impl Step {
    /// Whether it counts as a move.
    pub(super) fn is_move(&self) -> bool {
        !matches!(self.kind, MoveKind::Stay | MoveKind::Reorder)
    }
}

impl Tone {
    fn finding(self, head: impl Into<String>, body: impl Into<String>) -> Finding {
        Finding { head: head.into(), body: body.into(), tone: self }
    }
}

impl EquationRun {
    pub fn new(bench: Arc<Workbench>) -> Self {
        let start = Step { line: bench.line.clone(), label: "start".into(), kind: MoveKind::Stay };
        let mut run = Self {
            bench,
            steps: vec![start],
            cursor: 0,
            events: vec![],
            crossings: 0,
            open: None,
            finding: None,
            moves: vec![],
            menu: vec![],
        };
        run.find_moves();
        run
    }

    pub fn bench(&self) -> &Workbench {
        &self.bench
    }

    pub(super) fn here(&self) -> &Step {
        &self.steps[self.cursor]
    }

    /// The line on the workbench.
    pub fn line(&self) -> &Line {
        self.open.as_ref().map_or(&self.here().line, |open| &open.line)
    }

    /// All lines so far. Those after [`Self::cursor`] stay until the learner makes another move.
    pub fn steps(&self) -> &[Step] {
        &self.steps
    }

    pub fn cursor(&self) -> usize {
        self.cursor
    }

    /// Everything that the learner can do with the line, by what they take in hand.
    pub fn moves(&self) -> &[Move] {
        &self.moves
    }

    /// The same to choose from by name: first the moves, then the slips. Empty when the goal is reached.
    pub fn menu(&self) -> &[Move] {
        &self.menu
    }

    /// What the learner has to choose now.
    pub fn choice(&self) -> Option<&Choice> {
        self.open.as_ref().map(|open| &open.choice)
    }

    pub fn finding(&self) -> Option<&Finding> {
        self.finding.as_ref()
    }

    pub fn is_done(&self) -> bool {
        self.open.is_none() && self.bench.goal.is_reached(&self.here().line, self.bench.letter)
    }

    fn find_moves(&mut self) {
        (self.moves, self.menu) = Default::default();
        if self.open.is_some() {
            return;
        }
        let line = &self.here().line;
        let asks_sign = self.bench.fade_after.is_some_and(|count| self.crossings >= count);
        let mut seen = HashSet::new();
        // Taking out a factor is one move for each thing in hand. The number comes after it.
        let one_for_all = |one: Move| match one.kind.factor() {
            Some(factor) => seen.insert((one.subject, factor.sum)).then(|| taking_out(line, one.subject, factor.sum)),
            None => Some(one),
        };
        let mut moves: Vec<_> = moves(line, asks_sign).into_iter().filter_map(one_for_all).collect();
        // What can only stay where it is cannot be taken in hand.
        let is_free = |one: &&Move| one.kind != MoveKind::Stay;
        let free: HashSet<_> = moves.iter().filter(is_free).map(|one| one.subject).collect();
        moves.retain(|one| free.contains(&one.subject));
        if !self.is_done() {
            self.menu = menu(&moves);
        }
        self.moves = moves;
    }

    /// Makes one of [`Self::moves`] or of the [`Self::menu`]. For a slip the learner reads why it is wrong, and the
    /// line stays as it is.
    pub fn make(&mut self, one: &Move) -> Option<String> {
        let one = self.moves.iter().chain(&self.menu).find(|own| *own == one)?.clone();
        if one.line.exact_key() == self.here().line.exact_key() {
            return None;
        }
        match &one.kind {
            MoveKind::Slip(slip) => {
                let [head, why] = self.slip(slip.clone(), &one.line);
                self.finding = Some(Tone::Warning.finding(&head, &why));
                Some(format!("{head} {why} The line is unchanged."))
            }
            MoveKind::Factor(Factor { sum, .. }) => {
                let options = factors(&self.here().line, one.subject, *sum);
                let answers: Vec<_> =
                    options.iter().filter_map(|one| one.kind.factor()?.number).map(number::text).collect();
                let said = format!("Choices: {}.", answers.join(", "));
                let question = "Which number goes into every term? Take it out in front.";
                Some(format!("{} {said}", self.ask(one.line, question, answers, Asked::Factor(options))))
            }
            MoveKind::Cross(crossing) if crossing.is_asked => {
                let Crossing { term, text, to, .. } = crossing;
                let question = format!("{term} crossed the =. Which sign does it take on the {}?", to.name());
                let answers = ["+", "−"].map(|sign| format!("{sign}{text}")).to_vec();
                Some(self.ask(
                    one.line.clone(),
                    &question,
                    answers,
                    Asked::Sign(one.clone().into(), crossing.clone().into()),
                ))
            }
            _ => {
                let does = one.does.clone();
                Some(self.arrive(one, &does))
            }
        }
    }

    fn slip(&mut self, slip: Slip, wrong: &Line) -> [String; 2] {
        let words = self.bench.explain(&slip, wrong);
        self.events.push(Event::Slip(slip));
        words
    }

    fn ask(&mut self, line: Line, question: &str, answers: Vec<String>, asked: Asked) -> String {
        self.finding = None;
        self.open = Some(Open { line, choice: Choice { question: question.into(), answers }, asked });
        self.find_moves();
        question.into()
    }

    /// Goes on with the line of a move.
    fn arrive(&mut self, one: Move, does: &str) -> String {
        let bench = self.bench.clone();
        self.crossings += u64::from(matches!(&one.kind, MoveKind::Cross(crossing) if !crossing.is_asked));
        self.steps.truncate(self.cursor + 1);
        self.cursor += 1;
        let is_reorder = one.kind == MoveKind::Reorder;
        self.steps.push(Step { line: one.line, label: one.label, kind: one.kind });
        self.open = None;
        self.find_moves();
        let line = &self.here().line;
        let finding = if self.is_done() {
            let shortest = bench
                .route(&bench.line)
                .map_or_else(String::new, |route| format!("; the shortest route takes {}", route.moves));
            let body = format!("{}{shortest}. {}", self.moves_made(), bench.check(line));
            Tone::Good.finding(bench.done(line), body)
        } else if is_reorder {
            Tone::Good.finding("Reordered.", "Same terms, same value, new order.")
        } else {
            Tone::Good.finding(format!("{does}."), bench.balance(line))
        };
        let said = format!("{} {} Line {}: {}", finding.head, finding.body, self.steps.len(), line.text());
        self.finding = Some(finding);
        said
    }

    /// Answers the [`Self::choice`]. After a wrong answer the question stays.
    pub fn choose(&mut self, answer: usize) -> Option<String> {
        let Open { line, choice, asked } = self.open.clone()?;
        let words = choice.answers.get(answer)?;
        match asked {
            Asked::Sign(one, crossing) => {
                let is_negative = answer == 1;
                let line = line.settled(is_negative);
                let is_right = is_negative != crossing.was_negative;
                self.events.push(Event::Sign { is_right });
                if !is_right {
                    return Some(self.try_again(Slip::Sign(*crossing), &line, "Pick again."));
                }
                let verb = if is_negative { "subtracted from" } else { "added to" };
                let said = self.arrive(Move { line, ..*one }, &format!("{words}: {verb} both sides"));
                let is_done = self.is_done();
                if let Some(finding) = self.finding.as_mut().filter(|_| !is_done) {
                    finding.head = format!("Right: it lands as {words}.");
                }
                Some(said)
            }
            Asked::Factor(options) => {
                let one = options.into_iter().nth(answer)?;
                if let MoveKind::Slip(slip) = one.kind {
                    return Some(self.try_again(slip, &one.line, "Choose again."));
                }
                let does = one.does.clone();
                let said = self.arrive(one, &does);
                if let Some(finding) = self.bench.not_yet(words, &self.here().line) {
                    self.finding = Some(finding);
                }
                Some(said)
            }
        }
    }

    fn try_again(&mut self, slip: Slip, wrong: &Line, again: &str) -> String {
        let [head, why] = self.slip(slip, wrong);
        self.finding = Some(Tone::Warning.finding(&head, format!("{why} {again}")));
        format!("{head} {why}")
    }

    /// Goes back to a line, or forward again.
    pub fn rewind(&mut self, step: usize) -> Option<String> {
        let line = self.steps.get(step).filter(|_| step != self.cursor || self.open.is_some())?.line.text();
        let head = format!("Back to line {}: {line}.", step + 1);
        let is_last = step + 1 == self.steps.len();
        let body = if is_last { "" } else { "Your later lines stay listed until you make a new move." };
        self.finding = Some(Tone::Plain.finding(&head, body));
        self.events.push(Event::Rewind);
        self.cursor = step;
        self.open = None;
        self.find_moves();
        Some(head)
    }

    /// The line that [`Self::undo`] goes back to. An open question is taken back first.
    fn before(&self) -> Option<usize> {
        if self.open.is_some() { Some(self.cursor) } else { self.cursor.checked_sub(1) }
    }

    pub fn can_undo(&self) -> bool {
        self.before().is_some()
    }

    pub fn undo(&mut self) -> Option<String> {
        self.rewind(self.before()?)
    }

    /// Whether there is something to show to the tutor, or to begin again.
    pub fn has_begun(&self) -> bool {
        self.steps.len() > 1 || !self.events.is_empty()
    }

    pub fn restart(&mut self) -> String {
        *self = Self::new(self.bench.clone());
        format!("Started over: {}", self.bench.line.text())
    }

    /// Looks for the shortest way from the line to the goal. That can take a second, so it is best done beside the
    /// screen after each move: [`Self::hint`] and [`Self::share`] need it, and the last move too.
    pub fn look_ahead(&self) {
        self.bench.route(&self.here().line);
    }

    pub fn can_hint(&self) -> bool {
        self.open.is_none() && !self.is_done()
    }

    pub fn hint(&mut self) -> Option<String> {
        if !self.can_hint() {
            return None;
        }
        self.events.push(Event::Hint);
        let finding = match self.bench.route(&self.here().line) {
            Some(Route { moves, first: Some(first) }) => {
                let (next, gesture) = (next(&first), first.kind.gesture());
                let body = match first.kind {
                    MoveKind::Factor(_) => format!(
                        "Look for the largest number that goes into every number in front. To do it, {gesture}."
                    ),
                    _ => format!("To do it, {gesture}. {} left on the shortest route.", counted(moves, "move")),
                };
                Tone::Plain.finding(format!("Try: {next}."), body)
            }
            _ => Tone::Plain.finding("No short route found from here.", "Rewind a step or start over."),
        };
        let said = format!("{} {}", finding.head, finding.body);
        self.finding = Some(finding);
        Some(said)
    }
}

/// A move in a sentence: `move −5 to the right side`. Which factor to take out is not said.
pub(super) fn next(one: &Move) -> String {
    match one.kind {
        MoveKind::Factor(_) => "take out a common factor".into(),
        _ => small(&one.label),
    }
}

fn taking_out(line: &Line, subject: Id, sum: Id) -> Move {
    Move {
        subject,
        carries: subject,
        spot: Spot::LeftOf(sum),
        line: line.with_factor_asked(sum),
        kind: MoveKind::Factor(Factor { sum, number: None }),
        label: "Take out a common factor".into(),
        does: "Take out a common factor. Which number? You choose after you drop.".into(),
        is_wild: false,
    }
}

/// The numbers to take out with a term in hand, or with the sum itself all of them.
fn factors(line: &Line, subject: Id, sum: Id) -> Vec<Move> {
    let number = |one: Move| {
        let factor = one.kind.factor().filter(|factor| factor.sum == sum && [one.subject, sum].contains(&subject))?;
        Some((factor.number? as u32, one))
    };
    let mut options = BTreeMap::new();
    for (number, one) in moves(line, false).into_iter().filter_map(number) {
        options.entry(number).or_insert(one);
    }
    options.into_values().collect()
}

fn menu(moves: &[Move]) -> Vec<Move> {
    let mut seen = HashSet::new();
    let mut menu: Vec<_> = moves
        .iter()
        .filter(|one| one.kind != MoveKind::Stay)
        .cloned()
        .map(|mut one| {
            if let MoveKind::Factor(factor) = &one.kind {
                one.subject = factor.sum;
                one.label = "Take out a common factor (then choose the number)".into();
            }
            one
        })
        .filter(|one| {
            let order = if one.kind == MoveKind::Reorder { one.line.exact_key() } else { String::new() };
            seen.insert(format!("{}|{}{order}", one.label, one.line.loose_key()))
        })
        .collect();
    menu.sort_by_key(|one| one.kind.rank());
    menu
}

impl MoveKind {
    /// The order in the menu.
    fn rank(&self) -> u8 {
        match self {
            Self::Stay | Self::Cross(_) => 0,
            Self::Combine => 1,
            Self::Distribute => 2,
            Self::Divide => 3,
            Self::Multiply => 4,
            Self::Cancel => 5,
            Self::Merge => 6,
            Self::Power => 7,
            Self::Factor(_) => 8,
            Self::Reorder => 9,
            Self::Slip(_) => 10,
        }
    }

    /// How a move is made by hand.
    fn gesture(&self) -> &'static str {
        match self {
            Self::Cross(_) | Self::Multiply => "drag it across the =",
            Self::Divide => "drag the number across the = and drop it under the other side",
            Self::Distribute => "drop it on the bracket",
            Self::Cancel => "drop one number on the other",
            Self::Power => "drag the exponent down under its bracket",
            Self::Factor(_) => "drag a number out past the left edge, then choose",
            Self::Combine | Self::Merge | Self::Stay | Self::Reorder | Self::Slip(_) => "drop one on the other",
        }
    }
}

impl Crossing {
    /// Whether it is a plain number that went to a side.
    pub(super) fn is_number_to(&self, side: Side) -> bool {
        self.to == side && self.text.chars().all(|letter| letter.is_ascii_digit())
    }
}
