//! Every move that a line allows, and the slips that a learner can try.

use std::{collections::HashMap, iter};

use super::expression::{Form, Id, Line, Node, Side, Term, by_name};
use crate::number;

#[derive(Debug, Clone, PartialEq)]
pub struct Move {
    /// What the learner takes in hand.
    pub subject: Id,
    /// What goes along: the whole term, when the learner takes the number in front of it.
    pub carries: Id,
    pub spot: Spot,
    /// The line after the move. For a slip it is wrong, and the learner does not get it.
    pub line: Line,
    pub kind: MoveKind,
    /// `Move −5 to the right side`.
    pub label: String,
    /// `Add 5 to both sides`.
    pub does: String,
    /// Dividing or multiplying by a sum is allowed, but no sensible way leads over it.
    pub(super) is_wild: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum MoveKind {
    /// Back to where it was.
    Stay,
    Reorder,
    /// Over the equals sign.
    Cross(Crossing),
    Combine,
    Divide,
    Multiply,
    Distribute,
    Merge,
    Cancel,
    Power,
    Factor(Factor),
    Slip(Slip),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Crossing {
    /// The term as it was: `−5`.
    pub(super) term: String,
    /// The same without its sign: `5`.
    pub text: String,
    pub(super) was_negative: bool,
    pub to: Side,
    /// Whether the learner has to say which sign it gets.
    pub(super) is_asked: bool,
}

/// Taking a common factor out of a sum.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Factor {
    pub(super) sum: Id,
    /// Nothing while the learner still has to choose it.
    pub(super) number: Option<f64>,
}

/// A usual mistake. The learner can try it and reads why it is wrong.
#[derive(Debug, Clone, PartialEq)]
pub enum Slip {
    /// Combining terms that are not alike.
    Unlike { terms: [Term; 2], result: Term },
    /// Dividing one term of a sum only.
    DivideOne { number: f64, sum: String, rest: String },
    /// Squaring each term of a bracket.
    Power { power: Node, result: Node },
    /// Taking out a number that is not in every term.
    NotCommon { number: f64, coefficient: f64, sum: Node },
    /// Letting a term keep its sign when it goes to the other side.
    Sign(Crossing),
}

/// Where the learner drops it.
#[derive(Debug, Clone, PartialEq)]
pub enum Spot {
    /// Closer to its place in the line after the move than to that of any other move.
    There,
    /// The same, but beyond all these nodes, because it could also be dropped on them.
    Past {
        nodes: Vec<Id>,
        is_left: bool,
    },
    /// On a node, which takes it up.
    On(Id),
    /// Anywhere on the signs of a node.
    Over(Id),
    /// Under a node, across the equals sign.
    Below(Id),
    /// Under a bracket, or on its left or right edge.
    BelowOrEdge(Id),
    /// On the row of a node, before or after it.
    Before(Id),
    After(Id),
    /// Anywhere before a sum.
    LeftOf(Id),
}

impl MoveKind {
    /// Whether the learner gets the line of the move.
    pub fn is_slip(&self) -> bool {
        matches!(self, Self::Slip(_))
    }

    pub(super) fn factor(&self) -> Option<Factor> {
        match self {
            Self::Factor(factor) => Some(*factor),
            Self::Slip(Slip::NotCommon { number, sum, .. }) => Some(Factor { sum: sum.id, number: Some(*number) }),
            _ => None,
        }
    }
}

struct Moves<'a> {
    line: &'a Line,
    /// Whether the learner chooses the sign of a term that goes to the other side.
    asks_sign: bool,
    found: Vec<Move>,
}

/// The terms of a sum, or a side that is one term.
struct Terms<'a> {
    terms: &'a [Term],
    /// The line with other terms in their place.
    set: &'a dyn Fn(Vec<Term>) -> Line,
    /// The side that they are, unless they are only a part of one.
    side: Option<Side>,
    /// The sum, when a factor can be taken out of it.
    sum: Option<&'a Node>,
}

/// The line with other factors in their place.
type SetFactors<'a> = &'a dyn Fn(Vec<Node>) -> Line;
/// The line with other factors in their place, and others on the other side of the fraction.
type SetBoth<'a> = &'a dyn Fn(Vec<Node>, Vec<Node>) -> Line;

#[derive(Clone, Copy)]
struct Factors<'a> {
    factors: &'a [Node],
    set: SetFactors<'a>,
    /// The side that they are, and whether they divide it.
    side: Option<(Side, bool)>,
    opposite: Option<Opposite<'a>>,
}

