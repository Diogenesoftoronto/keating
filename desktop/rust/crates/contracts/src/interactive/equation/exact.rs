//! Compares expressions and solves equations exactly, without trying numbers.
//! Each side becomes a quotient of polynomials with rational coefficients.

use std::collections::BTreeMap;

use num_bigint::BigInt;
use num_integer::Integer;

use super::expression::{Form, Line, Node};

/// Larger expressions are not compared.
const MOST_TERMS: usize = 400;
const HIGHEST_POWER: f64 = 12.0;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Ratio {
    above: BigInt,
    below: BigInt,
}

/// The powers of the letters: `a²b`.
type Letters = BTreeMap<char, u32>;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct Polynomial(BTreeMap<Letters, Ratio>);

struct Quotient {
    top: Polynomial,
    bottom: Polynomial,
}

impl Ratio {
    fn new(above: BigInt, below: BigInt) -> Self {
        let common = above.gcd(&below);
        let common = if below < BigInt::ZERO { -common } else { common };
        Self { above: above / &common, below: below / common }
    }

    fn whole(number: impl Into<BigInt>) -> Self {
        Self { above: number.into(), below: 1.into() }
    }

    fn plus(&self, other: &Self) -> Self {
        Self::new(&self.above * &other.below + &other.above * &self.below, &self.below * &other.below)
    }

    fn times(&self, other: &Self) -> Self {
        Self::new(&self.above * &other.above, &self.below * &other.below)
    }

    fn is_zero(&self) -> bool {
        self.above == BigInt::ZERO
    }

    fn rounded(&self) -> f64 {
        let rounded = |number: &BigInt| number.to_string().parse().unwrap_or(f64::NAN);
        rounded(&self.above) / rounded(&self.below)
    }
}

impl Polynomial {
    fn constant(number: Ratio) -> Self {
        let mut polynomial = Self::default();
        polynomial.add(Letters::new(), number);
        polynomial
    }

    fn add(&mut self, letters: Letters, number: Ratio) {
        let sum = self.0.get(&letters).map_or_else(|| number.clone(), |old| old.plus(&number));
        if sum.is_zero() {
            self.0.remove(&letters);
        } else {
            self.0.insert(letters, sum);
        }
    }

    fn plus(mut self, other: &Self, sign: i32) -> Option<Self> {
        for (letters, number) in &other.0 {
            self.add(letters.clone(), number.times(&Ratio::whole(sign)));
        }
        (self.0.len() <= MOST_TERMS).then_some(self)
    }

    fn times(&self, other: &Self) -> Option<Self> {
        let mut product = Self::default();
        for (left, number) in &self.0 {
            for (right, factor) in &other.0 {
                let mut letters = left.clone();
                for (letter, power) in right {
                    *letters.entry(*letter).or_default() += power;
                }
                product.add(letters, number.times(factor));
                if product.0.len() > MOST_TERMS {
                    return None;
                }
            }
        }
        Some(product)
    }

    fn is_constant(&self) -> bool {
        self.0.keys().all(Letters::is_empty)
    }

    fn value(&self, value: impl Fn(char) -> Ratio) -> Ratio {
        self.0.iter().fold(Ratio::whole(0), |sum, (letters, number)| {
            let factors = letters.iter().flat_map(|(letter, power)| (0..*power).map(|_| value(*letter)));
            sum.plus(&factors.fold(number.clone(), |product, factor| product.times(&factor)))
        })
    }
}

