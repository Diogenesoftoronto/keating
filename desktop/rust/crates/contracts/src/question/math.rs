//! Checks answers to arithmetic and to linear equations with exact fractions.
//! It is small on purpose and no algebra system: what it cannot decide stays
//! ungraded. The Rust version of `packages/learner-contracts/src/math-verification.ts`.

use num_bigint::{BigInt, Sign};
use num_integer::Integer;
use serde_json::{Value, json};

use crate::text;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    Arithmetic {
        expression: String,
    },
    /// An equation in `x`.
    LinearEquation {
        left: String,
        right: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Right,
    Wrong,
    /// The problem or the answer is outside of what can be checked here.
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verification {
    pub verdict: Verdict,
    pub reason: &'static str,
    /// The right answer, and what the given one comes to.
    pub expected: Option<String>,
    pub actual: Option<String>,
}

impl Problem {
    /// Reads a problem that can be checked. Unknown fields do not matter.
    pub fn read(value: &Value) -> Option<Self> {
        let side = |name: &str| {
            let side = value[name].as_str()?;
            parse(side, value["kind"] == "linear-equation").ok()?;
            Some(text::trim(side).to_owned())
        };
        match value["kind"].as_str()? {
            "arithmetic" => Some(Self::Arithmetic { expression: side("expression")? }),
            "linear-equation" if value["variable"] == "x" => {
                Some(Self::LinearEquation { left: side("left")?, right: side("right")? })
            }
            _ => None,
        }
    }

    pub(crate) fn json(&self) -> Value {
        match self {
            Self::Arithmetic { expression } => json!({"kind": "arithmetic", "expression": expression}),
            Self::LinearEquation { left, right } => {
                json!({"kind": "linear-equation", "left": left, "right": right, "variable": "x"})
            }
        }
    }

    /// The question in Keating's own words. It takes the place of what the tutor wrote.
    pub fn prompt(&self) -> String {
        match self {
            Self::Arithmetic { expression } => format!("Calculate: {expression}"),
            Self::LinearEquation { left, right } => format!("Solve for x: {left} = {right}"),
        }
    }

    pub fn verify(&self, answer: &str) -> Verification {
        let unknown = |reason, expected| Verification { verdict: Verdict::Unknown, reason, expected, actual: None };
        let expected = match self.solve() {
            Ok(solution) => solution,
            Err(reason) => return unknown(reason, None),
        };
        let Ok(actual) = parse(answer, false).and_then(|answer| answer.evaluate()) else {
            // An answer that cannot be read is no sign that the learner is wrong.
            return unknown("Answer needs review: enter a supported numeric expression.", Some(expected.to_string()));
        };
        let (verdict, reason) = if expected == actual.constant {
            (Verdict::Right, "Answer matches an independently computed exact rational result.")
        } else {
            (Verdict::Wrong, "Answer differs from the independently computed exact rational result.")
        };
        let actual = Some(actual.constant.to_string());
        Verification { verdict, reason, expected: Some(expected.to_string()), actual }
    }

    /// Whether the author's own answer is right. Otherwise the question is not asked.
    pub fn accepts_key(&self, answer: &str) -> bool {
        self.verify(answer).verdict == Verdict::Right
    }

    fn solve(&self) -> Result<Fraction> {
        match self {
            Self::Arithmetic { expression } => Ok(parse(expression, false)?.evaluate()?.constant),
            Self::LinearEquation { left, right } => {
                let (left, right) = (parse(left, true)?.evaluate()?, parse(right, true)?.evaluate()?);
                let factor = left.factor.plus(&right.factor.negated())?;
                let constant = right.constant.plus(&left.constant.negated())?;
                match (factor.is_zero(), constant.is_zero()) {
                    (true, true) => {
                        Err("The equation has infinitely many solutions; a single numeric answer cannot verify it.")
                    }
                    (true, false) => Err("The equation has no solution; a single numeric answer cannot verify it."),
                    _ => constant.divided_by(&factor),
                }
            }
        }
    }
}

type Result<T> = std::result::Result<T, &'static str>;

const MAX_LENGTH: usize = 512;
const MAX_TOKENS: usize = 256;
const MAX_DEPTH: usize = 32;
const MAX_DIGITS: usize = 64;
const MAX_BITS: u64 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Fraction {
    above: BigInt,
    below: BigInt,
}

impl Fraction {
    fn new(above: BigInt, below: BigInt) -> Result<Self> {
        if below.sign() == Sign::NoSign {
            return Err("Division by zero is undefined.");
        }
        // The TypeScript counts the digits of the written number, and a minus sign with them.
        let is_long = |number: &BigInt| number.bits() + u64::from(number.sign() == Sign::Minus) > MAX_BITS;
        if is_long(&above) || is_long(&below) {
            return Err("Exact calculation exceeds the size limit.");
        }
        let mut common = above.gcd(&below);
        if below.sign() == Sign::Minus {
            common = -common;
        }
        Ok(Self { above: above / &common, below: below / common })
    }

    fn whole(number: i32) -> Self {
        Self { above: number.into(), below: 1.into() }
    }

    fn read(digits: &str) -> Result<Self> {
        let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
        if whole.len() + fraction.len() > MAX_DIGITS {
            return Err("A numeric literal exceeds 64 digits.");
        }
        let above = format!("0{whole}{fraction}").parse().map_err(|_| "Expected a numeric expression.")?;
        Self::new(above, BigInt::from(10).pow(fraction.len() as u32))
    }

    fn is_zero(&self) -> bool {
        self.above.sign() == Sign::NoSign
    }

    fn plus(&self, other: &Self) -> Result<Self> {
        Self::new(&self.above * &other.below + &other.above * &self.below, &self.below * &other.below)
    }

    fn negated(&self) -> Self {
        Self { above: -&self.above, below: self.below.clone() }
    }

    fn times(&self, other: &Self) -> Result<Self> {
        Self::new(&self.above * &other.above, &self.below * &other.below)
    }

    fn divided_by(&self, other: &Self) -> Result<Self> {
        Self::new(&self.above * &other.below, &self.below * &other.above)
    }
}

impl std::fmt::Display for Fraction {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.above)?;
        if self.below == 1.into() { Ok(()) } else { write!(formatter, "/{}", self.below) }
    }
}

