//! Numbers as JavaScript rounds and writes them.

/// `Math.round`: a half goes up, also below zero.
pub fn round(number: f64) -> f64 {
    let floor = number.floor();
    if number - floor >= 0.5 { floor + 1.0 } else { floor }
}
