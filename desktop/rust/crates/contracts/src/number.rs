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

/// How many digits more than wanted decide about the last one. No number comes
/// closer to a half than this without being one.
const MORE: usize = 30;

/// `number.toFixed(digits)`: a half goes away from zero, and the exact value
/// decides what a half is. Unlike in JavaScript, a zero has no sign.
pub fn fixed(number: f64, digits: usize) -> String {
    if !number.is_finite() {
        return text(number);
    }
    signed(number, without_more(&format!("{:.*}", digits + MORE, number.abs())))
}

fn signed(number: f64, written: String) -> String {
    let is_zero = written.bytes().all(|byte| matches!(byte, b'0' | b'.'));
    if number < 0.0 && !is_zero { format!("-{written}") } else { written }
}

/// A number as `toLocaleString("en-US")` shows it: `1,234.50`. It rounds the
/// number as it is written, so 1.005 becomes 1.01 here and 1.00 in `fixed`.
pub fn shown(number: f64, digits: usize) -> String {
    let written = number.abs().to_string();
    let behind = written.split_once('.').map_or(0, |(_, behind)| behind.len());
    let point = if behind == 0 { "." } else { "" };
    let written = format!("{written}{point}{}", "0".repeat((digits + MORE).saturating_sub(behind)));
    // A number has at most seventeen digits that count, but many zeros can stand before them.
    let end = written.len() - behind.saturating_sub(digits + MORE);
    grouped(&signed(number, without_more(&written[..end])))
}

/// `number.toExponential(digits)`: `1.25e+9`.
pub fn exponential(number: f64, digits: usize) -> String {
    if !number.is_finite() {
        return text(number);
    }
    let exact = format!("{:.*e}", digits + MORE, number.abs());
    let (exact, exponent) = exact.split_once('e').unwrap_or((&exact, "0"));
    let (mut written, mut exponent) = (without_more(exact), exponent.parse::<i32>().unwrap_or(0));
    if written.starts_with("10") {
        // 9.996 became 10.00.
        written = format!("1.{}", "0".repeat(digits)).trim_end_matches('.').to_owned();
        exponent += 1;
    }
    let sign = if number < 0.0 { "-" } else { "" };
    format!("{sign}{written}e{exponent:+}")
}

/// Rounds away the last digits of a positive number.
fn without_more(exact: &str) -> String {
    let (kept, rest) = exact.split_at(exact.len() - MORE);
    let kept = kept.trim_end_matches('.');
    if rest.as_bytes()[0] < b'5' {
        return kept.to_owned();
    }
    // One more: every nine at the end becomes a zero, and the digit before them grows.
    let nines = kept.trim_end_matches(['9', '.']);
    let zeros = kept[nines.len()..].replace('9', "0");
    let mut before = nines.chars();
    let grown = before.next_back().and_then(|digit| digit.to_digit(10)).map_or(1, |digit| digit + 1);
    format!("{}{grown}{zeros}", before.as_str())
}

/// Puts a comma between the thousands.
fn grouped(written: &str) -> String {
    let (whole, rest) = written.split_at(written.find('.').unwrap_or(written.len()));
    let (sign, digits) = whole.split_at(usize::from(whole.starts_with('-')));
    let mut grouped = String::new();
    for (place, digit) in digits.char_indices() {
        if place > 0 && (digits.len() - place) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    format!("{sign}{grouped}{rest}")
}

/// How many digits stand behind the point of a number, when it is written in full.
pub fn decimals(number: f64) -> usize {
    let written = text(number);
    let (digits, exponent) = written.split_once('e').unwrap_or((&written, "0"));
    let behind = digits.split_once('.').map_or(0, |(_, behind)| behind.len() as i32);
    usize::try_from(behind - exponent.parse::<i32>().unwrap_or(0)).unwrap_or(0)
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
    fn rounds_what_it_shows_like_javascript() {
        for (number, digits, written) in [
            (0.125, 2, "0.13"),
            (2.5, 0, "3"),
            (-2.5, 0, "-3"),
            (1.005, 2, "1.00"),
            (0.35, 1, "0.3"),
            (999.996, 2, "1000.00"),
            (9.5, 0, "10"),
            (-0.001, 2, "0.00"),
            (0.0, 2, "0.00"),
            (1e21, 1, "1000000000000000000000.0"),
            (f64::INFINITY, 2, "Infinity"),
        ] {
            assert_eq!(fixed(number, digits), written, "{number}");
        }
        for (number, written) in [
            (1.005e9, "1.01e+9"),
            (9.996e12, "1.00e+13"),
            (-1.234e-7, "-1.23e-7"),
            (1.5e300, "1.50e+300"),
            (1e-5, "1.00e-5"),
            (f64::NEG_INFINITY, "-Infinity"),
        ] {
            assert_eq!(exponential(number, 2), written);
        }
        for (number, digits, written) in [
            (1.005, 2, "1.01"),
            (999.0, 0, "999"),
            (-1_234_567.895, 2, "-1,234,567.90"),
            (99_999.996, 2, "100,000.00"),
            (-0.004, 2, "0.00"),
            (1e-300, 1, "0.0"),
            (0.0, 1, "0.0"),
        ] {
            assert_eq!(shown(number, digits), written, "{number}");
        }
    }

    #[test]
    fn counts_the_digits_behind_the_point() {
        assert_eq!([5.0, -0.25, 1e21, 2.5e-7, 0.001].map(decimals), [0, 2, 0, 8, 3]);
    }

    #[test]
    fn counts_in_base_36() {
        assert_eq!([0, 35, 36, u32::MAX].map(base36), ["0", "z", "10", "1z141z3"]);
    }
}