/// The other part of a fraction.
#[derive(Clone, Copy)]
struct Opposite<'a> {
    factors: &'a [Node],
    set: SetBoth<'a>,
}

/// What is known about the surroundings of a node.
#[derive(Clone, Copy, Default)]
struct Around<'a> {
    /// Whether it moves only as a part of something else.
    is_fixed: bool,
    /// Whether it is one of several terms.
    is_term: bool,
    /// Whether it is a whole side.
    is_side: bool,
    /// Whether it is a bracket, which moves as a whole.
    is_bracket: bool,
    /// The factors of a part of a fraction.
    factors: Option<Factors<'a>>,
}

/// All moves, first by what the learner takes in hand.
pub(super) fn moves(line: &Line, asks_sign: bool) -> Vec<Move> {
    if line.is_open() {
        return vec![];
    }
    let mut moves = Moves { line, asks_sign, found: vec![] };
    for side in [Side::Left, Side::Right] {
        let Some(node) = line.side(side) else { continue };
        if !matches!(node.form, Form::Sum(_)) {
            let set = |terms| line.with_side(side, &Node::sum(terms, Id::new()));
            let terms = [Term::new(false, node.clone())];
            moves.term(node.id, &Terms { terms: &terms, set: &set, side: Some(side), sum: None }, 0);
        }
        moves.walk(node, side, Around { is_side: true, ..Around::default() });
    }
    let mut order = HashMap::new();
    for one in &moves.found {
        let next = order.len();
        order.entry(one.subject).or_insert(next);
    }
    moves.found.sort_by_key(|one| order[&one.subject]);
    moves.found
}

/// The list with an item before the one at a place.
fn with<T: Clone>(items: &[T], place: usize, item: T) -> Vec<T> {
    items[..place].iter().cloned().chain(iter::once(item)).chain(items[place..].iter().cloned()).collect()
}

/// The list without the item at `gone`, and with others for the one at `changed`.
fn changed<T: Clone>(items: &[T], gone: usize, changed: Option<(usize, Vec<T>)>) -> Vec<T> {
    let new = |(place, item): (usize, &T)| match &changed {
        _ if place == gone => vec![],
        Some((changed, new)) if *changed == place => new.clone(),
        _ => vec![item.clone()],
    };
    items.iter().enumerate().flat_map(new).collect()
}

/// The places that an item jumps over.
fn between(from: usize, to: usize) -> Vec<usize> {
    if to < from { (to..from).collect() } else { (from + 1..=to).collect() }
}

/// What stands beside a slip while the learner holds it over its place.
fn tempting(label: &str) -> String {
    format!("{label}? Drop to see what happens.")
}

fn shift(name: &str, from: usize, to: usize, count: usize) -> (MoveKind, String, &'static str) {
    if from == to {
        return (MoveKind::Stay, String::new(), "");
    }
    let label = match to {
        0 => format!("Put {name} first"),
        to if to + 1 == count => format!("Put {name} last"),
        to => format!("Shift {name} {}", if to < from { "left" } else { "right" }),
    };
    (MoveKind::Reorder, label, "Reorder: same value, new order")
}

