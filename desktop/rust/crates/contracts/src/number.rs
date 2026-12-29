//! Numbers as JavaScript rounds and writes them.

use serde::Serializer;

/// `Math.round`: a half goes up, also below zero.
pub fn round(number: f64) -> f64 {
    let floor = number.floor();
    if number - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// Writes a number as `JSON.stringify` does: a whole one without a decimal point.
/// For `#[serde(serialize_with = "number::write")]`.
pub fn write<S: Serializer>(number: &f64, writer: S) -> Result<S::Ok, S::Error> {
    let is_whole = number.fract() == 0.0 && number.abs() <= 9_007_199_254_740_991.0;
    if is_whole { writer.serialize_i64(*number as i64) } else { writer.serialize_f64(*number) }
}
