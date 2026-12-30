//! Expressions as they stand on the workbench. A number is never negative:
//! signs stand before the terms of a sum.

use std::{
    cmp::Ordering,
    collections::BTreeSet,
    fmt::Write as _,
    sync::atomic::{AtomicU64, Ordering::Relaxed},
};

use crate::{number, text};

/// The name of a node. A node that a move leaves alone keeps it, so that a
/// drawing can let it glide to its new place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Id(u64);

impl Id {
    pub(super) fn new() -> Self {
        static LAST: AtomicU64 = AtomicU64::new(0);
        Self(LAST.fetch_add(1, Relaxed))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub id: Id,
    pub form: Form,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Form {
    Number(f64),
    /// `?` stands for a factor that the learner still has to choose.
    Letter(char),
    /// Two or more terms, or one with a minus.
    Sum(Vec<Term>),
    /// Two or more factors, and none of them is a product.
    Product(Vec<Node>),
    Fraction {
        top: Box<Node>,
        bottom: Box<Node>,
    },
    Power {
        base: Box<Node>,
        exponent: Box<Node>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Term {
    pub is_negative: bool,
    /// Whether the learner still has to choose the sign.
    pub is_asked: bool,
    pub node: Node,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

/// An equation, or an expression alone.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub left: Node,
    pub right: Option<Node>,
}

impl Term {
    pub(super) fn new(is_negative: bool, node: Node) -> Self {
        Self { is_negative, is_asked: false, node }
    }

    /// `−5`, `3x`, `−(x + 1)`.
    pub(super) fn signed(&self) -> String {
        format!("{}{}", if self.is_negative { "−" } else { "" }, self.node.bracketed())
    }

    pub(super) fn key(&self) -> String {
        format!("{}{}", if self.is_negative { '-' } else { '+' }, self.node.loose_key())
    }
}

impl Side {
    pub fn other(self) -> Self {
        match self {
            Self::Left => Self::Right,
            Self::Right => Self::Left,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

impl Node {
    pub(super) fn new(form: Form) -> Self {
        Self { id: Id::new(), form }
    }

    pub(super) fn number(value: f64) -> Self {
        Self::new(Form::Number(value))
    }

    /// Terms as a node: sums inside are taken apart, and one term without a minus stands alone.
    pub(super) fn sum(terms: Vec<Term>, id: Id) -> Self {
        let mut flat = Vec::with_capacity(terms.len());
        for term in terms {
            match term.node.form {
                Form::Sum(inner) => flat.extend(
                    inner.into_iter().map(|inner| Term::new(term.is_negative != inner.is_negative, inner.node)),
                ),
                _ => flat.push(term),
            }
        }
        match &flat[..] {
            [] => Self::number(0.0),
            [Term { is_negative: false, is_asked: false, .. }] => flat.remove(0).node,
            _ => Self { id, form: Form::Sum(flat) },
        }
    }

    pub(super) fn product(factors: Vec<Self>, id: Id) -> Self {
        let mut flat: Vec<_> = factors.into_iter().flat_map(Self::into_factors).collect();
        match flat.len() {
            0 => Self::number(1.0),
            1 => flat.remove(0),
            _ => Self { id, form: Form::Product(flat) },
        }
    }

    pub(super) fn fraction(top: Self, bottom: Self, id: Id) -> Self {
        if bottom.is_number(1.0) {
            return top;
        }
        Self { id, form: Form::Fraction { top: top.into(), bottom: bottom.into() } }
    }

    pub(super) fn power(base: Self, exponent: Self, id: Id) -> Self {
        if exponent.is_number(1.0) {
            return base;
        }
        Self { id, form: Form::Power { base: base.into(), exponent: exponent.into() } }
    }

    pub(super) fn exponent(&self) -> Option<f64> {
        match &self.form {
            Form::Power { exponent, .. } => match exponent.form {
                Form::Number(value) => Some(value),
                _ => None,
            },
            _ => None,
        }
    }

    pub(super) fn is_number(&self, value: f64) -> bool {
        self.form == Form::Number(value)
    }

    pub(super) fn terms(&self) -> Vec<Term> {
        match &self.form {
            Form::Sum(terms) => terms.clone(),
            _ => vec![Term::new(false, self.clone())],
        }
    }

    pub(super) fn factors(&self) -> &[Self] {
        match &self.form {
            Form::Product(factors) => factors,
            _ => std::slice::from_ref(self),
        }
    }

    fn into_factors(self) -> Vec<Self> {
        match self.form {
            Form::Product(factors) => factors,
            _ => vec![self],
        }
    }

    /// The parts of a node, from left to right.
    pub fn parts(&self) -> Vec<&Self> {
        match &self.form {
            Form::Number(_) | Form::Letter(_) => vec![],
            Form::Sum(terms) => terms.iter().map(|term| &term.node).collect(),
            Form::Product(factors) => factors.iter().collect(),
            Form::Fraction { top: first, bottom: second } | Form::Power { base: first, exponent: second } => {
                vec![first, second]
            }
        }
    }

    /// The same node with other parts.
    fn with_parts(&self, mut change: impl FnMut(&Self) -> Self) -> Self {
        let id = self.id;
        match &self.form {
            Form::Number(_) | Form::Letter(_) => self.clone(),
            Form::Sum(terms) => {
                let term = |term: &Term| Term { node: change(&term.node), ..*term };
                Self::sum(terms.iter().map(term).collect(), id)
            }
            Form::Product(factors) => Self::product(factors.iter().map(change).collect(), id),
            Form::Fraction { top, bottom } => Self::fraction(change(top), change(bottom), id),
            Form::Power { base, exponent } => Self::power(change(base), change(exponent), id),
        }
    }

    pub(super) fn find(&self, id: Id) -> Option<&Self> {
        if self.id == id { Some(self) } else { self.parts().into_iter().find_map(|part| part.find(id)) }
    }

    /// The node with another one in the place of a part, in its simplest form.
    fn replaced(&self, id: Id, new: &Self) -> Self {
        if self.id == id { new.normal() } else { self.with_parts(|part| part.replaced(id, new)) }
    }

    fn normal(&self) -> Self {
        self.with_parts(Self::normal)
    }

    /// A copy whose nodes all have new names.
    pub(super) fn copy(&self) -> Self {
        let form = match &self.form {
            Form::Number(_) | Form::Letter(_) => self.form.clone(),
            Form::Sum(terms) => Form::Sum(terms.iter().map(|term| Term { node: term.node.copy(), ..*term }).collect()),
            Form::Product(factors) => Form::Product(factors.iter().map(Self::copy).collect()),
            Form::Fraction { top, bottom } => Form::Fraction { top: top.copy().into(), bottom: bottom.copy().into() },
            Form::Power { base, exponent } => {
                Form::Power { base: base.copy().into(), exponent: exponent.copy().into() }
            }
        };
        Self::new(form)
    }

    /// Whether the learner still has to choose something in it.
    fn is_open(&self) -> bool {
        match &self.form {
            Form::Letter(letter) => *letter == '?',
            Form::Sum(terms) if terms.iter().any(|term| term.is_asked) => true,
            _ => self.parts().into_iter().any(Self::is_open),
        }
    }

    /// The same for nodes that differ only in names and in the order of factors.
    pub(super) fn key(&self) -> String {
        self.written(false)
    }

    /// The same also for nodes that differ in the order of terms.
    pub(super) fn loose_key(&self) -> String {
        self.written(true)
    }

    fn written(&self, is_loose: bool) -> String {
        let written = |node: &Self| node.written(is_loose);
        match &self.form {
            Form::Number(value) => number::text(*value),
            Form::Letter(letter) => letter.to_string(),
            Form::Sum(terms) => {
                let sign = |term: &Term| if term.is_negative { '-' } else { '+' };
                let mut terms: Vec<_> =
                    terms.iter().map(|term| format!("{}{}", sign(term), written(&term.node))).collect();
                if is_loose {
                    terms.sort();
                }
                format!("({})", terms.concat())
            }
            Form::Product(factors) => {
                let mut factors: Vec<_> = factors.iter().map(written).collect();
                factors.sort();
                format!("[{}]", factors.join("*"))
            }
            Form::Fraction { top, bottom } => format!("{{{}/{}}}", written(top), written(bottom)),
            Form::Power { base, exponent } => format!("<{}^{}>", written(base), written(exponent)),
        }
    }

    fn leads_with_digit(&self) -> bool {
        match &self.form {
            Form::Number(_) => true,
            Form::Power { base, .. } => base.leads_with_digit(),
            Form::Product(factors) => factors[0].leads_with_digit(),
            _ => false,
        }
    }

    /// The node as it is written in a sentence: `2(x + 1)`, `(x + 6)/3`, `a²`.
    pub fn text(&self) -> String {
        match &self.form {
            Form::Number(value) => number::text(*value),
            Form::Letter(letter) => letter.to_string(),
            Form::Sum(terms) => terms.iter().enumerate().fold(String::new(), |mut text, (place, term)| {
                text += match (place, term.is_asked, term.is_negative) {
                    (0, true, _) => "? ",
                    (_, true, _) => " ? ",
                    (0, _, true) => "−",
                    (0, _, false) => "",
                    (_, _, true) => " − ",
                    (_, _, false) => " + ",
                };
                text + &term.node.text()
            }),
            Form::Product(factors) => factors.iter().enumerate().fold(String::new(), |mut text, (place, factor)| {
                if place > 0 && factor.leads_with_digit() {
                    text += "·";
                }
                let is_wide = matches!(factor.form, Form::Sum(_) | Form::Fraction { .. });
                text + &factor.text_in_brackets(is_wide)
            }),
            Form::Fraction { top, bottom } => {
                let part = |node: &Self| {
                    let is_wide = matches!(node.form, Form::Sum(_) | Form::Product(_) | Form::Fraction { .. });
                    node.text_in_brackets(is_wide)
                };
                format!("{}/{}", part(top), part(bottom))
            }
            Form::Power { base, exponent } => {
                let mut text = base.text_in_brackets(!matches!(base.form, Form::Number(_) | Form::Letter(_)));
                match exponent.form {
                    Form::Number(value) => text.extend(number::text(value).chars().filter_map(raised)),
                    _ => {
                        let _ = write!(text, "^({})", exponent.text());
                    }
                }
                text
            }
        }
    }

    fn text_in_brackets(&self, is_wide: bool) -> String {
        if is_wide { format!("({})", self.text()) } else { self.text() }
    }

    /// Its text, with brackets when it is a sum.
    pub(super) fn bracketed(&self) -> String {
        self.text_in_brackets(matches!(self.form, Form::Sum(_)))
    }

    /// The value, when each letter stands for a number.
    pub(super) fn value(&self, letters: &[(char, f64)]) -> f64 {
        let value = |node: &Self| node.value(letters);
        match &self.form {
            Form::Number(value) => *value,
            Form::Letter(name) => {
                letters.iter().find(|(letter, _)| letter == name).map_or(f64::NAN, |(_, value)| *value)
            }
            Form::Sum(terms) => {
                let signed = |term: &Term| if term.is_negative { -value(&term.node) } else { value(&term.node) };
                terms.iter().fold(0.0, |sum, term| sum + signed(term))
            }
            Form::Product(factors) => factors.iter().fold(1.0, |product, factor| product * value(factor)),
            Form::Fraction { top, bottom } => value(top) / value(bottom),
            Form::Power { base, exponent } => value(base).powf(value(exponent)),
        }
    }

    pub(super) fn size(&self) -> usize {
        1 + self.parts().into_iter().map(Self::size).sum::<usize>()
    }

    /// The letters in it, each once, in their order.
    pub(super) fn letters(&self) -> BTreeSet<char> {
        match self.form {
            Form::Letter(letter) => [letter].into(),
            _ => self.parts().into_iter().flat_map(Self::letters).collect(),
        }
    }
}

/// `²` for `2`.
pub(super) fn raised(digit: char) -> Option<char> {
    Some(['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'][digit.to_digit(10)? as usize])
}

/// The order of factors: numbers and brackets before letters, and `a`, `A`, `b`, as the web app's language has it.
pub(super) fn by_name(left: &Node, right: &Node) -> Ordering {
    const SIGNS: &str = "-?()[]{}*/^+<>";
    let rank = |letter: char| match SIGNS.find(letter) {
        Some(place) => (0, place as u32),
        None => (if letter.is_ascii_digit() { 1 } else { 2 }, u32::from(letter.to_ascii_lowercase())),
    };
    let [left, right] = [left.key(), right.key()];
    left.chars().map(rank).cmp(right.chars().map(rank)).then_with(|| {
        let is_large = |letter: char| letter.is_ascii_uppercase();
        left.chars().map(is_large).cmp(right.chars().map(is_large))
    })
}

impl Line {
    /// Reads `3x - 5 = x + 7` or `(a + b)^2`.
    pub(super) fn parse(source: &str) -> Option<Self> {
        if text::length(source) > 80 {
            return None;
        }
        let mut parser = Parser { tokens: tokens(source)?, place: 0 };
        let left = parser.sum()?;
        let right = if parser.takes("=") { Some(parser.sum()?) } else { None };
        (parser.place == parser.tokens.len()).then_some(Self { left, right })
    }

    pub fn side(&self, side: Side) -> Option<&Node> {
        match side {
            Side::Left => Some(&self.left),
            Side::Right => self.right.as_ref(),
        }
    }

    pub(super) fn sides(&self) -> impl Iterator<Item = &Node> {
        [Some(&self.left), self.right.as_ref()].into_iter().flatten()
    }

    pub(super) fn with_side(&self, side: Side, node: &Node) -> Self {
        let mut line = self.clone();
        match side {
            Side::Left => line.left = node.normal(),
            Side::Right => line.right = Some(node.normal()),
        }
        line
    }

    pub(super) fn replaced(&self, id: Id, new: &Node) -> Self {
        let replaced = |node: &Node| node.replaced(id, new);
        Self { left: replaced(&self.left), right: self.right.as_ref().map(replaced) }
    }

    pub fn text(&self) -> String {
        self.sides().map(Node::text).collect::<Vec<_>>().join(" = ")
    }

    /// The line while the learner chooses a factor of a sum: `?(6x + 9)`.
    pub(super) fn with_factor_asked(&self, sum: Id) -> Self {
        let Some(node) = self.sides().find_map(|side| side.find(sum)) else { return self.clone() };
        self.replaced(sum, &Node::product(vec![Node::new(Form::Letter('?')), node.clone()], Id::new()))
    }

    pub(super) fn is_open(&self) -> bool {
        self.sides().any(Node::is_open)
    }

    /// The same for lines that differ only in the order of terms and factors.
    pub(super) fn loose_key(&self) -> String {
        self.sides().map(Node::loose_key).collect::<Vec<_>>().join("=")
    }

    /// The same only for lines that are written alike.
    pub(super) fn exact_key(&self) -> String {
        format!("{}{}", self.sides().map(Node::key).collect::<Vec<_>>().join("="), self.text())
    }

    pub(super) fn letters(&self) -> BTreeSet<char> {
        self.sides().flat_map(Node::letters).collect()
    }

    pub(super) fn size(&self) -> usize {
        self.sides().map(Node::size).sum()
    }

    /// The line with the sign that the learner chose.
    pub(super) fn settled(&self, is_negative: bool) -> Self {
        fn settled(node: &Node, is_negative: bool) -> Node {
            let mut node = node.clone();
            if let Form::Sum(terms) = &mut node.form {
                for term in terms.iter_mut().filter(|term| term.is_asked) {
                    (term.is_negative, term.is_asked) = (is_negative, false);
                }
            }
            node.with_parts(|part| settled(part, is_negative))
        }
        Self {
            left: settled(&self.left, is_negative),
            right: self.right.as_ref().map(|right| settled(right, is_negative)),
        }
    }
}

struct Parser {
    tokens: Vec<String>,
    place: usize,
}

fn tokens(source: &str) -> Option<Vec<String>> {
    let mut tokens: Vec<String> = vec![];
    let mut is_digit = false;
    for letter in source.chars() {
        let was_digit = std::mem::replace(&mut is_digit, letter.is_ascii_digit());
        let sign = match letter {
            letter if text::is_space(letter) => continue,
            '−' | '–' | '—' => "-",
            '·' | '×' => "*",
            '÷' => "/",
            '²' | '³' => {
                tokens.extend(["^".into(), if letter == '²' { "2" } else { "3" }.into()]);
                // `x²3` is read as `x^23`.
                is_digit = true;
                continue;
            }
            letter if letter.is_ascii_digit() && was_digit => {
                tokens.last_mut()?.push(letter);
                continue;
            }
            letter if letter.is_ascii_alphanumeric() || "-+*/()=^".contains(letter) => &letter.to_string(),
            _ => return None,
        };
        tokens.push(sign.to_owned());
    }
    Some(tokens)
}

impl Parser {
    fn next(&self) -> Option<&str> {
        self.tokens.get(self.place).map(String::as_str)
    }

    fn takes(&mut self, token: &str) -> bool {
        let is_next = self.next() == Some(token);
        self.place += usize::from(is_next);
        is_next
    }

    fn sum(&mut self) -> Option<Node> {
        let mut terms = vec![Term::new(self.takes("-"), self.product()?)];
        loop {
            let is_negative = self.takes("-");
            if !is_negative && !self.takes("+") {
                return Some(Node::sum(terms, Id::new()));
            }
            terms.push(Term::new(is_negative, self.product()?));
        }
    }

    fn product(&mut self) -> Option<Node> {
        let mut factors = vec![self.factor()?];
        while self.takes("*") || self.next().is_some_and(|next| next == "(" || next.starts_with(is_name)) {
            factors.push(self.factor()?);
        }
        let mut node = Node::product(factors, Id::new());
        while self.takes("/") {
            let bottom = self.factor().filter(|bottom| !bottom.is_number(0.0))?;
            node = Node::fraction(node, bottom, Id::new());
        }
        Some(node)
    }

    fn factor(&mut self) -> Option<Node> {
        let base = self.atom()?;
        if !self.takes("^") {
            return Some(base);
        }
        let exponent = self.atom().filter(|exponent| matches!(exponent.form, Form::Number(_)))?;
        Some(Node::power(base, exponent, Id::new()))
    }

    fn atom(&mut self) -> Option<Node> {
        if self.takes("(") {
            let node = self.sum()?;
            return self.takes(")").then_some(node);
        }
        let token = self.next()?;
        let node = match token.chars().next()? {
            digit if digit.is_ascii_digit() => Node::number(token.parse().ok().filter(|value| *value <= 9999.0)?),
            letter if letter.is_ascii_alphabetic() => Node::new(Form::Letter(letter)),
            _ => return None,
        };
        self.place += 1;
        Some(node)
    }
}

fn is_name(letter: char) -> bool {
    letter.is_ascii_alphanumeric()
}
