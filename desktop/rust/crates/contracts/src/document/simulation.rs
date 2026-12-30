//! A model that the learner changes and that answers at once.

use serde_json::{Value, json};

use super::{MAX_MARKDOWN, expression::Expression};
use crate::{
    fields::{Fields, any_text, are_distinct, flag, id, number, record, some, text, within},
    json, text,
};

const MAX_PARTS: usize = 8;

#[derive(Debug, Clone, PartialEq)]
pub struct Simulation {
    pub id: String,
    pub title: String,
    /// What to try and what to watch for, as Markdown.
    pub brief: Option<String>,
    pub parameters: Vec<Parameter>,
    pub readouts: Vec<Readout>,
    /// Made from the parameters and the readouts. Saved settings belong to exactly this model.
    pub(crate) signature: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Parameter {
    pub id: String,
    pub label: String,
    pub unit: Option<String>,
    pub min: f64,
    pub max: f64,
    pub step: Option<f64>,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Readout {
    pub id: String,
    pub label: String,
    pub unit: Option<String>,
    /// Arithmetic over the parameters, in their order.
    pub expression: Expression,
    /// Digits behind the point. Two when nothing is said.
    pub precision: Option<u64>,
    /// Marks the number to watch.
    pub emphasis: bool,
}

impl Parameter {
    pub(crate) fn read(value: &Value) -> Option<Self> {
        let parameter = record(value, |fields| {
            Some(Self {
                id: fields.get("id", id)?,
                label: fields.get("label", text(512))?,
                unit: fields.maybe("unit", any_text(64))?,
                min: fields.get("min", number)?,
                max: fields.get("max", number)?,
                step: fields.maybe("step", number)?,
                value: fields.get("value", number)?,
            })
        })?;
        let Self { min, max, step, value, .. } = parameter;
        let is_valid = min < max && step.is_none_or(|step| step > 0.0) && (min..=max).contains(&value);
        is_valid.then_some(parameter)
    }

    pub(crate) fn read_some(value: &Value) -> Option<Vec<Self>> {
        some(MAX_PARTS, Self::read)(value)
            .filter(|parameters| are_distinct(parameters.iter().map(|part| part.id.as_str())))
    }
}

impl Simulation {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let model = json!({"parameters": fields.raw("parameters")?, "readouts": fields.raw("readouts")?});
        let parameters = Parameter::read_some(&model["parameters"])?;
        let names: Vec<_> = parameters.iter().map(|parameter| parameter.id.as_str()).collect();
        let readout = |value: &Value| {
            record(value, |fields| {
                Some(Readout {
                    id: fields.get("id", id)?,
                    label: fields.get("label", text(512))?,
                    unit: fields.maybe("unit", any_text(64))?,
                    expression: fields.get("expr", |source| Expression::parse(source.as_str()?, &names))?,
                    precision: fields.maybe("precision", within(0, 6))?,
                    emphasis: fields.maybe("emphasis", flag)?.unwrap_or(false),
                })
            })
        };
        let readouts = some(MAX_PARTS, readout)(&model["readouts"])?;
        are_distinct(readouts.iter().map(|readout| readout.id.as_str())).then_some(())?;
        Some(Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            brief: fields.maybe("brief", any_text(MAX_MARKDOWN))?,
            signature: text::hash(&json::stable(&model)),
            readouts,
            parameters,
        })
    }
}