/// `factor * x + constant`.
struct Linear {
    factor: Fraction,
    constant: Fraction,
}

enum Term {
    Number(Fraction),
    Variable,
    Negated(Box<Term>),
    Pair(Box<Term>, char, Box<Term>),
}

impl Term {
    fn evaluate(&self) -> Result<Linear> {
        Ok(match self {
            Self::Number(number) => Linear { factor: Fraction::whole(0), constant: number.clone() },
            Self::Variable => Linear { factor: Fraction::whole(1), constant: Fraction::whole(0) },
            Self::Negated(term) => {
                let term = term.evaluate()?;
                Linear { factor: term.factor.negated(), constant: term.constant.negated() }
            }
            Self::Pair(left, sign, divisor) => {
                let (left, right) = (left.evaluate()?, divisor.evaluate()?);
                match sign {
                    '+' => Linear {
                        factor: left.factor.plus(&right.factor)?,
                        constant: left.constant.plus(&right.constant)?,
                    },
                    '-' => Linear {
                        factor: left.factor.plus(&right.factor.negated())?,
                        constant: left.constant.plus(&right.constant.negated())?,
                    },
                    '*' if !left.factor.is_zero() && !right.factor.is_zero() => {
                        return Err("Nonlinear expressions require another verifier.");
                    }
                    '*' => Linear {
                        factor: left.factor.times(&right.constant)?.plus(&left.constant.times(&right.factor)?)?,
                        constant: left.constant.times(&right.constant)?,
                    },
                    // Also `x - x + 1`: to cancel it would hide where the original has no value.
                    _ if divisor.has_variable() => {
                        return Err("Variable denominators require domain-aware verification.");
                    }
                    _ => Linear {
                        factor: left.factor.divided_by(&right.constant)?,
                        constant: left.constant.divided_by(&right.constant)?,
                    },
                }
            }
        })
    }

