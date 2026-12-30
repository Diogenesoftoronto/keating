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
    scale::Scale,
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

impl Symbol {
    pub fn name(self) -> &'static str {
        match self {
            Self::Dot => "dot",
            Self::Square => "square",
            Self::Star => "star",
            Self::Apple => "apple",
            Self::Ball => "ball",
            Self::Fish => "fish",
            Self::Flower => "flower",
            Self::Car => "car",
            Self::Heart => "heart",
            Self::Bug => "ladybug",
        }
    }

    fn counted(self, count: u64) -> String {
        let end = if count == 1 || self == Self::Fish { "" } else { "s" };
        format!("{count} {}{end}", self.name())
    }
}

/// A column of blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Column {
    Hundreds,
    Tens,
    Ones,
}

impl Column {
    pub const ALL: [Self; 3] = [Self::Hundreds, Self::Tens, Self::Ones];

    pub fn name(self) -> &'static str {
        match self {
            Self::Hundreds => "Hundreds",
            Self::Tens => "Tens",
            Self::Ones => "Ones",
        }
    }

    /// What one of its blocks is called.
    pub fn block(self) -> &'static str {
        match self {
            Self::Hundreds => "hundred",
            Self::Tens => "ten",
            Self::Ones => "one",
        }
    }
}

/// Spaces, parts or objects that belong together, such as the parts of a bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    /// What it is and how much of it is marked, for somebody who cannot see it.
    pub name: String,
    pub cells: Vec<Cell>,
}

/// Something that a learner fills, shades or counts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    pub name: String,
    /// As the how many-th of its group it was marked, from one on.
    pub count: Option<usize>,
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

    /// Its places, for whatever moves along it.
    pub fn scale(&self) -> Scale {
        Scale { min: self.min, max: self.max, step: Some(self.step) }
    }

    /// The tick nearest to a point.
    pub fn nearest(&self, value: f64) -> f64 {
        let value = if value.is_finite() { value.clamp(self.min, self.max) } else { self.min };
        tidy(self.min + round((value - self.min) / self.step) * self.step)
    }

    /// What the tutor drew, for somebody who cannot see it.
    pub fn in_words(&self) -> String {
        let named = |label: &Option<String>| label.clone().filter(|label| !label.is_empty());
        let start =
            format!("Number line from {} to {}, counting by {}.", shown(self.min), shown(self.max), shown(self.step));
        let marks = self.marks.iter().map(|mark| {
            let label = named(&mark.label).map(|label| format!(" ({label})")).unwrap_or_default();
            format!("Marked {}{label}.", shown(mark.value))
        });
        let jumps = self.jumps.iter().map(|jump| {
            let label = named(&jump.label).map(|label| format!(", {label}")).unwrap_or_default();
            format!("A hop from {} to {}{label}.", shown(jump.from), shown(jump.to))
        });
        [start].into_iter().chain(marks).chain(jumps).collect::<Vec<_>>().join(" ")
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

/// A place on a number line, as it stands there.
pub fn shown(value: f64) -> String {
    number::text(tidy(value))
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
                format!("Put the point at {} on the number line.", shown(*value))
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
                state.total()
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
            (State::Clock { .. }, _) => format!("Set the clock to {}.", self.in_short(state)),
        }
    }

    /// Only the answer: a number, a fraction for each bar, or a time.
    pub fn in_short(&self, state: &State) -> String {
        match state {
            State::NumberLine { value } => number::text(*value),
            State::TenFrame { cells: places } | State::Array { marked: places } => places.len().to_string(),
            State::PlaceValue { .. } => state.total().to_string(),
            State::FractionBars { shaded } => {
                let bars = if let Model::FractionBars { bars } = &self.model { &bars[..] } else { &[] };
                let bar = |(place, cells): (usize, &Vec<u64>)| fraction(cells, bars.get(place));
                shaded.iter().enumerate().map(bar).collect::<Vec<_>>().join(", ")
            }
            State::Clock { hour, minute } => format!("{hour}:{minute:02}"),
        }
    }
}