impl Moves<'_> {
    fn add(&mut self, subject: Id, carries: Id, spot: Spot, line: Line, kind: MoveKind, words: [String; 2]) {
        let [label, does] = words;
        self.found.push(Move { subject, carries, spot, line, kind, label, does, is_wild: false });
    }

    fn term(&mut self, subject: Id, list: &Terms, at: usize) {
        let (terms, term) = (list.terms, &list.terms[at]);
        let carries = term.node.id;
        let without = changed(terms, at, None);
        let mut takers = vec![];
        for (place, other) in terms.iter().enumerate().filter(|(place, _)| *place != at) {
            let names = [term, other].map(Term::signed);
            let label = format!("Combine {} and {}", names[0], names[1]);
            let (new, kind, words) = if let Some(sum) = combined(term, other) {
                let result = sum.first().map_or_else(|| "0".into(), Term::signed);
                (sum, MoveKind::Combine, [label, format!("Combine like terms: {result}")])
            } else if let Some(wrong) = wrongly_combined(term, other) {
                let label = format!("{label} into {}", wrong.signed());
                let terms = if place < at { [other, term] } else { [term, other] }.map(Clone::clone);
                let does = tempting(&label);
                (vec![wrong.clone()], MoveKind::Slip(Slip::Unlike { terms, result: wrong }), [label, does])
            } else {
                continue;
            };
            takers.push(place);
            let line = (list.set)(changed(terms, at, Some((place, new))));
            self.add(subject, carries, Spot::On(other.node.id), line, kind, words);
        }
        for to in 0..terms.len() {
            let nodes: Vec<_> = between(at, to)
                .into_iter()
                .filter(|place| takers.contains(place))
                .map(|place| terms[place].node.id)
                .collect();
            let spot = if nodes.is_empty() { Spot::There } else { Spot::Past { nodes, is_left: to < at } };
            let (kind, label, does) = shift(&term.signed(), at, to, terms.len());
            let line = (list.set)(with(&without, to, term.clone()));
            self.add(subject, carries, spot, line, kind, [label, does.into()]);
        }
        if let (Some(sum), Form::Number(number)) = (list.sum, &term.node.form) {
            self.factor_choices(subject, sum, *number);
        }
        if let Some((from, there)) = list.side.and_then(|side| Some((side, self.line.side(side.other())?))) {
            self.crossings(subject, term, from, there, &(list.set)(without));
        }
    }

    /// Moves a term to the other side.
    fn crossings(&mut self, subject: Id, term: &Term, from: Side, there: &Node, rest: &Line) {
        let (to, carries) = (from.other(), term.node.id);
        let others = if there.is_number(0.0) { vec![] } else { there.terms() };
        let sum = if matches!(there.form, Form::Sum(_)) { there.id } else { Id::new() };
        let moved = Term { is_negative: !term.is_negative, is_asked: self.asks_sign, node: term.node.clone() };
        let (name, text) = (term.signed(), term.node.bracketed());
        let does = match (self.asks_sign, term.is_negative) {
            (true, _) => format!("{name} crosses the =. Which sign will it take?"),
            (_, true) => format!("Add {text} to both sides"),
            (_, false) => format!("Subtract {text} from both sides"),
        };
        let words = [format!("Move {name} to the {} side", to.name()), does];
        let crossing = Crossing { term: name, text, was_negative: term.is_negative, to, is_asked: self.asks_sign };
        let line = |place| rest.with_side(to, &Node::sum(with(&others, place, moved.clone()), sum));
        for place in 0..=others.len() {
            self.add(subject, carries, Spot::There, line(place), MoveKind::Cross(crossing.clone()), words.clone());
        }
        let (spot, place) = match to {
            Side::Left => (Spot::Before(there.id), 0),
            Side::Right => (Spot::After(there.id), others.len()),
        };
        self.add(subject, carries, spot, line(place), MoveKind::Cross(crossing), words);
    }

    fn factor(&mut self, list: Factors, at: usize) {
        let (factors, factor) = (list.factors, &list.factors[at]);
        let (subject, name) = (factor.id, factor.bracketed());
        let without = changed(factors, at, None);
        let mut takers = vec![];
        for (place, other) in factors.iter().enumerate().filter(|(place, _)| *place != at) {
            let other_name = other.bracketed();
            let (new, kind, words) = match (&factor.form, &other.form) {
                (Form::Sum(_), Form::Sum(_)) => {
                    let (first, second) = if place < at { (other, factor) } else { (factor, other) };
                    let new = split_over(first, second);
                    let label = format!("Split {}{} term by term", first.bracketed(), second.bracketed());
                    let does = format!("Each term of the first bracket times the second: {}", new.text());
                    (new, MoveKind::Distribute, [label, does])
                }
                (Form::Sum(_), _) | (_, Form::Sum(_)) => {
                    let new = multiplied_out(factor, other);
                    let both = if place < at { format!("{other_name}{name}") } else { format!("{name}{other_name}") };
                    let does = format!("Multiply out: {}", new.text());
                    (new, MoveKind::Distribute, [format!("Multiply out {both}"), does])
                }
                _ => {
                    let Some(new) = merged(factor, other) else { continue };
                    let does = format!("Multiply: {}", new.text());
                    (new, MoveKind::Merge, [format!("Multiply {name} by {other_name}"), does])
                }
            };
            takers.push(place);
            let line = (list.set)(changed(factors, at, Some((place, vec![new]))));
            self.add(subject, subject, Spot::On(other.id), line, kind, words);
        }
        if let Some(opposite) = list.opposite {
            for (place, other) in opposite.factors.iter().enumerate() {
                let Some([mine, theirs]) = cancelled(factor, other) else { continue };
                let mine = changed(factors, factors.len(), Some((at, mine.into_iter().collect())));
                let theirs = theirs.into_iter().collect();
                let theirs = changed(opposite.factors, opposite.factors.len(), Some((place, theirs)));
                let words = [format!("Cancel {name} against {}", other.text()), "Cancel a common factor".into()];
                self.add(subject, subject, Spot::On(other.id), (opposite.set)(mine, theirs), MoveKind::Cancel, words);
            }
        }
        for to in 0..factors.len() {
            let nodes: Vec<_> = between(at, to)
                .into_iter()
                .filter(|place| takers.contains(place))
                .map(|place| factors[place].id)
                .collect();
            let spot = if nodes.is_empty() { Spot::There } else { Spot::Past { nodes, is_left: to < at } };
            let (kind, label, does) = shift(&name, at, to, factors.len());
            self.add(
                subject,
                subject,
                spot,
                (list.set)(with(&without, to, factor.clone())),
                kind,
                [label, does.into()],
            );
        }
        let Some((from, divides)) = list.side else { return };
        let Some(there) = self.line.side(from.other()).filter(|_| !factor.is_number(0.0)) else { return };
        let rest = (list.set)(without);
        let (kind, verb) = if divides { (MoveKind::Multiply, "Multiply") } else { (MoveKind::Divide, "Divide") };
        let options = if divides { multiplied_by(there, factor) } else { divided_by(there, factor) };
        let words = format!("{verb} both sides by {name}");
        let is_wild = matches!(factor.form, Form::Sum(_) | Form::Fraction { .. });
        // Anywhere under the other side divides it. From under a line it multiplies.
        let spots = iter::repeat_n(Spot::There, options.len()).chain([Spot::Below(there.id)]);
        for (spot, side) in spots.zip(options.iter().chain(options.first())) {
            let line = rest.with_side(from.other(), side);
            self.add(subject, subject, spot, line, kind.clone(), [words.clone(), words.clone()]);
            if let Some(last) = self.found.last_mut() {
                last.is_wild = is_wild;
            }
        }
    }

    /// Taking out a common factor: any number that goes into the one in hand. The learner chooses after the drop.
    fn factor_choices(&mut self, subject: Id, sum: &Node, number: f64) {
        let Some(coefficients) = coefficients(sum) else { return };
        // Without a common factor there would be no right answer.
        if number < 2.0 || common(&coefficients) < 2.0 {
            return;
        }
        let divisors = (2..=number.min(9999.0) as u32).map(f64::from).filter(|divisor| number % divisor == 0.0);
        for divisor in divisors.take(8) {
            let name = number::text(divisor);
            let odd = coefficients.iter().find(|coefficient| *coefficient % divisor != 0.0);
            let (line, kind, words) = match odd {
                None => {
                    let new = factored(sum, divisor);
                    let words =
                        [format!("Take out the common factor {name}"), format!("Take out {name}: {}", new.text())];
                    let factor = Factor { sum: sum.id, number: Some(divisor) };
                    (self.line.replaced(sum.id, &new), MoveKind::Factor(factor), words)
                }
                Some(coefficient) => {
                    let slip = Slip::NotCommon { number: divisor, coefficient: *coefficient, sum: sum.clone() };
                    let label = format!("Take out {name}");
                    let does = tempting(&label);
                    (self.line.clone(), MoveKind::Slip(slip), [label, does])
                }
            };
            self.add(subject, subject, Spot::LeftOf(sum.id), line, kind, words);
        }
    }

    /// The number in front of a term. It takes its term along, but it can also go to the other side alone: the slip
    /// of dividing one term only.
    fn coefficient(&mut self, list: &Terms, sum: Id, at: usize, factors: &[Node]) {
        let (term, number) = (&list.terms[at], &factors[0]);
        let Form::Number(value) = number.form else { return };
        self.term(number.id, list, at);
        for (place, bracket) in factors.iter().enumerate().skip(1) {
            if matches!(bracket.form, Form::Sum(_)) {
                self.multiply_out(list, at, factors, [0, place]);
            }
        }
        if let Some(sum) = list.sum {
            self.factor_choices(number.id, sum, value);
        }
        let there = list.side.and_then(|side| Some((side, self.line.side(side.other())?)));
        let Some((from, there)) = there.filter(|_| value > 1.0) else { return };
        let mut rest = list.terms.to_vec();
        rest[at].node = Node::product(factors[1..].to_vec(), term.node.id);
        let line = (list.set)(rest.clone()).with_side(from.other(), &divided_by(there, number)[0]);
        let (name, signed) = (number::text(value), term.signed());
        let words = [
            format!("Divide by {name}, but only the {signed} term"),
            tempting(&format!("Divide by {name}, but only {signed} on the {}", from.name())),
        ];
        let whole = Node::sum(list.terms.to_vec(), sum).text();
        let slip = Slip::DivideOne { number: value, sum: whole, rest: Node::sum(rest, sum).text() };
        for spot in [Spot::There, Spot::Below(there.id)] {
            self.add(number.id, number.id, spot, line.clone(), MoveKind::Slip(slip.clone()), words.clone());
        }
    }

    /// Any factor of a term, when a bracket is among them: it can be multiplied into it, and takes its term along.
    fn inner(&mut self, list: &Terms, at: usize, factors: &[Node], place: usize) {
        self.term(factors[place].id, &Terms { sum: None, ..*list }, at);
        let is_sum = |node: &Node| matches!(node.form, Form::Sum(_));
        for other in 0..factors.len() {
            if is_sum(&factors[place]) != is_sum(&factors[other]) {
                self.multiply_out(list, at, factors, [place, other]);
            }
        }
    }

    /// Multiplies two factors of a term, one of which is a bracket.
    fn multiply_out(&mut self, list: &Terms, at: usize, factors: &[Node], [held, target]: [usize; 2]) {
        let new = multiplied_out(&factors[held], &factors[target]);
        let does = format!("Multiply out: {}", new.text());
        let mut terms = list.terms.to_vec();
        let label = format!("Multiply out {}", terms[at].node.text());
        terms[at].node = Node::product(changed(factors, held, Some((target, vec![new]))), terms[at].node.id);
        let subject = factors[held].id;
        let spot = Spot::On(factors[target].id);
        self.add(subject, subject, spot, (list.set)(terms), MoveKind::Distribute, [label, does]);
    }

    fn exponent(&mut self, power: &Node, base: &Node, exponent: &Node) {
        let Form::Number(count) = exponent.form else { return };
        let value = match base.form {
            Form::Number(base) => Some(base.powf(count)).filter(|value| *value <= 1e6),
            _ => None,
        };
        let worked = match value {
            Some(value) => Node { id: base.id, form: Form::Number(value) },
            None if (2.0..=4.0).contains(&count) => {
                let copies = (1..count as usize).map(|_| base.copy());
                Node::product(iter::once(base.clone()).chain(copies).collect(), Id::new())
            }
            None => Node::number(f64::NAN),
        };
        let subject = exponent.id;
        if !matches!(worked.form, Form::Number(value) if value.is_nan()) {
            let is_bracket = matches!(base.form, Form::Sum(_));
            let spot = if is_bracket { Spot::BelowOrEdge(base.id) } else { Spot::On(base.id) };
            let words =
                [format!("Write {} out in full", power.text()), format!("{} means {}", power.text(), worked.text())];
            self.add(subject, subject, spot, self.line.replaced(power.id, &worked), MoveKind::Power, words);
        }
        if let (Form::Sum(terms), true) = (&base.form, count >= 2.0) {
            let squared = |term: &Term| {
                let node = Node::power(term.node.clone(), Node::number(count), Id::new());
                Term::new(term.is_negative && count % 2.0 != 0.0, node)
            };
            let wrong = Node::sum(terms.iter().map(squared).collect(), Id::new());
            let verb = match count {
                2.0 => "Square each term".to_owned(),
                3.0 => "Cube each term".to_owned(),
                _ => format!("Raise each term to the power {count}"),
            };
            let label = format!("{verb}: {}", wrong.text());
            let slip = Slip::Power { power: power.clone(), result: wrong.clone() };
            for term in terms {
                let (line, spot) = (self.line.replaced(power.id, &wrong), Spot::Over(term.node.id));
                let words = [label.clone(), tempting(&label)];
                self.add(subject, subject, spot, line, MoveKind::Slip(slip.clone()), words);
            }
        }
    }

    fn walk(&mut self, node: &Node, side: Side, around: Around) {
        let line = self.line;
        let id = node.id;
        let is_fixed = around.is_fixed || around.is_term;
        let inside = Around { is_fixed, ..Around::default() };
        match &node.form {
            Form::Number(_) | Form::Letter(_) => {}
            Form::Sum(terms) => {
                let set = |terms| line.replaced(id, &Node::sum(terms, id));
                let list = Terms {
                    terms,
                    set: &set,
                    side: around.is_side.then_some(side),
                    sum: around.is_side.then_some(node),
                };
                // A bracket among factors moves as a whole.
                let is_fixed = is_fixed || around.is_bracket;
                let is_term = terms.len() > 1;
                for (at, term) in terms.iter().enumerate() {
                    if !is_fixed {
                        self.term(term.node.id, &list, at);
                        if let (true, Form::Product(factors)) = (is_term, &term.node.form) {
                            let has_bracket = factors.iter().any(|factor| matches!(factor.form, Form::Sum(_)));
                            for (place, factor) in factors.iter().enumerate() {
                                if place == 0 && matches!(factor.form, Form::Number(_)) {
                                    self.coefficient(&list, id, at, factors);
                                } else if has_bracket {
                                    self.inner(&list, at, factors, place);
                                }
                            }
                        }
                    }
                    let is_side = around.is_side && !is_term;
                    self.walk(&term.node, side, Around { is_fixed, is_term, is_side, ..Around::default() });
                }
            }
            Form::Product(factors) => {
                let set = |factors| line.replaced(id, &Node::product(factors, id));
                let own = Factors { factors, set: &set, side: around.is_side.then_some((side, false)), opposite: None };
                let list = around.factors.unwrap_or(own);
                for (at, factor) in factors.iter().enumerate() {
                    if !is_fixed {
                        self.factor(list, at);
                    }
                    self.walk(factor, side, Around { is_bracket: matches!(factor.form, Form::Sum(_)), ..inside });
                }
            }
            Form::Fraction { top, bottom } => {
                let product = |old: &Node, factors| {
                    Node::product(factors, if matches!(old.form, Form::Product(_)) { old.id } else { Id::new() })
                };
                let set = |top, bottom| line.replaced(id, &Node::fraction(top, bottom, id));
                let set_top = |factors| set(product(top, factors), (**bottom).clone());
                let set_bottom = |factors| set((**top).clone(), product(bottom, factors));
                let set_both = |mine, theirs| set(product(top, mine), product(bottom, theirs));
                let set_both_back = |mine, theirs| set_both(theirs, mine);
                let parts: [(&Node, &Node, SetFactors, SetBoth); 2] =
                    [(top, bottom, &set_top, &set_both), (bottom, top, &set_bottom, &set_both_back)];
                for (place, (part, other, set, set_both)) in parts.into_iter().enumerate() {
                    let list = Factors {
                        factors: part.factors(),
                        set,
                        side: around.is_side.then_some((side, place == 1)),
                        opposite: Some(Opposite { factors: other.factors(), set: set_both }),
                    };
                    if matches!(part.form, Form::Product(_)) {
                        self.walk(part, side, Around { factors: Some(list), ..inside });
                    } else {
                        if !is_fixed {
                            self.factor(list, 0);
                        }
                        self.walk(part, side, inside);
                    }
                }
            }
            Form::Power { base, exponent } => {
                if !is_fixed {
                    self.exponent(node, base, exponent);
                }
                self.walk(base, side, Around { is_bracket: matches!(base.form, Form::Sum(_)), ..inside });
            }
        }
    }
}

