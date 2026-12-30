//! Numbers as JavaScript rounds, reads and writes them.

use serde::Serializer;

use crate::text;

/// The largest whole number that JavaScript holds exactly, together with all below it.
pub const MAX_SAFE: u64 = 9_007_199_254_740_991;

/// `Math.round`: a half goes up, also below zero.
pub fn round(number: f64) -> f64 {
    let floor = number.floor();
    if number - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// `String(number)`: `5`, `0.1`, `1e+21`.
pub fn text(number: f64) -> String {
    if number.is_nan() {
        return "NaN".to_owned();
    }
    let sign = if number < 0.0 { "-" } else { "" };
    if number.is_infinite() {
        return format!("{sign}Infinity");
    }
    let scientific = format!("{:e}", number.abs());
    let (digits, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits = digits.replace('.', "");
    // How many digits stand before the point.
    let whole = exponent.parse::<i32>().unwrap_or(0) + 1;
    let zeros = |count: i32| "0".repeat(count.unsigned_abs() as usize);
    let count = digits.len() as i32;
    match whole {
        1..=21 if count <= whole => format!("{sign}{digits}{}", zeros(whole - count)),
        1..=21 => format!("{sign}{}.{}", &digits[..whole as usize], &digits[whole as usize..]),
        -5..=0 => format!("{sign}0.{}{digits}", zeros(whole)),
        _ => {
            let (first, rest) = digits.split_at(1);
            let point = if rest.is_empty() { "" } else { "." };
            format!("{sign}{first}{point}{rest}e{:+}", whole - 1)
        }
    }
}

/// `Number(text)` for a decimal number. Anything else is not a number, except nothing, which is zero.
pub fn read(text: &str) -> f64 {
    match text::trim(text) {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        text if text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'.' | b'+' | b'-' | b'e' | b'E')) => {
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// `number.toString(36)`.
pub fn base36(mut number: u32) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit(number % 36, 36).unwrap_or_default());
        number /= 36;
        if number == 0 {
            return digits.into_iter().rev().collect();
        }
    }
}

/// Writes a number as `JSON.stringify` does: a whole one without a decimal point.
/// For `#[serde(serialize_with = "number::write")]`.
pub fn write<S: Serializer>(number: &f64, writer: S) -> Result<S::Ok, S::Error> {
    let is_whole = number.fract() == 0.0 && number.abs() <= MAX_SAFE as f64;
    if is_whole { writer.serialize_i64(*number as i64) } else { writer.serialize_f64(*number) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_numbers_like_javascript() {
        for (number, written) in [
            (0.0, "0"),
            (-0.0, "0"),
            (5.0, "5"),
            (-12.5, "-12.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (100.0, "100"),
            (123_456_789_012_345_680_000.0, "123456789012345680000"),
            (1e21, "1e+21"),
            (1.5e300, "1.5e+300"),
            (0.000001, "0.000001"),
            (0.0000001, "1e-7"),
            (-1.25e-9, "-1.25e-9"),
            (9_007_199_254_740_993.0, "9007199254740992"),
            (f64::MIN_POSITIVE, "2.2250738585072014e-308"),
            (f64::NAN, "NaN"),
            (f64::NEG_INFINITY, "-Infinity"),
        ] {
            assert_eq!(text(number), written);
        }
    }

    #[test]
    fn reads_numbers_like_javascript() {
        for (text, number) in [("", 0.0), (" \n", 0.0), (" 12.50 ", 12.5), (".5", 0.5), ("5.", 5.0), ("+1e3", 1000.0)] {
            assert_eq!(read(text), number, "{text}");
        }
        for text in ["12 apples", "1,250", "inf", "nan", "1e", ".", "1_000", "--1"] {
            assert!(read(text).is_nan(), "{text}");
        }
    }

    #[test]
    fn counts_in_base_36() {
        assert_eq!([0, 35, 36, u32::MAX].map(base36), ["0", "z", "10", "1z141z3"]);
    }
}
