//! Days as the learner's calendar has them.

use jiff::{Timestamp, civil::Date, tz::TimeZone};

/// The day of a moment, where the learner is.
pub fn day(at: i64) -> Date {
    let moment = Timestamp::from_millisecond(at).unwrap_or_default();
    moment.to_zoned_datetime(TimeZone::system()).date()
}

/// The same as a number, for counting.
pub fn day_number(at: i64) -> i64 {
    let day = day(at);
    i64::from(day.year()) * 400 + i64::from(day.day_of_year())
}

/// `Tue 25 Aug 2026`
pub fn named(day: Date) -> String {
    day.strftime("%a %-d %b %Y").to_string()
}

/// `25 Aug 2026`
pub fn short(at: i64) -> String {
    day(at).strftime("%-d %b %Y").to_string()
}

/// `25 Aug 2026 at 14:05`
pub fn exact(at: i64) -> String {
    let moment = Timestamp::from_millisecond(at).unwrap_or_default();
    moment.to_zoned_datetime(TimeZone::system()).strftime("%-d %b %Y at %H:%M").to_string()
}
