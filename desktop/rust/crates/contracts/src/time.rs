//! Moments as the shared data writes them: `2026-08-25T00:00:00.000Z`. The
//! thousandths may be left out.

/// The largest distance from 1970 that JavaScript's `Date` can hold, in milliseconds.
const MAX_MILLIS: i64 = 8_640_000_000_000_000;
const MILLIS_PER_DAY: i64 = 86_400_000;

/// Milliseconds since 1970, or nothing when the text is not written in exactly the shared way.
pub fn parse(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let shape: &[u8] = if bytes.len() == 20 { b"0000-00-00T00:00:00Z" } else { b"0000-00-00T00:00:00.000Z" };
    let fits = |(byte, wanted): (&u8, &u8)| if *wanted == b'0' { byte.is_ascii_digit() } else { byte == wanted };
    if bytes.len() != shape.len() || !bytes.iter().zip(shape).all(fits) {
        return None;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    let millis = if shape.len() == 20 { 0 } else { number(20, 23)? };
    if !(1..=12).contains(&month) || day < 1 || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let moment = days * MILLIS_PER_DAY + ((hour * 60 + minute) * 60 + second) * 1_000 + millis;
    // A day that the month does not have comes out as another date.
    (civil_from_days(days) == (year, month, day)).then_some(moment)
}

/// The moment as `toISOString` writes it, or nothing when JavaScript could not hold it.
pub fn format(millis: i64) -> Option<String> {
    if millis.abs() > MAX_MILLIS {
        return None;
    }
    let (days, rest) = (millis.div_euclid(MILLIS_PER_DAY), millis.rem_euclid(MILLIS_PER_DAY));
    let (year, month, day) = civil_from_days(days);
    let year = match year {
        0..=9_999 => format!("{year:04}"),
        year => format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs()),
    };
    let (seconds, millis) = (rest / 1_000, rest % 1_000);
    let (hour, minute, second) = (seconds / 3_600, seconds / 60 % 60, seconds % 60);
    Some(format!("{year}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z"))
}

/// Days since 1970 in the Gregorian calendar. Years are counted from March, so
/// that the odd day of a leap year comes last.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_writes() {
        for (text, millis) in [
            ("1970-01-01T00:00:00.000Z", 0),
            ("2026-08-25T00:00:00.000Z", 1_787_616_000_000),
            ("2024-02-29T23:59:59.999Z", 1_709_251_199_999),
            ("1969-12-31T23:59:59.999Z", -1),
            ("0000-03-01T00:00:00.000Z", -62_162_035_200_000),
        ] {
            assert_eq!(parse(text), Some(millis), "{text}");
            assert_eq!(format(millis).as_deref(), Some(text));
        }
        assert_eq!(parse("2026-08-25T00:00:01Z"), Some(1_787_616_001_000));
        assert_eq!(format(253_402_300_800_000).as_deref(), Some("+010000-01-01T00:00:00.000Z"));
        assert_eq!(format(MAX_MILLIS + 1), None);
        for days in (-800_000..800_000).step_by(997) {
            let moment = format(days * MILLIS_PER_DAY).unwrap();
            assert!(moment.len() > 24 || moment.starts_with('-') || parse(&moment) == Some(days * MILLIS_PER_DAY));
        }
    }

    #[test]
    fn refuses_every_other_way_to_write_a_moment() {
        for text in [
            "",
            "2026-08-25",
            "2026-08-25T00:00:00.0Z",
            "2026-08-25T00:00:00.000+00:00",
            "2026-02-30T00:00:00.000Z",
            "2026-13-01T00:00:00.000Z",
            "2026-01-01T24:00:00.000Z",
            "2026-01-01 00:00:00.000Z",
            "2026-01-01T00:00:0é.00Z",
        ] {
            assert_eq!(parse(text), None, "{text}");
        }
    }
}