/// A term as a number and the rest. Brackets and fractions have none.
struct Parts {
    number: f64,
    /// The name of the first number in it.
    id: Option<Id>,
    rest: Vec<Node>,
}

fn parts(node: &Node) -> Option<Parts> {
    let mut parts = Parts { number: 1.0, id: None, rest: vec![] };
    for factor in node.factors() {
        match factor.form {
            Form::Sum(_) | Form::Fraction { .. } => return None,
            Form::Number(value) => {
                parts.number *= value;
                parts.id = parts.id.or(Some(factor.id));
            }
            _ => parts.rest.push(factor.clone()),
        }
    }
    Some(parts)
}

pub(super) fn rest_key(rest: &[Node]) -> String {
    let mut keys: Vec<_> = rest.iter().map(Node::key).collect();
    keys.sort();
    keys.join(",")
}

/// The numbers before the terms of a sum, without their signs.
pub(super) fn coefficients(sum: &Node) -> Option<Vec<f64>> {
    let Form::Sum(terms) = &sum.form else { return None };
    terms.iter().map(|term| parts(&term.node).map(|parts| parts.number)).collect()
}

/// The largest number that goes into all.
pub(super) fn common(numbers: &[f64]) -> f64 {
    numbers.iter().fold(0.0, |common, number| greatest(common, *number))
}

