//! A simulation while a learner changes it. The Rust version of the parts for
//! simulations in `web/src/keating/openui/shared-actions.ts` and of
//! `web/src/components/simulation/sampling.ts`.

use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::action::{Deed, SharedParameter, SharedReadout, SimulationShare};
use crate::{
    document::{
        Simulation,
        citation::encoded,
        simulation::{Parameter, Readout},
    },
    json, number,
    scale::Scale,
};

/// Under which name the settings are kept.
pub fn key(document_id: &str, node_id: &str) -> String {
    format!("keating:openui-simulation:v1:{}:{}", encoded(document_id), encoded(node_id))
}

#[derive(Debug, Clone, PartialEq)]
pub struct SimulationRun {
    simulation: Arc<Simulation>,
    values: Vec<f64>,
    /// The parameter along the graph, and the readout up it.
    parameter: usize,
    readout: usize,
}

impl SimulationRun {
    /// As the author made it. The graph shows the readout to watch, over the
    /// first parameter that it depends on: authors list the one to vary first.
    pub fn new(simulation: Arc<Simulation>) -> Self {
        let readout = simulation.readouts.iter().position(|readout| readout.emphasis).unwrap_or(0);
        let shown = simulation.readouts.get(readout);
        let depends = |parameter: &usize| shown.is_some_and(|readout| readout.expression.uses(*parameter));
        Self {
            values: simulation.parameters.iter().map(|parameter| parameter.value).collect(),
            parameter: (0..simulation.parameters.len()).find(depends).unwrap_or(0),
            readout,
            simulation,
        }
    }

    pub fn simulation(&self) -> &Arc<Simulation> {
        &self.simulation
    }

    /// Goes on where the learner left it. What cannot be read, or belongs to another model, stays as the author made it.
    pub fn resume(simulation: Arc<Simulation>, saved: &str) -> Self {
        let mut run = Self::new(simulation.clone());
        let Ok(saved) = json::parse(saved) else { return run };
        if saved["version"] != 1 || saved["signature"] != simulation.signature.as_str() {
            return run;
        }
        for (value, parameter) in run.values.iter_mut().zip(&simulation.parameters) {
            let kept = saved["values"][&parameter.id].as_f64();
            *value = kept.filter(|kept| (parameter.min..=parameter.max).contains(kept)).unwrap_or(*value);
        }
        let parameters = simulation.parameters.iter().map(|parameter| parameter.id.as_str());
        let readouts = simulation.readouts.iter().map(|readout| readout.id.as_str());
        run.parameter = saved["parameterId"]
            .as_str()
            .and_then(|id| { parameters }.position(|known| known == id))
            .unwrap_or(run.parameter);
        run.readout = saved["readoutId"]
            .as_str()
            .and_then(|id| { readouts }.position(|known| known == id))
            .unwrap_or(run.readout);
        run
    }

    /// The settings as they are kept.
    pub fn json(&self) -> Value {
        let values = self.simulation.parameters.iter().zip(&self.values);
        let values: Map<_, _> = values.map(|(parameter, value)| (parameter.id.clone(), json::number(*value))).collect();
        json!({
            "version": 1,
            "signature": self.simulation.signature,
            "values": values,
            "parameterId": self.parameter().id,
            "readoutId": self.readout().id,
        })
    }

    /// The parameter along the graph.
    pub fn parameter(&self) -> &Parameter {
        &self.simulation.parameters[self.parameter]
    }

    /// The readout that the graph shows.
    pub fn readout(&self) -> &Readout {
        &self.simulation.readouts[self.readout]
    }

    /// The places of both in their lists.
    pub fn shown(&self) -> (usize, usize) {
        (self.parameter, self.readout)
    }

    pub fn show(&mut self, parameter: usize, readout: usize) {
        self.parameter = parameter.min(self.simulation.parameters.len() - 1);
        self.readout = readout.min(self.simulation.readouts.len() - 1);
    }

    /// One value for each parameter.
    pub fn values(&self) -> &[f64] {
        &self.values
    }

    pub fn set(&mut self, parameter: usize, value: f64) {
        if let Some(Parameter { min, max, value: usual, .. }) = self.simulation.parameters.get(parameter) {
            self.values[parameter] = if value.is_finite() { value.clamp(*min, *max) } else { *usual };
        }
    }

    /// Whether anything differs from what the author set up.
    pub fn is_changed(&self) -> bool {
        *self != Self::new(self.simulation.clone())
    }

    /// The number of a readout at these settings, or nothing where it has none.
    pub fn value(&self, readout: usize) -> Option<f64> {
        self.simulation.readouts.get(readout)?.expression.value(&self.values)
    }

