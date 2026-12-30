//! The arrows of the map as points, so that the pointer can find them and a pen can stop on the way.

use keating_activities::drawing::{Step, at, distance, outline};
use keating_contracts::document::chart::Point;

/// So many straight pieces make a curve.
const PIECES: usize = 14;

/// A path as the points it goes through.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Trace(pub Vec<Point>);

impl Trace {
    pub fn read(path: &str) -> Self {
        Self::of(&outline(path))
    }

    pub fn of(steps: &[Step]) -> Self {
        let mut points: Vec<Point> = Vec::new();
        for step in steps {
            match *step {
                Step::Move(to) | Step::Line(to) | Step::Arc { to, .. } => points.push(to),
                Step::Curve(first, second, to) => {
                    let from = points.last().copied().unwrap_or(to);
                    points.extend((1..=PIECES).map(|piece| {
                        let along = piece as f32 / PIECES as f32;
                        let rest = 1.0 - along;
                        let share =
                            [rest.powi(3), 3.0 * rest * rest * along, 3.0 * rest * along * along, along.powi(3)];
                        let mix = |part: fn(Point) -> f32| {
                            [from, first, second, to].into_iter().zip(share).map(|(one, share)| part(one) * share).sum()
                        };
                        at(mix(|one| one.x), mix(|one| one.y))
                    }));
                }
                Step::Close => {}
            }
        }
        Self(points)
    }

    /// How far a spot is from the closest place on it.
    pub fn from(&self, spot: Point) -> f32 {
        let to_piece = |from: Point, to: Point| {
            let (across, down) = (to.x - from.x, to.y - from.y);
            let length = across * across + down * down;
            let along = if length == 0.0 {
                0.0
            } else {
                (((spot.x - from.x) * across + (spot.y - from.y) * down) / length).clamp(0.0, 1.0)
            };
            distance(spot, at(from.x + across * along, from.y + down * along))
        };
        self.0.windows(2).map(|pair| to_piece(pair[0], pair[1])).fold(f32::INFINITY, f32::min)
    }

    /// Its beginning, as much of it as this share of its length.
    pub fn until(&self, share: f32) -> Vec<Point> {
        let whole: f32 = self.0.windows(2).map(|pair| distance(pair[0], pair[1])).sum();
        let mut left = whole * share.clamp(0.0, 1.0);
        let mut drawn: Vec<Point> = self.0.first().copied().into_iter().collect();
        for pair in self.0.windows(2) {
            let length = distance(pair[0], pair[1]);
            if length >= left {
                let along = if length == 0.0 { 1.0 } else { left / length };
                drawn
                    .push(at(pair[0].x + (pair[1].x - pair[0].x) * along, pair[0].y + (pair[1].y - pair[0].y) * along));
                return drawn;
            }
            drawn.push(pair[1]);
            left -= length;
        }
        drawn
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_found_from_nearby() {
        let line = Trace::read("M10 10C10 30 50 30 50 50H90");
        assert_eq!((line.0.first(), line.0.last()), (Some(&at(10.0, 10.0)), Some(&at(90.0, 50.0))));
        assert!(line.from(at(70.0, 53.0)) < 3.1);
        assert!(line.from(at(30.0, 30.0)) < 0.5);
        assert!(line.from(at(90.0, 10.0)) > 30.0);
    }

    #[test]
    fn a_line_can_stop_on_the_way() {
        let line = Trace::read("M0 0H10V10");
        assert_eq!(line.until(0.75), [at(0.0, 0.0), at(10.0, 0.0), at(10.0, 5.0)]);
        assert_eq!(line.until(1.0).last(), Some(&at(10.0, 10.0)));
        assert_eq!(line.until(0.0), [at(0.0, 0.0), at(0.0, 0.0)]);
    }
}
