//! The arithmetic in a simulation: numbers, the simulation's own parameters,
//! `+ - * / % ^` and parentheses. The Rust version of
//! `packages/learner-contracts/src/simulation-expression.ts`.

const MAX_LENGTH: usize = 512;
const MAX_DEPTH: usize = 24;
/// A larger power is a cheap way to keep the computer busy.
const MAX_EXPONENT: f64 = 1024.0;

#[derive(Debug, Clone, PartialEq)]
pub struct Expression(Term);

#[derive(Debug, Clone, PartialEq)]
enum Term {
    Number(f64),
    /// The place of a parameter in its simulation.
    Parameter(usize),
    Negated(Box<Term>),
    Pair(Box<Term>, char, Box<Term>),
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Token {
    Number(f64),
    Parameter(usize),
    Sign(char),
}

impl Expression {
    /// Nothing when the text is no such arithmetic, or uses a name that the simulation does not have.
    pub fn parse(source: &str, parameters: &[&str]) -> Option<Self> {
        if crate::text::length(source) > MAX_LENGTH {
            return None;
        }
        let mut parser = Parser { tokens: tokens(source, parameters)?, at: 0 };
        let term = parser.sum(0)?;
        (parser.at == parser.tokens.len()).then_some(Self(term))
    }

    /// What it comes to with these values, one for each parameter. Nothing where it has no finite value.
    pub fn value(&self, values: &[f64]) -> Option<f64> {
        self.0.value(values).filter(|value| value.is_finite())
    }

    pub fn uses(&self, parameter: usize) -> bool {
        self.0.uses(parameter)
    }
}

impl Term {
    fn value(&self, values: &[f64]) -> Option<f64> {
        Some(match self {
            Self::Number(number) => *number,
            Self::Parameter(place) => values.get(*place).copied().filter(|value| value.is_finite())?,
            Self::Negated(term) => -term.value(values)?,
            Self::Pair(left, sign, right) => {
                let (left, right) = (left.value(values)?, right.value(values)?);
                match sign {
                    '+' => left + right,
                    '-' => left - right,
                    '*' => left * right,
                    '/' | '%' if right == 0.0 => return None,
                    '/' => left / right,
                    '%' => left % right,
                    _ if left < 0.0 && right.fract() != 0.0 || right.abs() > MAX_EXPONENT => return None,
                    _ => Some(left.powf(right)).filter(|power| power.is_finite())?,
                }
            }
        })
    }

    fn uses(&self, parameter: usize) -> bool {
        match self {
            Self::Number(_) => false,
            Self::Parameter(place) => *place == parameter,
            Self::Negated(term) => term.uses(parameter),
            Self::Pair(left, _, right) => left.uses(parameter) || right.uses(parameter),
        }
    }
}

fn tokens(source: &str, parameters: &[&str]) -> Option<Vec<Token>> {
    let mut tokens = Vec::new();
    let mut rest = source;
    while let Some(first) = rest.chars().next() {
        let run = |fits: fn(char) -> bool| rest.find(|letter| !fits(letter)).unwrap_or(rest.len());
        let length = match first {
            ' ' | '\t' | '\n' | '\r' => 1,
            '(' | ')' | '+' | '-' | '*' | '/' | '%' | '^' => {
                tokens.push(Token::Sign(first));
                1
            }
            '0'..='9' => {
                let whole = run(|letter| letter.is_ascii_digit());
                let fraction = rest[whole..]
                    .strip_prefix('.')
                    .map(|rest| 1 + rest.find(|letter: char| !letter.is_ascii_digit()).unwrap_or(rest.len()));
                let length = whole + fraction.unwrap_or(0);
                tokens.push(Token::Number(rest[..length].parse().ok().filter(|number: &f64| number.is_finite())?));
                length
            }
            'a'..='z' | 'A'..='Z' | '_' => {
                let length = run(|letter| letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-'));
                tokens.push(Token::Parameter(parameters.iter().position(|name| *name == &rest[..length])?));
                length
            }
            _ => return None,
        };
        rest = &rest[length..];
    }
    Some(tokens)
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
}

/// Every step into the grammar counts as one level, as in the TypeScript.
impl Parser {
    fn sign(&mut self, signs: &[char]) -> Option<char> {
        let Some(Token::Sign(sign)) = self.tokens.get(self.at).copied() else { return None };
        signs.contains(&sign).then(|| {
            self.at += 1;
            sign
        })
    }

    fn sum(&mut self, depth: usize) -> Option<Term> {
        let mut sum = self.product(within(depth)?)?;
        while let Some(sign) = self.sign(&['+', '-']) {
            sum = Term::Pair(sum.into(), sign, self.product(depth + 1)?.into());
        }
        Some(sum)
    }

    fn product(&mut self, depth: usize) -> Option<Term> {
        let mut product = self.power(within(depth)?)?;
        while let Some(sign) = self.sign(&['*', '/', '%']) {
            product = Term::Pair(product.into(), sign, self.power(depth + 1)?.into());
        }
        Some(product)
    }

    /// `2^3^2` is `2^(3^2)`.
    fn power(&mut self, depth: usize) -> Option<Term> {
        let base = self.signed(within(depth)?)?;
        match self.sign(&['^']) {
            Some(sign) => Some(Term::Pair(base.into(), sign, self.power(depth + 1)?.into())),
            None => Some(base),
        }
    }

    fn signed(&mut self, depth: usize) -> Option<Term> {
        let next = within(depth)?;
        match self.sign(&['-', '+']) {
            Some('-') => Some(Term::Negated(self.signed(next)?.into())),
            Some(_) => self.signed(next),
            None => self.value(next),
        }
    }

    fn value(&mut self, depth: usize) -> Option<Term> {
        let next = within(depth)?;
        let token = *self.tokens.get(self.at)?;
        self.at += 1;
        match token {
            Token::Number(number) => Some(Term::Number(number)),
            Token::Parameter(place) => Some(Term::Parameter(place)),
            Token::Sign('(') => {
                let sum = self.sum(next)?;
                self.sign(&[')']).map(|_| sum)
            }
            Token::Sign(_) => None,
        }
    }
}

/// The next level, when this one is allowed.
fn within(depth: usize) -> Option<usize> {
    (depth <= MAX_DEPTH).then_some(depth + 1)
}
