//! The learner's own time.

use jiff::{
    Timestamp, ZonedDateTime,
    tz::{Offset, TimeZone},
};

/// What a clock on the learner's wall shows, turned into the time of the world. Both are in milliseconds since 1970.
pub fn local(wall: i64) -> i64 {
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

fn shown(moment: i64, zone: &TimeZone) -> Option<ZonedDateTime> {
    Some(Timestamp::from_millisecond(moment).ok()?.to_zoned_datetime(zone.clone()))
}

/// `Monday 10 November at 09:00`
pub fn day_and_time(moment: i64) -> String {
    let shown = shown(moment, &TimeZone::system());
    shown.map(|moment| moment.strftime("%A %-d %B at %H:%M").to_string()).unwrap_or_default()
}

/// When work is wanted: `Due today at 17:00`, `Was due 2 days ago, on Monday 10 November`.
pub fn due(due_at: i64, now: i64) -> String {
    due_in(due_at, now, &TimeZone::system())
}

fn due_in(due_at: i64, now: i64, zone: &TimeZone) -> String {
    let Some((due, today)) = shown(due_at, zone).zip(shown(now, zone)) else { return String::new() };
    let days = today.date().until(due.date()).map_or(0, |span| i64::from(span.get_days()));
    let (time, day) = (due.strftime("%H:%M"), due.strftime("%A %-d %B"));
    match (due_at < now, days) {
        (true, 0) => format!("Was due today at {time}"),
        (true, -1) => format!("Was due yesterday at {time}"),
        (true, days) => format!("Was due {} days ago, on {day}", -days),
        (false, 0) => format!("Due today at {time}"),
        (false, 1) => format!("Due tomorrow at {time}"),
        (false, days) if days < 7 => format!("Due {day} at {time}, in {days} days"),
        (false, _) => format!("Due {day}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_when_work_is_wanted() {
        const HOUR: i64 = 3_600_000;
        // Two hours ahead of UTC, so that a day does not begin where it does there.
        let zone = TimeZone::fixed(jiff::tz::offset(2));
        // Tuesday 25 August 2026, 01:00 there.
        let now = 1_787_612_400_000;
        let said = |hours: i64| due_in(now + hours * HOUR, now, &zone);
        assert_eq!(said(16), "Due today at 17:00");
        assert_eq!(said(23), "Due tomorrow at 00:00");
        assert_eq!(said(23 + 48), "Due Friday 28 August at 00:00, in 3 days");
        assert_eq!(said(24 * 7), "Due Tuesday 1 September");
        assert_eq!(said(-1), "Was due today at 00:00");
        assert_eq!(said(-2), "Was due yesterday at 23:00");
        assert_eq!(said(-26), "Was due 2 days ago, on Sunday 23 August");
    }
}