fn greatest(left: f64, right: f64) -> f64 {
    if right == 0.0 { left.abs() } else { greatest(right, left % right) }
}

fn combined(term: &Term, other: &Term) -> Option<Vec<Term>> {
    let (one, two) = (parts(&term.node)?, parts(&other.node)?);
    if rest_key(&one.rest) != rest_key(&two.rest) {
        return None;
    }
    let signed = |term: &Term, number: f64| if term.is_negative { -number } else { number };
    let sum = signed(term, one.number) + signed(other, two.number);
    if sum == 0.0 {
        return Some(vec![]);
    }
    let mut factors = two.rest;
    factors.sort_by(by_name);
    if factors.is_empty() || sum.abs() != 1.0 {
        factors.insert(0, Node { id: two.id.unwrap_or_else(Id::new), form: Form::Number(sum.abs()) });
    }
    let id = if matches!(other.node.form, Form::Product(_)) { other.node.id } else { Id::new() };
    Some(vec![Term::new(sum < 0.0, Node::product(factors, id))])
}

/// `3x`, `x` or `3`: a number and a letter, of which one may be missing.
fn linear(node: &Node) -> Option<(f64, Option<&Node>)> {
    match &node.form {
        Form::Number(value) => Some((*value, None)),
        Form::Letter(_) => Some((1.0, Some(node))),
        Form::Product(factors) => match &factors[..] {
            [Node { form: Form::Number(value), .. }, letter @ Node { form: Form::Letter(_), .. }] => {
                Some((*value, Some(letter)))
            }
            _ => None,
        },
        _ => None,
    }
}

