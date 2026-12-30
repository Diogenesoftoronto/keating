//! An equation or an expression that a learner changes move by move. Each legal
//! move keeps it true, and usual mistakes can be tried and are explained. The
//! Rust version of `web/src/components/interactive-replies/equation`.

mod exact;
mod expression;
mod moves;
mod report;
mod route;
mod run;

use std::{collections::HashMap, sync::Mutex};

use serde::Deserialize;
use serde_json::{Map, Value};

pub use expression::{Form, Id, Line, Node, Side, Term};
pub use moves::{Crossing, Factor, Move, MoveKind, Slip, Spot};
pub use run::{Choice, EquationRun, Finding, Step};

use crate::{
    fields::{Fields, any_text, one_of, within},
    text,
};
use route::Route;

/// What the learner reads while they hold something and no place for it is near.
pub const NOWHERE: &str = "Bring it near a spot: across the =, along its side, or onto a matching term.";

/// A workbench as the tutor set it up.
#[derive(Debug)]
pub struct Workbench {
    pub title: String,
    pub goal: Goal,
    /// The first line.
    pub line: Line,
    /// The letter to get alone.
    letter: char,
    /// After how many moves across the equals sign the learner has to say the new sign.
    fade_after: Option<u64>,
    /// What the learner thinks that the expression is the same as.
    guess: Option<Node>,
    solution: Option<f64>,
    /// The shortest ways that were already looked for, by the line where they begin.
    routes: Mutex<HashMap<String, Option<Route>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Goal {
    /// To get a letter alone.
    Isolate,
    /// To make both sides read the same.
    Equivalent,
    Simplify,
    Expand,
    /// To take out the largest common factor.
    Factor,
}

impl Workbench {
    /// Reads the settings of an activity.
    pub fn read(config: &Map<String, Value>) -> Option<Self> {
        Fields::of(config).closed(|fields| {
            let goal = fields.get("goal", one_of)?;
            let line = fields.get("expression", |source| Line::parse(source.as_str()?))?;
            let letter = fields.maybe("variable", letter)?.unwrap_or('x');
            let guess = fields.maybe("compareWith", |source| Line::parse(source.as_str()?))?;
            let mut solution = None;
            let can_be_done = match (goal, &line.right) {
                (Goal::Isolate, Some(_)) => {
                    solution = exact::solution(&line, letter).filter(|_| line.letters() == [letter].into());
                    solution.is_some()
                }
                (Goal::Equivalent, Some(right)) => exact::are_same(&line.left, right)?,
                (Goal::Simplify | Goal::Expand, _) | (Goal::Factor, None) => true,
                _ => false,
            };
            let can_be_compared = guess.as_ref().is_none_or(|guess| {
                matches!(goal, Goal::Simplify | Goal::Expand)
                    && (&guess.right, &line.right) == (&None, &None)
                    && exact::are_same(&line.left, &guess.left).is_some()
            });
            if !can_be_done || !can_be_compared || goal.is_reached(&line, letter) {
                return None;
            }
            let title = fields.maybe("title", any_text(60))?.unwrap_or_default();
            Some(Self {
                title: if text::is_blank(&title) { goal.title(&line) } else { text::trim(&title).to_owned() },
                fade_after: fields.maybe("fadeAfter", within(0, 9))?,
                goal,
                line,
                letter,
                guess: guess.map(|guess| guess.left),
                solution,
                routes: Mutex::default(),
            })
        })
    }

    /// What the learner is to do, under the title.
    pub fn task(&self) -> String {
        match self.goal {
            Goal::Isolate => format!("Get {} alone. Every move keeps both sides equal.", self.letter),
            Goal::Equivalent => "Rewrite either side until the two sides read the same.".into(),
            Goal::Simplify => "Combine until no like terms are left.".into(),
            Goal::Expand => "Multiply out until no brackets are left.".into(),
            Goal::Factor => "Pull the largest common factor out in front.".into(),
        }
    }

    /// How to begin, until the first move.
    pub fn guide(&self) -> &'static str {
        match self.goal {
            Goal::Isolate => {
                "Every term can be picked up. Drag one across the = · onto a like term · or a number across and under the other side"
            }
            Goal::Equivalent => {
                "Every term can be picked up. Drop a number on a bracket to multiply it out · a term on a like term to combine"
            }
            Goal::Simplify => "Drop a term on a like term to combine · a number on a bracket to multiply out",
            Goal::Expand => {
                "Every symbol can be picked up. Drag the power down under its bracket · then a bracket onto a bracket"
            }
            Goal::Factor => "Drag a number out past the left edge, then choose what to take out",
        }
    }
}

impl Goal {
    /// Its name in the settings.
    fn name(self) -> &'static str {
        match self {
            Self::Isolate => "isolate",
            Self::Equivalent => "equivalent",
            Self::Simplify => "simplify",
            Self::Expand => "expand",
            Self::Factor => "factor",
        }
    }

    fn title(self, line: &Line) -> String {
        let verb = match self {
            Self::Isolate => "Solve",
            Self::Equivalent => return "Show both sides are the same".into(),
            Self::Simplify => "Simplify",
            Self::Expand => "Expand",
            Self::Factor => "Factor",
        };
        format!("{verb} {}", line.text())
    }
}

fn letter(value: &Value) -> Option<char> {
    let mut letters = value.as_str()?.chars();
    letters.next().filter(|letter| letter.is_ascii_alphabetic() && letters.next().is_none())
}