    /// The points of the graph: settings of the parameter, and what the readout shows there.
    pub fn curve(&self) -> Vec<(f64, Option<f64>)> {
        const MOST: f64 = 80.0;
        let Parameter { min, max, step, .. } = *self.parameter();
        let steps = step.map(|step| ((max - min) / step + 1e-9).floor());
        let count = steps.unwrap_or(MOST).min(MOST);
        let at = |place: usize| {
            let part = if count == 0.0 { 0.0 } else { place as f64 / count };
            let value = match step.zip(steps) {
                Some((step, steps)) if steps.is_finite() => min + number::round(steps * part) * step,
                _ => min * (1.0 - part) + max * part,
            };
            value.clamp(min, max)
        };
        let current = self.values[self.parameter];
        // The learner's own setting stands exactly where it is, and not once more beside it.
        let is_same =
            |value: &f64| (value - current).abs() <= f64::EPSILON * value.abs().max(current.abs()).max(1.0) * 8.0;
        let mut settings: Vec<_> =
            (0..=count as usize).map(at).filter(|value| value.is_finite() && !is_same(value)).collect();
        settings.push(current);
        settings.sort_by(f64::total_cmp);
        settings.dedup();
        let mut values = self.values.clone();
        let expression = &self.readout().expression;
        let point = |setting| {
            values[self.parameter] = setting;
            (setting, expression.value(&values))
        };
        settings.into_iter().map(point).collect()
    }

    /// The deed that shows these settings to the tutor.
    pub fn share(&self) -> SimulationShare {
        let Simulation { parameters, readouts, .. } = &*self.simulation;
        let changed = parameters.iter().zip(&self.values).filter(|(parameter, value)| parameter.value != **value);
        SimulationShare {
            parameters: parameters
                .iter()
                .zip(&self.values)
                .map(|(parameter, value)| SharedParameter { parameter_id: parameter.id.clone(), value: *value })
                .collect(),
            readouts: readouts
                .iter()
                .map(|readout| SharedReadout {
                    readout_id: readout.id.clone(),
                    value: readout.expression.value(&self.values),
                })
                .collect(),
            changed_parameter_ids: changed.map(|(parameter, _)| parameter.id.clone()).collect(),
            selected_parameter_id: Some(self.parameter().id.clone()),
            selected_readout_id: Some(self.readout().id.clone()),
        }
    }

    /// Whether the tutor already has exactly these settings.
    pub fn is_shared(&self, deed: &Deed) -> bool {
        matches!(deed, Deed::ShareSimulation(share) if share.parameters == self.share().parameters)
    }

    /// The deed in a sentence.
    pub fn sentence(&self) -> String {
        let changed =
            self.simulation.parameters.iter().zip(&self.values).filter(|(parameter, value)| parameter.value != **value);
        let labels = changed.map(|(parameter, _)| parameter.label.as_str()).collect::<Vec<_>>().join(", ");
        let title = &self.simulation.title;
        if labels.is_empty() {
            format!("Shared {title} at its starting settings.")
        } else {
            format!("Shared {title} after changing {labels}.")
        }
    }
}

impl Parameter {
    /// How many digits behind the point its settings need.
    pub fn digits(&self) -> usize {
        self.step.map_or(2, |step| number::decimals(step).min(6))
    }

    pub fn scale(&self) -> Scale {
        Scale { min: self.min, max: self.max, step: self.step }
    }
}

/// Whether a number is written as `1.25e+9`, because it is too large or too small to read otherwise.
fn is_far(value: f64, digits: usize) -> bool {
    value.abs() >= 1e9 || (value != 0.0 && value.abs() < 1.0 / 10_f64.powi(digits.max(4) as i32))
}

/// A readout with all its digits: `1,234.50`.
pub fn exact(value: Option<f64>, digits: Option<u64>) -> String {
    let digits = digits.unwrap_or(2) as usize;
    match value {
        None => "—".to_owned(),
        Some(value) if is_far(value, digits) => number::exponential(value, 2),
        Some(value) => number::shown(value, digits),
    }
}

/// A number for a graph or a slider: three digits that count, and no more behind the point than the author wants.
pub fn compact(value: Option<f64>, digits: usize, unit: Option<&str>) -> String {
    let Some(value) = value else { return "—".to_owned() };
    let written = if is_far(value, digits) {
        number::exponential(value, 2)
    } else {
        let size = value.abs();
        let whole = if size == 0.0 { 0 } else { size.log10().floor() as i32 + 1 };
        // As many digits as stand before the point, and at least three in all.
        let behind = usize::try_from(3 - whole).unwrap_or(0);
        let rounded: f64 = number::fixed(value, behind).parse().unwrap_or(value);
        let written = number::shown(rounded, digits);
        if written.contains('.') { written.trim_end_matches('0').trim_end_matches('.').to_owned() } else { written }
    };
    match unit {
        Some("%") => format!("{written}%"),
        Some(unit) if !unit.is_empty() => format!("{written} {unit}"),
        _ => written,
    }
}
