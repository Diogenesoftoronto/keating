//! The learner's own time.

use jiff::{
    Timestamp,
    tz::{Offset, TimeZone},
};

/// What a clock on the learner's wall shows, turned into the time of the world. Both are in milliseconds since 1970.
pub(crate) fn local(wall: i64) -> i64 {
    let shown = Timestamp::from_millisecond(wall).map(|moment| Offset::UTC.to_datetime(moment));
    shown.and_then(|shown| TimeZone::system().to_timestamp(shown)).map_or(wall, |moment| moment.as_millisecond())
}

/// In milliseconds since 1970.
pub fn now() -> i64 {
    Timestamp::now().as_millisecond()
}

/// When something was, as people say it: the time today, `Yesterday`, else the day.
pub fn day_or_time(moment: &str) -> String {
    let zoned = moment.parse::<Timestamp>().map(|moment| moment.to_zoned_datetime(TimeZone::system()));
    let Ok(then) = zoned else { return String::new() };
    let today = Timestamp::now().to_zoned_datetime(TimeZone::system()).date();
    match () {
        () if then.date() == today => then.strftime("%H:%M").to_string(),
        () if then.date().tomorrow().is_ok_and(|next| next == today) => "Yesterday".to_owned(),
        () if then.year() == today.year() => then.strftime("%-d %b").to_string(),
        () => then.strftime("%-d %b %Y").to_string(),
    }
}
