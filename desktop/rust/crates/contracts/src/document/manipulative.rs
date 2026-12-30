//! Things to count with: number lines, ten frames, blocks, fraction bars, rows
//! of objects and clocks. With a prompt the learner works with the model and
//! sends what they made; without one it is a picture. The Rust version of
//! `packages/learner-contracts/src/manipulatives.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    fields::{Fields, any_text, are_distinct, id, list, number, one_of, record, some, text, whole, within},
    json,
    number::{self, round},
};

const MAX_TICKS: u64 = 40;
const MAX_MARKS: usize = 12;
const MAX_LABEL: usize = 64;
pub const MAX_BARS: usize = 4;
pub const MAX_BAR_PARTS: u64 = 12;
pub const MAX_ROWS: u64 = 10;
pub const MAX_COLUMNS: u64 = 12;
pub const MAX_PLACE_VALUE: u64 = 999;
/// A learner may go past ten in a column before they regroup.
pub const MAX_IN_COLUMN: u64 = 19;

#[derive(Debug, Clone, PartialEq)]
pub struct Manipulative {
    pub id: String,
    pub title: String,
    pub brief: Option<String>,
    /// What the learner should do. Without it the model is a picture to talk about.
    pub prompt: Option<String>,
    pub model: Model,
    /// The model as it was written. Saved work belongs to exactly this model.
    pub(crate) signature: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Model {
    NumberLine(NumberLine),
    TenFrame { frames: u64, filled: u64 },
    PlaceValue { value: u64 },
    FractionBars { bars: Vec<Bar> },
    Array { rows: u64, columns: u64, symbol: Option<Symbol> },
    Clock { hour: u64, minute: u64 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct NumberLine {
    pub min: f64,
    pub max: f64,
    /// The distance between two ticks. A learner can land on every tick.
    pub step: f64,
    /// Which ticks have a number: every one, every second one, …
    pub label_every: Option<u64>,
    pub marks: Vec<Mark>,
    /// Hops, drawn as arcs.
    pub jumps: Vec<Jump>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mark {
    pub value: f64,
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Jump {
    pub from: f64,
    pub to: f64,
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Bar {
    pub parts: u64,
    pub shaded: u64,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Symbol {
    Dot,
    Square,
    Star,
    Apple,
    Ball,
    Fish,
    Flower,
    Car,
    Heart,
    Bug,
}

/// What the learner made. Places are counted from zero.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum State {
    NumberLine {
        #[serde(serialize_with = "number::write")]
        value: f64,
    },
    TenFrame {
        cells: Vec<u64>,
    },
    PlaceValue {
        hundreds: u64,
        tens: u64,
        ones: u64,
    },
    /// For each bar, the parts that are shaded.
    FractionBars {
        shaded: Vec<Vec<u64>>,
    },
    /// The objects in the order in which they were counted.
    Array {
        marked: Vec<u64>,
    },
    Clock {
        hour: u64,
        minute: u64,
    },
}

impl NumberLine {
    /// How many ticks a line from `min` to `max` has, or nothing when the last tick is not on `max`.
    pub(crate) fn count(min: f64, max: f64, step: f64) -> Option<u64> {
        if step <= 0.0 || max <= min {
            return None;
        }
        let steps = (max - min) / step;
        ((steps - round(steps)).abs() < 1e-6).then_some((round(steps) as u64).saturating_add(1))
    }

    pub fn ticks(&self) -> Vec<f64> {
        let count = Self::count(self.min, self.max, self.step).unwrap_or(0);
        (0..count).map(|place| tidy(self.min + place as f64 * self.step)).collect()
    }

    pub fn has_tick(&self, value: f64) -> bool {
        let steps = (value - self.min) / self.step;
        value.is_finite() && (self.min - 1e-9..=self.max + 1e-9).contains(&value) && (steps - round(steps)).abs() < 1e-6
    }

    /// The tick nearest to a point.
    pub fn nearest(&self, value: f64) -> f64 {
        let value = if value.is_finite() { value.clamp(self.min, self.max) } else { self.min };
        tidy(self.min + round((value - self.min) / self.step) * self.step)
    }

    fn read(fields: &Fields) -> Option<Self> {
        let label = |fields: &Fields| fields.maybe("label", any_text(MAX_LABEL));
        let mark = |value: &Value| {
            record(value, |fields| Some(Mark { value: fields.get("value", number)?, label: label(fields)? }))
        };
        let jump = |value: &Value| {
            record(value, |fields| {
                Some(Jump { from: fields.get("from", number)?, to: fields.get("to", number)?, label: label(fields)? })
            })
        };
        let line = Self {
            min: fields.get("min", number)?,
            max: fields.get("max", number)?,
            step: fields.get("step", number)?,
            label_every: fields.maybe("labelEvery", within(1, MAX_TICKS))?,
            marks: fields.maybe("marks", list(MAX_MARKS, mark))?.unwrap_or_default(),
            jumps: fields.maybe("jumps", list(MAX_MARKS, jump))?.unwrap_or_default(),
        };
        let is_valid = Self::count(line.min, line.max, line.step).is_some_and(|ticks| (2..=MAX_TICKS).contains(&ticks))
            && line.marks.iter().all(|mark| line.has_tick(mark.value))
            && line.jumps.iter().all(|jump| jump.from != jump.to && line.has_tick(jump.from) && line.has_tick(jump.to));
        is_valid.then_some(line)
    }
}

/// Takes away the noise of binary fractions, so that lines in tenths compare exactly.
pub(crate) fn tidy(value: f64) -> f64 {
    round(value * 1e6) / 1e6
}

impl Manipulative {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let model = fields.raw("model")?;
        Some(Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            brief: fields.maybe("brief", any_text(4096))?,
            prompt: fields.maybe("prompt", text(1024))?,
            model: Model::read(model)?,
            signature: json::text(model),
        })
    }

    /// Whether a learner could have made this with this model.
    pub fn accepts(&self, state: &State) -> bool {
        let fits = match (&self.model, state) {
            (Model::NumberLine(line), State::NumberLine { value }) => line.has_tick(*value),
            (Model::TenFrame { frames, .. }, State::TenFrame { cells }) => are_places(cells, frames * 10),
            (Model::PlaceValue { .. }, State::PlaceValue { .. }) | (Model::Clock { .. }, State::Clock { .. }) => true,
            (Model::FractionBars { bars }, State::FractionBars { shaded }) => {
                bars.len() == shaded.len() && bars.iter().zip(shaded).all(|(bar, cells)| are_places(cells, bar.parts))
            }
            (Model::Array { rows, columns, .. }, State::Array { marked }) => are_places(marked, rows * columns),
            _ => false,
        };
        self.prompt.is_some() && state.is_valid() && fits
    }
}

impl Manipulative {
    /// What a learner made, in a sentence.
    pub fn describe(&self, state: &State) -> String {
        let counted = |count: &u64, word: &str| format!("{count} {word}{}", if *count == 1 { "" } else { "s" });
        match (state, &self.model) {
            (State::NumberLine { value }, _) => {
                format!("Put the point at {} on the number line.", number::text(tidy(*value)))
            }
            (State::TenFrame { cells }, model) => {
                let size = if let Model::TenFrame { frames, .. } = model { frames * 10 } else { 10 };
                let frames = if size > 10 { "frames" } else { "frame" };
                format!("Filled {} of {size} spaces in the ten {frames}.", cells.len())
            }
            (State::PlaceValue { hundreds, tens, ones }, _) => format!(
                "Built {}, {} and {}, which makes {}.",
                counted(hundreds, "hundred"),
                counted(tens, "ten"),
                counted(ones, "one"),
                hundreds * 100 + tens * 10 + ones
            ),
            (State::FractionBars { shaded }, model) => {
                let bars = if let Model::FractionBars { bars } = model { &bars[..] } else { &[] };
                let bar = |(place, cells): (usize, &Vec<u64>)| {
                    let label = bars.get(place).and_then(|bar| bar.label.as_ref()).filter(|label| !label.is_empty());
                    let label = label.map(|label| format!("{label}: ")).unwrap_or_default();
                    format!("{label}{}", fraction(cells, bars.get(place)))
                };
                format!("Shaded {}.", shaded.iter().enumerate().map(bar).collect::<Vec<_>>().join(", "))
            }
            (State::Array { marked }, model) => {
                let count = marked.len() as u64;
                let total = if let Model::Array { rows, columns, .. } = model { rows * columns } else { count };
                format!("Counted {count} of the {total} objects.")
            }
            (State::Clock { hour, minute }, _) => format!("Set the clock to {hour}:{minute:02}."),
        }
    }

    /// Only the answer: a number, a fraction for each bar, or a time.
    pub fn in_short(&self, state: &State) -> String {
        match state {
            State::NumberLine { value } => number::text(*value),
            State::TenFrame { cells: places } | State::Array { marked: places } => places.len().to_string(),
            State::PlaceValue { hundreds, tens, ones } => (hundreds * 100 + tens * 10 + ones).to_string(),
            State::FractionBars { shaded } => {
                let bars = if let Model::FractionBars { bars } = &self.model { &bars[..] } else { &[] };
                let bar = |(place, cells): (usize, &Vec<u64>)| fraction(cells, bars.get(place));
                shaded.iter().enumerate().map(bar).collect::<Vec<_>>().join(", ")
            }
            State::Clock { hour, minute } => format!("{hour}:{minute:02}"),
        }
    }
}

fn fraction(shaded: &[u64], bar: Option<&Bar>) -> String {
    format!("{}/{}", shaded.len(), bar.map_or_else(|| "?".to_owned(), |bar| bar.parts.to_string()))
}

/// Whether every place is one of so many, and none is there twice.
fn are_places(places: &[u64], count: u64) -> bool {
    places.iter().all(|place| *place < count) && are_distinct(places)
}

impl State {
    pub fn read(value: &Value) -> Option<Self> {
        let places = |count| list(count, whole);
        let state = record(value, |fields| {
            let count = |name| fields.get(name, whole);
            Some(match fields.raw("kind")?.as_str()? {
                "number-line" => Self::NumberLine { value: fields.get("value", number)? },
                "ten-frame" => Self::TenFrame { cells: fields.get("cells", places(20))? },
                "place-value" => {
                    Self::PlaceValue { hundreds: count("hundreds")?, tens: count("tens")?, ones: count("ones")? }
                }
                "fraction-bars" => Self::FractionBars { shaded: fields.get("shaded", list(MAX_BARS, places(12)))? },
                "array" => Self::Array { marked: fields.get("marked", places(120))? },
                "clock" => Self::Clock { hour: count("hour")?, minute: count("minute")? },
                _ => return None,
            })
        })?;
        state.is_valid().then_some(state)
    }

    fn is_valid(&self) -> bool {
        match self {
            Self::NumberLine { value } => value.is_finite(),
            Self::TenFrame { cells } => are_places(cells, 20),
            Self::PlaceValue { hundreds, tens, ones } => {
                [hundreds, tens, ones].iter().all(|count| **count <= MAX_IN_COLUMN)
            }
            Self::FractionBars { shaded } => {
                shaded.len() <= MAX_BARS && shaded.iter().all(|cells| are_places(cells, MAX_BAR_PARTS))
            }
            Self::Array { marked } => are_places(marked, MAX_ROWS * MAX_COLUMNS),
            Self::Clock { hour, minute } => (1..=12).contains(hour) && *minute < 60,
        }
    }
}

impl Model {
    fn read(value: &Value) -> Option<Self> {
        let bar = |value: &Value| {
            let bar = record(value, |fields| {
                Some(Bar {
                    parts: fields.get("parts", within(1, MAX_BAR_PARTS))?,
                    shaded: fields.get("shaded", within(0, MAX_BAR_PARTS))?,
                    label: fields.maybe("label", any_text(MAX_LABEL))?,
                })
            })?;
            (bar.shaded <= bar.parts).then_some(bar)
        };
        record(value, |fields| {
            Some(match fields.raw("kind")?.as_str()? {
                "number-line" => Self::NumberLine(NumberLine::read(fields)?),
                "ten-frame" => {
                    let frames = fields.get("frames", within(1, 2))?;
                    Self::TenFrame { frames, filled: fields.get("filled", within(0, frames * 10))? }
                }
                "place-value" => Self::PlaceValue { value: fields.get("value", within(0, MAX_PLACE_VALUE))? },
                "fraction-bars" => Self::FractionBars { bars: fields.get("bars", some(MAX_BARS, bar))? },
                "array" => Self::Array {
                    rows: fields.get("rows", within(1, MAX_ROWS))?,
                    columns: fields.get("columns", within(1, MAX_COLUMNS))?,
                    symbol: fields.maybe("symbol", one_of)?,
                },
                "clock" => Self::Clock {
                    hour: fields.get("hour", within(1, 12))?,
                    minute: fields.get("minute", within(0, 59))?,
                },
                _ => return None,
            })
        })
    }

    pub fn title(&self) -> &'static str {
        match self {
            Self::NumberLine(_) => "Number line",
            Self::TenFrame { .. } => "Ten frame",
            Self::PlaceValue { .. } => "Place value",
            Self::FractionBars { .. } => "Fraction bars",
            Self::Array { .. } => "Counting array",
            Self::Clock { .. } => "Clock",
        }
    }

    /// Where the learner begins: at the picture that the tutor drew.
    pub fn start(&self) -> State {
        match self {
            Self::NumberLine(line) => {
                State::NumberLine { value: line.marks.last().map_or(line.min, |mark| mark.value) }
            }
            Self::TenFrame { filled, .. } => State::TenFrame { cells: (0..*filled).collect() },
            Self::PlaceValue { value } => {
                State::PlaceValue { hundreds: value / 100, tens: value / 10 % 10, ones: value % 10 }
            }
            Self::FractionBars { bars } => {
                State::FractionBars { shaded: bars.iter().map(|bar| (0..bar.shaded).collect()).collect() }
            }
            Self::Array { .. } => State::Array { marked: vec![] },
            Self::Clock { hour, minute } => State::Clock { hour: *hour, minute: *minute },
        }
    }
}