impl Quotient {
    fn of(node: &Node) -> Option<Self> {
        let one = || Polynomial::constant(Ratio::whole(1));
        let whole = |top| Self { top, bottom: one() };
        Some(match &node.form {
            // All numbers on the workbench are whole.
            Form::Number(value) => {
                whole(Polynomial::constant(Ratio::whole(format!("{value:.0}").parse::<BigInt>().ok()?)))
            }
            Form::Letter(letter) => whole(Polynomial([(Letters::from([(*letter, 1)]), Ratio::whole(1))].into())),
            Form::Sum(terms) => terms.iter().try_fold(whole(Polynomial::default()), |sum, term| {
                let next = Self::of(&term.node)?;
                let sign = if term.is_negative { -1 } else { 1 };
                Some(Self {
                    top: sum.top.times(&next.bottom)?.plus(&next.top.times(&sum.bottom)?, sign)?,
                    bottom: sum.bottom.times(&next.bottom)?,
                })
            })?,
            Form::Product(factors) => {
                factors.iter().try_fold(whole(one()), |product, factor| product.times(&Self::of(factor)?))?
            }
            Form::Fraction { top, bottom } => {
                let bottom = Self::of(bottom).filter(|bottom| !bottom.top.0.is_empty())?;
                Self::of(top)?.times(&Self { top: bottom.bottom, bottom: bottom.top })?
            }
            Form::Power { base, exponent } => {
                let Form::Number(power) = exponent.form else { return None };
                let base = Self::of(base)?;
                let power = (power <= HIGHEST_POWER).then_some(power as usize)?;
                (0..power).try_fold(whole(one()), |product, _| product.times(&base))?
            }
        })
    }

    fn times(&self, other: &Self) -> Option<Self> {
        Some(Self { top: self.top.times(&other.top)?, bottom: self.bottom.times(&other.bottom)? })
    }

    /// The same as a polynomial, unless a letter stands in a denominator.
    fn polynomial(&self) -> Option<Polynomial> {
        let bottom = self.bottom.0.get(&Letters::new()).filter(|_| self.bottom.is_constant())?;
        self.top.times(&Polynomial::constant(Ratio::new(bottom.below.clone(), bottom.above.clone())))
    }
}

/// What is left when one polynomial is taken from another. Two expressions are
/// not compared when a letter stands in a denominator.
fn difference(left: &Node, right: &Node) -> Option<Polynomial> {
    Quotient::of(left)?.polynomial()?.plus(&Quotient::of(right)?.polynomial()?, -1)
}

pub(super) fn are_same(left: &Node, right: &Node) -> Option<bool> {
    difference(left, right).map(|difference| difference.0.is_empty())
}

/// Small whole numbers for the letters with which the two expressions differ.
pub(super) fn where_different(left: &Node, right: &Node) -> Option<Vec<(char, f64)>> {
    const TRIES: [[u32; 3]; 10] = [
        [2, 3, 5],
        [3, 2, 7],
        [1, 4, 2],
        [5, 7, 3],
        [4, 1, 6],
        [6, 5, 1],
        [7, 6, 4],
        [1, 1, 1],
        [8, 9, 11],
        [10, 3, 13],
    ];
    let difference = difference(left, right)?;
    let letters = &left.letters() | &right.letters();
    let named = |number: &dyn Fn(u32) -> u32| letters.iter().copied().zip((0..).map(number)).collect::<Vec<_>>();
    let tries = TRIES.iter().map(|tried| named(&|place| tried[place as usize % 3] + place / 3));
    let more = (1..40).map(|first| named(&|place| first + place * 13));
    let is_different = |numbers: &Vec<(char, u32)>| {
        let number = |letter| numbers.iter().find(|(name, _)| *name == letter).map_or(0, |(_, number)| *number);
        !difference.value(|letter| Ratio::whole(number(letter))).is_zero()
    };
    let numbers = tries.chain(more).find(is_different)?;
    Some(numbers.into_iter().map(|(letter, number)| (letter, f64::from(number))).collect())
}

/// The one solution of an equation that is linear in a letter and has no other letter.
pub(super) fn solution(line: &Line, letter: char) -> Option<f64> {
    let [left, right] = [Quotient::of(&line.left)?, Quotient::of(line.right.as_ref()?)?];
    let top = left.top.times(&right.bottom)?.plus(&right.top.times(&left.bottom)?, -1)?;
    let bottom = left.bottom.times(&right.bottom)?;
    let is_linear = |letters: &Letters| letters.iter().all(|(name, power)| *name == letter && *power == 1);
    let slope = top.0.get(&Letters::from([(letter, 1)])).filter(|_| top.0.keys().all(is_linear))?;
    let rest = top.0.get(&Letters::new()).cloned().unwrap_or_else(|| Ratio::whole(0));
    let root = Ratio::new(-rest.above * &slope.below, rest.below * &slope.above);
    // There it would divide by zero.
    (!bottom.value(|_| root.clone()).is_zero()).then(|| root.rounded())
}
