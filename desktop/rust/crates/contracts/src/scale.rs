//! Which numbers a slider can take. A browser decides that for the web app.

use crate::{number, text};

/// The numbers from a least one to a greatest one, in steps. Without steps, all of them are there and a slider takes
/// round ones.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scale {
    pub min: f64,
    pub max: f64,
    pub step: Option<f64>,
}

impl Scale {
    /// How far along a number is, from 0 to 1.
    pub fn share(&self, value: f64) -> f64 {
        let share = (value - self.min) / (self.max - self.min);
        if share.is_finite() { share.clamp(0.0, 1.0) } else { 0.0 }
    }

    /// The number so far along.
    pub fn at(&self, share: f64) -> f64 {
        self.nearest(self.min * (1.0 - share) + self.max * share)
    }

    /// The nearest number that the slider can take.
    pub fn nearest(&self, value: f64) -> f64 {
        let (start, step) = self.steps();
        self.on(number::round((value - start) / step), value)
    }

    /// Where so many presses of an arrow key lead. From between two steps, the first one goes to the next step.
    pub fn farther(&self, value: f64, presses: f64) -> f64 {
        let (start, step) = self.steps();
        let place = (value - start) / step;
        let place = if presses > 0.0 { (place + SLACK).floor() } else { (place - SLACK).ceil() };
        let place = place + presses * self.stride();
        self.on(place, start + place * step)
    }

    /// How many presses of an arrow key one of Page Up or Page Down is worth: a tenth of the way.
    pub fn page(&self) -> f64 {
        let (_, step) = self.steps();
        whole((self.max - self.min) / 10.0 / (step * self.stride()))
    }

    /// A number that somebody typed. Both `3.5` and `3,5` are three and a half, and `1,234` is as the app writes it.
    pub fn typed(&self, typed: &str) -> Option<f64> {
        let typed = text::trim(typed).replace('−', "-");
        let groups: Vec<_> = typed.split('.').next().unwrap_or_default().trim_start_matches('-').split(',').collect();
        let has_thousands = !groups[0].starts_with('0') && groups[1..].iter().all(|group| group.len() == 3);
        let typed = typed.replace(',', if has_thousands { "" } else { "." });
        let value = Some(number::read(&typed)).filter(|value| !typed.is_empty() && value.is_finite())?;
        Some(self.nearest(value))
    }

    /// Where the steps are counted from, and how long one is.
    fn steps(&self) -> (f64, f64) {
        // Without steps there are 200 to 2,000 places, so that each has few digits.
        let fine = || 10_f64.powf(((self.max - self.min) / 200.0).log10().floor());
        self.step.map_or_else(|| (0.0, fine()), |step| (self.min, step))
    }

    /// How many steps one press of an arrow key goes: a hundredth of the way, where there are only places.
    fn stride(&self) -> f64 {
        match self.step {
            Some(_) => 1.0,
            None => whole((self.max - self.min) / 100.0 / self.steps().1),
        }
    }

    /// The number on a step. `value` is the one that led there.
    fn on(&self, place: f64, value: f64) -> f64 {
        let (start, step) = self.steps();
        let last = ((self.max - start) / step + SLACK).floor();
        match self.step {
            None if value >= self.max => return self.max,
            None if value <= self.min => return self.min,
            _ => {}
        }
        let exact = start + place.min(last) * step;
        // 0.1 taken 51 times is not quite 5.1.
        let digits = number::decimals(start).max(number::decimals(step));
        let round = number::fixed(exact, digits).parse().unwrap_or(exact);
        if round.is_finite() { round.clamp(self.min, self.max) } else { value.clamp(self.min, self.max) }
    }
}

/// So much can be missing from a step because of rounding.
const SLACK: f64 = 1e-9;

fn whole(count: f64) -> f64 {
    if count.is_finite() { number::round(count).max(1.0) } else { 1.0 }
}

#[cfg(test)]
mod tests {
    use super::Scale;

    const TENTHS: Scale = Scale { min: 0.5, max: 10.0, step: Some(0.1) };
    const THREES: Scale = Scale { min: 0.0, max: 10.0, step: Some(3.0) };
    const FREE: Scale = Scale { min: -1.0, max: 4.0, step: None };

    #[test]
    fn a_slider_stands_on_a_step() {
        for (scale, value, found) in [
            (TENTHS, 5.12, 5.1),
            (TENTHS, 5.15, 5.2),
            (TENTHS, 99.0, 10.0),
            (TENTHS, -99.0, 0.5),
            // The greatest number is not on a step.
            (THREES, 10.0, 9.0),
            (FREE, 1.23456, 1.23),
            (FREE, 3.999, 4.0),
            (FREE, 7.0, 4.0),
            (Scale { min: 0.0, max: 1.0 / 3.0, step: None }, 0.5, 1.0 / 3.0),
            (Scale { min: 0.0, max: 3e-7, step: Some(1e-7) }, 2.2e-7, 2e-7),
            (Scale { min: 1e9, max: 9e9, step: None }, 4_321_987_654.0, 4_320_000_000.0),
        ] {
            assert_eq!(scale.nearest(value), found, "{value} on {scale:?}");
        }
        assert_eq!((THREES.share(9.0), THREES.at(0.5), THREES.at(1.0)), (0.9, 6.0, 9.0));
        assert_eq!((FREE.share(4.0), FREE.at(0.5), FREE.at(1.0)), (1.0, 1.5, 4.0));
        // Nothing breaks where numbers end.
        let endless = Scale { min: -1.7e308, max: 1.7e308, step: None };
        assert_eq!((endless.nearest(5.0), endless.share(5.0)), (5.0, 0.0));
    }

    #[test]
    fn keys_go_from_step_to_step() {
        for (scale, value, presses, found) in [
            (TENTHS, 5.0, 1.0, 5.1),
            (TENTHS, 5.1, 1.0, 5.2),
            (TENTHS, 5.1, -1.0, 5.0),
            (TENTHS, 5.1, TENTHS.page(), 6.0),
            (TENTHS, 9.9, TENTHS.page(), 10.0),
            // The author's own number lies between two steps.
            (THREES, 4.0, 1.0, 6.0),
            (THREES, 4.0, -1.0, 3.0),
            (THREES, 9.0, 1.0, 9.0),
            (FREE, 0.0, 1.0, 0.05),
            (FREE, 0.0, -FREE.page(), -0.5),
            (FREE, 3.98, 1.0, 4.0),
        ] {
            assert_eq!(scale.farther(value, presses), found, "{presses} from {value} on {scale:?}");
        }
    }

    #[test]
    fn numbers_are_typed_in_more_than_one_way() {
        let large = Scale { min: -5000.0, max: 5000.0, step: Some(0.5) };
        for (typed, found) in [
            ("3.5", Some(3.5)),
            (" 3,5 ", Some(3.5)),
            ("−12", Some(-12.0)),
            ("1,234", Some(1234.0)),
            ("1,234.5", Some(1234.5)),
            ("0,125", Some(0.0)),
            ("1e3", Some(1000.0)),
            ("80000", Some(5000.0)),
            ("", None),
            ("five", None),
            ("1,2,3", None),
        ] {
            assert_eq!(large.typed(typed), found, "{typed}");
        }
    }
}
