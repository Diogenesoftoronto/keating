//! The time as messages keep it: milliseconds since 1970.

use jiff::{
    Timestamp,
    tz::{Offset, TimeZone},
};

pub fn now() -> i64 {
    #[cfg(test)]
    if let Some(now) = STOPPED.get() {
        return now;
    }
    Timestamp::now().as_millisecond()
}

#[cfg(test)]
thread_local! {
    /// The time for a test, when it depends on one.
    pub(crate) static STOPPED: std::cell::Cell<Option<i64>> = const { std::cell::Cell::new(None) };
}

/// What a clock on the learner's wall shows, as the time of the world.
pub fn local(wall: i64) -> i64 {
    let shown = Timestamp::from_millisecond(wall).map(|moment| Offset::UTC.to_datetime(moment));
    shown.and_then(|shown| TimeZone::system().to_timestamp(shown)).map_or(wall, |moment| moment.as_millisecond())
}