impl Manipulative {
    /// What can be filled, shaded or counted, from the left to the right and row by row.
    pub fn groups(&self, state: &State) -> Vec<Group> {
        let group = |name: String, count: u64, marked: &[u64], cell: &dyn Fn(u64, Option<usize>) -> String| {
            let cells = (0..count).map(|place| {
                let count = marked.iter().position(|other| *other == place).map(|index| index + 1);
                Cell { name: cell(place, count), count }
            });
            Group { name, cells: cells.collect() }
        };
        match (&self.model, state) {
            (Model::TenFrame { frames, .. }, State::TenFrame { cells }) => {
                let title = if *frames == 2 { "Two ten frames" } else { "Ten frame" };
                let name = format!("{title}: {} of {} filled", cells.len(), frames * 10);
                vec![group(name, frames * 10, cells, &|place, count| {
                    format!("Space {}{}", place + 1, if count.is_some() { ", filled" } else { "" })
                })]
            }
            (Model::FractionBars { bars }, State::FractionBars { shaded }) => {
                let bars = bars.iter().zip(shaded).enumerate();
                let bars = bars.map(|(index, (bar, shaded))| {
                    let title = bar.label.clone().unwrap_or_else(|| format!("Bar {}", index + 1));
                    let name = format!("{title}: {} of {} parts shaded", shaded.len(), bar.parts);
                    group(name, bar.parts, shaded, &|part, _| format!("{title}, part {} of {}", part + 1, bar.parts))
                });
                bars.collect()
            }
            (Model::Array { rows, columns, symbol }, State::Array { marked }) => {
                let symbol = symbol.unwrap_or(Symbol::Dot);
                let noun = symbol.name();
                let name =
                    format!("{rows} {} of {}", if *rows == 1 { "row" } else { "rows" }, symbol.counted(*columns));
                vec![group(name, rows * columns, marked, &|place, count| {
                    let counted = count.map(|count| format!(", counted as {count}")).unwrap_or_default();
                    format!("Row {}, {noun} {}{counted}", place / columns + 1, place % columns + 1)
                })]
            }
            _ => vec![],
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

    /// Fills a space, shades a part or counts an object. One that is marked already is taken back, and the others keep
    /// their order.
    pub fn press(&mut self, group: usize, place: u64) {
        let marked = match self {
            Self::TenFrame { cells: places } | Self::Array { marked: places } => places,
            Self::FractionBars { shaded } if group < shaded.len() => &mut shaded[group],
            _ => return,
        };
        match marked.iter().position(|other| *other == place) {
            Some(index) => {
                marked.remove(index);
            }
            None => marked.push(place),
        }
    }

    /// How many blocks stand in each column.
    pub fn blocks(&self) -> [(Column, u64); 3] {
        let counts =
            if let Self::PlaceValue { hundreds, tens, ones } = self { [*hundreds, *tens, *ones] } else { [0; 3] };
        [0, 1, 2].map(|place| (Column::ALL[place], counts[place]))
    }

    /// Puts blocks into a column or takes them away, as far as they fit and are there.
    pub fn build(&mut self, column: Column, blocks: i64) {
        if let Self::PlaceValue { hundreds, tens, ones } = self {
            let count = match column {
                Column::Hundreds => hundreds,
                Column::Tens => tens,
                Column::Ones => ones,
            };
            *count = count.saturating_add_signed(blocks).min(MAX_IN_COLUMN);
        }
    }

    /// The number that the blocks make.
    pub fn total(&self) -> u64 {
        let [(_, hundreds), (_, tens), (_, ones)] = self.blocks();
        hundreds * 100 + tens * 10 + ones
    }

    /// Moves the hands of a clock. They go round and round.
    pub fn turn(&mut self, minutes: i64) {
        if let Self::Clock { hour, minute } = self {
            let time = (*hour * 60 + *minute) as i64 + minutes;
            let time = time.rem_euclid(720) as u64;
            (*hour, *minute) = (if time < 60 { 12 } else { time / 60 }, time % 60);
        }
    }

    /// Whether both look the same. In which order the learner marked something does not show in the end.
    pub fn is_same(&self, other: &Self) -> bool {
        let sorted = |state: &Self| {
            let mut state = state.clone();
            match &mut state {
                Self::TenFrame { cells: places } | Self::Array { marked: places } => places.sort_unstable(),
                Self::FractionBars { shaded } => shaded.iter_mut().for_each(|places| places.sort_unstable()),
                _ => {}
            }
            state
        };
        sorted(self) == sorted(other)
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