/// The mistake that `3x − 5` is `−2x`.
fn wrongly_combined(term: &Term, other: &Term) -> Option<Term> {
    let (one, two) = (linear(&term.node)?, linear(&other.node)?);
    let letter = match (one.1, two.1) {
        (Some(letter), None) | (None, Some(letter)) => letter,
        _ => return None,
    };
    let signed = |term: &Term, number: f64| if term.is_negative { -number } else { number };
    let sum = signed(term, one.0) + signed(other, two.0);
    let letter = Node::new(letter.form.clone());
    let node = match sum.abs() {
        0.0 => return None,
        1.0 => letter,
        number => {
            let id = if matches!(other.node.form, Form::Product(_)) { other.node.factors()[0].id } else { Id::new() };
            Node::product(vec![Node { id, form: Form::Number(number) }, letter], Id::new())
        }
    };
    Some(Term::new(sum < 0.0, node))
}

/// The base and the exponent of a factor that can be merged with others.
fn power(node: &Node) -> Option<(&Node, f64)> {
    match &node.form {
        Form::Number(_) | Form::Sum(_) => None,
        Form::Power { base, exponent } => match exponent.form {
            Form::Number(count) => Some((base, count)),
            _ => None,
        },
        _ => Some((node, 1.0)),
    }
}

