//! When a line is what the learner works towards, and the shortest way there.

use std::{collections::HashSet, sync::PoisonError};

use super::{
    Goal, Workbench,
    expression::{Form, Line, Node},
    moves::{Move, MoveKind, coefficients, common, moves, rest_key},
};

/// How many lines the search looks at before it gives up.
const MOST_LINES: usize = 6000;
const MOST_MOVES: usize = 12;
/// How much larger than the first line another one can be on a sensible way.
const ROOM: usize = 12;

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Route {
    pub moves: usize,
    /// Nothing when there is nothing left to do.
    pub first: Option<Move>,
}

impl Goal {
    pub(super) fn is_reached(self, line: &Line, letter: char) -> bool {
        if line.is_open() {
            return false;
        }
        let Line { left, right } = line;
        match (self, right) {
            (Self::Isolate, Some(right)) => {
                let is_alone = |node: &Node| node.form == Form::Letter(letter);
                is_alone(left) && is_plain(right) || is_alone(right) && is_plain(left)
            }
            (Self::Equivalent, Some(right)) => left.loose_key() == right.loose_key(),
            (Self::Isolate | Self::Equivalent, None) | (Self::Factor, Some(_)) => false,
            (Self::Simplify | Self::Expand, _) => line.sides().all(is_simplified),
            (Self::Factor, None) => is_factored(left),
        }
    }
}

impl Workbench {
    /// The shortest way from a line to the goal.
    pub(super) fn route(&self, line: &Line) -> Option<Route> {
        let mut routes = self.routes.lock().unwrap_or_else(PoisonError::into_inner);
        routes.entry(line.loose_key()).or_insert_with(|| shortest(line, self.goal, self.letter)).clone()
    }
}

/// Whether a node is one number, also below zero or as a fraction that cannot be reduced.
fn is_plain(node: &Node) -> bool {
    match &node.form {
        Form::Number(_) => true,
        Form::Sum(terms) => terms.len() == 1 && is_plain(&terms[0].node),
        Form::Fraction { top, bottom } => match (&top.form, &bottom.form) {
            (Form::Number(top), Form::Number(bottom)) => common(&[*top, *bottom]) == 1.0,
            _ => false,
        },
        _ => false,
    }
}

/// Whether nothing is left to multiply out or to combine.
fn is_simplified(node: &Node) -> bool {
    let mut seen = HashSet::new();
    node.terms().iter().all(|term| monomial(&term.node).is_some_and(|key| seen.insert(key)))
}

/// The letters of a term such as `3ab²`, unless something in it can be simplified.
fn monomial(node: &Node) -> Option<String> {
    let factors = node.factors();
    let mut letters = HashSet::new();
    for (place, factor) in factors.iter().enumerate() {
        let letter = match &factor.form {
            Form::Number(value) if place == 0 && (factors.len() == 1 || *value != 1.0) => continue,
            Form::Letter(letter) => letter,
            Form::Power { base, exponent } => match (&base.form, &exponent.form) {
                (Form::Letter(letter), Form::Number(_)) => letter,
                _ => return None,
            },
            _ => return None,
        };
        if !letters.insert(*letter) {
            return None;
        }
    }
    let is_letter = |factor: &&Node| !matches!(factor.form, Form::Number(_));
    Some(rest_key(&factors.iter().filter(is_letter).cloned().collect::<Vec<_>>()))
}

fn is_factored(node: &Node) -> bool {
    let Form::Product(factors) = &node.form else { return false };
    let count = |is_wanted: fn(&Form) -> bool| factors.iter().filter(|factor| is_wanted(&factor.form)).count();
    let brackets: Vec<_> = factors.iter().filter(|factor| matches!(factor.form, Form::Sum(_))).collect();
    let [bracket] = brackets[..] else { return false };
    coefficients(bracket).is_some_and(|numbers| common(&numbers) == 1.0)
        && count(|form| matches!(form, Form::Fraction { .. })) == 0
        && count(|form| matches!(form, Form::Number(_))) <= 1
}

/// The moves that change more than the order, each new line once.
fn real_moves(line: &Line) -> Vec<(String, Move)> {
    let mut seen = HashSet::from([line.loose_key()]);
    let is_real =
        |one: &Move| !one.is_wild && !one.kind.is_slip() && !matches!(one.kind, MoveKind::Stay | MoveKind::Reorder);
    let new = |one: Move| {
        let key = one.line.loose_key();
        seen.insert(key.clone()).then_some((key, one))
    };
    moves(line, false).into_iter().filter(is_real).filter_map(new).collect()
}

/// The way to the goal with the fewest moves, unless it is long.
fn shortest(line: &Line, goal: Goal, letter: char) -> Option<Route> {
    if goal.is_reached(line, letter) {
        return Some(Route { moves: 0, first: None });
    }
    let room = line.size() + ROOM;
    let mut seen = HashSet::from([line.loose_key()]);
    let mut lines: Vec<(Line, Option<Move>)> = vec![(line.clone(), None)];
    for count in 1..=MOST_MOVES {
        let mut next = vec![];
        for (line, first) in &lines {
            for (key, one) in real_moves(line) {
                if count > 1 && one.line.size() > room || !seen.insert(key) {
                    continue;
                }
                let first = first.clone().unwrap_or_else(|| one.clone());
                if goal.is_reached(&one.line, letter) {
                    return Some(Route { moves: count, first: Some(first) });
                }
                next.push((one.line, Some(first)));
                if count > 1 && seen.len() > MOST_LINES {
                    return None;
                }
            }
        }
        lines = next;
    }
    None
}
