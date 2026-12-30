//! When something is wanted, in the learner's own time and in their words.

use jiff::{Timestamp, ZonedDateTime, civil::Date, tz::TimeZone};

fn shown(moment: i64, zone: &TimeZone) -> Option<ZonedDateTime> {
    Some(Timestamp::from_millisecond(moment).ok()?.to_zoned_datetime(zone.clone()))
}

fn days_between(from: Date, to: Date) -> i64 {
    from.until(to).map_or(0, |span| i64::from(span.get_days()))
}

/// `Due today at 17:00`, `Was due 2 days ago, on Monday 10 November`.
pub fn describe_due(due_at: Option<i64>, now: i64) -> String {
    describe(due_at, now, &TimeZone::system())
}

fn describe(due_at: Option<i64>, now: i64, zone: &TimeZone) -> String {
    let Some((moment, due, today)) = due_at.and_then(|due| Some((due, shown(due, zone)?, shown(now, zone)?.date())))
    else {
        return "No due date".to_owned();
    };
    let (time, day) = (due.strftime("%H:%M"), due.strftime("%A %-d %B"));
    match (moment < now, days_between(today, due.date())) {
        (true, 0) => format!("Was due today at {time}"),
        (true, -1) => format!("Was due yesterday at {time}"),
        (true, days) => format!("Was due {} days ago, on {day}", -days),
        (false, 0) => format!("Due today at {time}"),
        (false, 1) => format!("Due tomorrow at {time}"),
        (false, days) if days < 7 => format!("Due {day} at {time}, in {days} days"),
        (false, _) => format!("Due {day}"),
    }
}

/// `Monday 10 November at 09:00`
pub fn day_and_time(moment: i64) -> String {
    let shown = shown(moment, &TimeZone::system());
    shown.map(|moment| moment.strftime("%A %-d %B at %H:%M").to_string()).unwrap_or_default()
}

/// A date that the tutor wrote: `2026-12-01` as `Tuesday 1 December 2026`, everything else as it is.
pub fn date_in_words(date: &str) -> String {
    date.parse::<Date>().map_or_else(|_| date.to_owned(), |date| date.strftime("%A %-d %B %Y").to_string())
}

pub fn time_of_day(moment: i64) -> String {
    let shown = shown(moment, &TimeZone::system());
    shown.map(|moment| moment.strftime("%H:%M").to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_date_of_a_goal() {
        assert_eq!(date_in_words("2026-12-01"), "Tuesday 1 December 2026");
        assert_eq!(date_in_words("the end of term"), "the end of term");
    }

    #[test]
    fn says_when_work_is_wanted() {
        const HOUR: i64 = 3_600_000;
        // Two hours ahead of UTC, so that a day does not begin where it does there.
        let zone = TimeZone::fixed(jiff::tz::offset(2));
        // Tuesday 25 August 2026, 01:00 there.
        let now = 1_787_612_400_000;
        let said = |hours: i64| describe(Some(now + hours * HOUR), now, &zone);
        assert_eq!(said(16), "Due today at 17:00");
        assert_eq!(said(23), "Due tomorrow at 00:00");
        assert_eq!(said(23 + 48), "Due Friday 28 August at 00:00, in 3 days");
        assert_eq!(said(24 * 7), "Due Tuesday 1 September");
        assert_eq!(said(-1), "Was due today at 00:00");
        assert_eq!(said(-2), "Was due yesterday at 23:00");
        assert_eq!(said(-26), "Was due 2 days ago, on Sunday 23 August");
        assert_eq!(describe(None, now, &zone), "No due date");
    }
}