/// `2 · 3` or `x · x²` as one factor.
fn merged(factor: &Node, other: &Node) -> Option<Node> {
    if let (Form::Number(one), Form::Number(two)) = (&factor.form, &other.form) {
        return Some(Node { id: other.id, form: Form::Number(one * two) });
    }
    let ((base, one), (other_base, two)) = (power(factor)?, power(other)?);
    if base.key() != other_base.key() {
        return None;
    }
    let count = Form::Number(one + two);
    let (id, base, exponent) = match &other.form {
        Form::Power { base, exponent } => (other.id, base.clone(), Node { id: exponent.id, form: count }),
        _ => (Id::new(), other.clone().into(), Node::new(count)),
    };
    Some(Node { id, form: Form::Power { base, exponent: exponent.into() } })
}

fn times(factor: &Node, node: &Node) -> Node {
    match &node.form {
        Form::Fraction { top, bottom } => Node::fraction(times(factor, top), (**bottom).clone(), node.id),
        Form::Sum(_) => Node::product(vec![factor.clone(), node.clone()], Id::new()),
        _ => factor.factors().iter().fold(node.clone(), |product, factor| times_one(factor, product)),
    }
}

fn times_one(factor: &Node, node: Node) -> Node {
    if factor.is_number(1.0) {
        return node;
    }
    if node.is_number(1.0) {
        return factor.clone();
    }
    let id = if matches!(node.form, Form::Product(_)) { node.id } else { Id::new() };
    let mut factors = node.factors().to_vec();
    let taken = factors.iter().enumerate().find_map(|(place, other)| Some((place, merged(factor, other)?)));
    if let Some((place, merged)) = taken {
        factors[place] = merged;
    } else {
        // Numbers first, then letters in their order, so that a·b and b·a read the same.
        let is_number = |node: &Node| matches!(node.form, Form::Number(_));
        let mut place = factors.iter().take_while(|other| is_number(other)).count();
        if !is_number(factor) {
            place += factors[place..].iter().take_while(|other| by_name(other, factor).is_lt()).count();
        }
        factors.insert(place, factor.clone());
    }
    Node::product(factors, id)
}

