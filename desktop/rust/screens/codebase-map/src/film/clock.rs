//! Where a thing is at a moment. Both ends of every move are written down, so any moment can be shown by itself.

use super::data::{Ease, Move, Pace};

/// The shortest fade for a learner who asked for less motion.
const CALM: f32 = 0.2;

fn pace(pace: Pace, part: f32) -> f32 {
    let bow = |power: i32| {
        if part < 0.5 { (2.0 * part).powi(power) / 2.0 } else { 1.0 - (2.0 * (1.0 - part)).powi(power) / 2.0 }
    };
    match pace {
        Pace::Steady => part,
        Pace::Begins => part.powi(2),
        Pace::Fades => 1.0 - (1.0 - part).powi(2),
        Pace::Flies => bow(2),
        Pace::Enters => 1.0 - (1.0 - part).powi(4),
        Pace::Glides => bow(4),
        Pace::Floats => (1.0 - (std::f32::consts::PI * part).cos()) / 2.0,
    }
}

/// What a value is at `time`. `rest` is what it is when nothing ever changes it. For a learner who asked for less
/// motion a thing is already where it was going, a camera stays where it is, and only a fade is still seen.
pub fn value(moves: &[Move], rest: f32, time: f32, is_fade: bool, is_calm: bool) -> f32 {
    let mut now = None;
    for Move(at, lasts, from, to, ease) in moves {
        if is_calm && matches!(ease, Ease::Zoom(..)) {
            continue;
        }
        if *at > time {
            return now.unwrap_or(*from);
        }
        let lasts = match (is_calm, is_fade) {
            (false, _) => *lasts,
            (true, true) => lasts.min(CALM),
            (true, false) => 0.0,
        };
        let part = if lasts > 0.0 { ((time - at) / lasts).min(1.0) } else { 1.0 };
        let share = match ease {
            _ if part >= 1.0 => 1.0,
            _ if is_calm => part,
            Ease::Named(named) => pace(*named, part),
            // It multiplies the size by the same amount each moment, because that is what the eye reads as steady.
            Ease::Zoom(times, _) if (times - 1.0).abs() < 1e-4 => part,
            Ease::Zoom(times, named) => (times.powf(pace(*named, part)) - 1.0) / (times - 1.0),
        };
        now = Some(from + (to - from) * share);
    }
    now.unwrap_or(rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moves() -> Vec<Move> {
        vec![Move(2.0, 0.4, 0.0, 1.0, Ease::Named(Pace::Fades)), Move(5.0, 0.001, 1.0, 0.0, Ease::Named(Pace::Steady))]
    }

    #[test]
    fn any_moment_can_be_shown_by_itself() {
        let at = |time| value(&moves(), 0.7, time, true, false);
        assert_eq!([at(0.0), at(2.4), at(4.9), at(5.1), at(60.0)], [0.0, 1.0, 1.0, 0.0, 0.0]);
        assert!((at(2.2) - 0.75).abs() < 1e-6);
        assert_eq!(value(&[], 0.7, 3.0, true, false), 0.7);
    }

    #[test]
    fn less_motion_leaves_only_short_fades() {
        assert!((value(&moves(), 0.0, 2.1, true, true) - 0.5).abs() < 1e-6);
        assert_eq!(value(&moves(), 0.0, 2.01, false, true), 1.0);
        let camera = [Move(1.0, 1.2, 1.0, 4.0, Ease::Zoom(4.0, Pace::Flies))];
        assert_eq!(value(&camera, 1.0, 3.0, false, true), 1.0);
        assert_eq!(value(&camera, 1.0, 3.0, false, false), 4.0);
        // Halfway it is twice as large, and not two and a half times.
        assert!((value(&camera, 1.0, 1.6, false, false) - 2.0).abs() < 1e-3);
    }
}