    fn has_variable(&self) -> bool {
        match self {
            Self::Number(_) => false,
            Self::Variable => true,
            Self::Negated(term) => term.has_variable(),
            Self::Pair(left, _, right) => left.has_variable() || right.has_variable(),
        }
    }
}

struct Parser<'a> {
    tokens: Vec<&'a str>,
    at: usize,
    has_variable: bool,
}

fn parse(source: &str, has_variable: bool) -> Result<Term> {
    if source.is_empty() || text::length(source) > MAX_LENGTH {
        return Err("An expression must contain 1 to 512 characters.");
    }
    let mut tokens = Vec::new();
    let mut rest = source.trim_start_matches(text::is_space);
    while let Some(first) = rest.chars().next() {
        let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
        let length = match (digits(rest), first) {
            (0, '.') => Some(digits(&rest[1..])).filter(|count| *count > 0).map(|count| count + 1),
            (0, 'x' | '(' | ')' | '+' | '*' | '/' | '-') => Some(1),
            (0, _) => None,
            (whole, _) if rest[whole..].starts_with('.') => Some(whole + 1 + digits(&rest[whole + 1..])),
            (whole, _) => Some(whole),
        };
        let length = length.ok_or("Only decimal numbers, x, parentheses, and + - * / are supported.")?;
        tokens.push(&rest[..length]);
        if tokens.len() > MAX_TOKENS {
            return Err("An expression exceeds 256 tokens.");
        }
        rest = rest[length..].trim_start_matches(text::is_space);
    }
    let mut parser = Parser { tokens, at: 0, has_variable };
    let term = parser.sum(0)?;
    if parser.at < parser.tokens.len() {
        return Err("Unexpected trailing input; multiplication must use *.");
    }
    Ok(term)
}

impl<'a> Parser<'a> {
    fn next(&mut self) -> &'a str {
        let token = self.tokens.get(self.at).copied().unwrap_or_default();
        self.at += 1;
        token
    }

    /// One of these two signs, if it comes next.
    fn sign(&mut self, signs: [&str; 2]) -> Option<char> {
        let token = self.tokens.get(self.at).filter(|token| signs.contains(token))?;
        self.at += 1;
        token.chars().next()
    }

    fn sum(&mut self, depth: usize) -> Result<Term> {
        let mut sum = self.product(depth)?;
        while let Some(sign) = self.sign(["+", "-"]) {
            sum = Term::Pair(sum.into(), sign, self.product(depth)?.into());
        }
        Ok(sum)
    }

    fn product(&mut self, depth: usize) -> Result<Term> {
        let mut product = self.value(depth)?;
        while let Some(sign) = self.sign(["*", "/"]) {
            product = Term::Pair(product.into(), sign, self.value(depth)?.into());
        }
        Ok(product)
    }

    fn value(&mut self, depth: usize) -> Result<Term> {
        if depth > MAX_DEPTH {
            return Err("An expression exceeds the nesting limit.");
        }
        match self.next() {
            "+" => self.value(depth + 1),
            "-" => Ok(Term::Negated(self.value(depth + 1)?.into())),
            "(" => {
                let term = self.sum(depth + 1)?;
                if self.next() == ")" { Ok(term) } else { Err("Unmatched parentheses.") }
            }
            "x" if self.has_variable => Ok(Term::Variable),
            token if token.starts_with(|first: char| first == '.' || first.is_ascii_digit()) => {
                Fraction::read(token).map(Term::Number)
            }
            _ => Err("Expected a numeric expression."),
        }
    }
}