/// A factor times a bracket, term by term. Either of the two can be the bracket.
fn multiplied_out(held: &Node, target: &Node) -> Node {
    let copy;
    let (factor, bracket) = match target.form {
        Form::Sum(_) => (held, target),
        _ => {
            copy = held.copy();
            (target, &copy)
        }
    };
    let mut product = vec![];
    for (place, term) in factor.terms().into_iter().enumerate() {
        for other in bracket.terms() {
            let node = if place == 0 { other.node } else { other.node.copy() };
            product.push(Term::new(term.is_negative != other.is_negative, times(&term.node.copy(), &node)));
        }
    }
    Node::sum(product, bracket.id)
}

/// `(a + b)(c + d)` as `a(c + d) + b(c + d)`.
fn split_over(first: &Node, second: &Node) -> Node {
    let term =
        |term: Term| Term::new(term.is_negative, Node::product(vec![term.node.copy(), second.copy()], Id::new()));
    Node::new(Form::Sum(first.terms().into_iter().map(term).collect()))
}

/// What is left of two factors above and below a line.
fn cancelled(factor: &Node, other: &Node) -> Option<[Option<Node>; 2]> {
    if let (Form::Number(one), Form::Number(two)) = (&factor.form, &other.form) {
        let common = greatest(*one, *two);
        let left = |number: f64, id| (number != common).then(|| Node { id, form: Form::Number(number / common) });
        return (common > 1.0).then(|| [left(*one, Id::new()), left(*two, other.id)]);
    }
    let ((base, one), (other_base, two)) = (power(factor)?, power(other)?);
    let common = one.min(two);
    if base.key() != other_base.key() || common == 0.0 {
        return None;
    }
    let left = |node: &Node, count: f64| match &node.form {
        _ if count == 0.0 => None,
        Form::Power { base, exponent } => {
            let exponent = Node { id: exponent.id, form: Form::Number(count) };
            Some(Node::power((**base).clone(), exponent, node.id))
        }
        _ => Some(node.clone()),
    };
    Some([left(factor, one - common).map(|node| node.copy()), left(other, two - common)])
}

/// All ways to write a side when it is divided by a factor.
fn divided_by(side: &Node, factor: &Node) -> Vec<Node> {
    match &side.form {
        Form::Sum(terms) if terms.len() == 1 => negated(divided_by(&terms[0].node, factor), side.id),
        Form::Fraction { top, bottom } => every_place(bottom, factor)
            .into_iter()
            .map(|bottom| Node::fraction((**top).clone(), bottom, side.id))
            .collect(),
        _ => vec![Node::fraction(side.clone(), factor.clone(), Id::new())],
    }
}

fn multiplied_by(side: &Node, factor: &Node) -> Vec<Node> {
    match &side.form {
        Form::Sum(terms) if terms.len() == 1 => negated(multiplied_by(&terms[0].node, factor), side.id),
        Form::Fraction { top, bottom } => {
            every_place(top, factor).into_iter().map(|top| Node::fraction(top, (**bottom).clone(), side.id)).collect()
        }
        _ => every_place(side, factor),
    }
}

fn negated(nodes: Vec<Node>, id: Id) -> Vec<Node> {
    nodes.into_iter().map(|node| Node::sum(vec![Term::new(true, node)], id)).collect()
}

/// A factor at every place in a product.
fn every_place(node: &Node, factor: &Node) -> Vec<Node> {
    let id = if matches!(node.form, Form::Product(_)) { node.id } else { Id::new() };
    let factors = node.factors();
    (0..=factors.len()).map(|place| Node::product(with(factors, place, factor.clone()), id)).collect()
}

/// `6x + 9` as `3(2x + 3)`.
fn factored(sum: &Node, divisor: f64) -> Node {
    let term = |term: Term| {
        let Some(Parts { number, id, mut rest }) = parts(&term.node) else { return term };
        if number != divisor || rest.is_empty() {
            rest.insert(0, Node { id: id.unwrap_or_else(Id::new), form: Form::Number(number / divisor) });
        }
        let id = if matches!(term.node.form, Form::Product(_)) { term.node.id } else { Id::new() };
        Term::new(term.is_negative, Node::product(rest, id))
    };
    let terms = sum.terms().into_iter().map(term).collect();
    Node::product(vec![Node::number(divisor), Node { id: sum.id, form: Form::Sum(terms) }], Id::new())
}
