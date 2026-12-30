//! Where the boxes of a wiring diagram stand, and how an arrow runs between two of them. The same drawing as the web
//! app's `components/codebase/course/wire-layout.ts`.

use std::collections::HashMap;

/// A box: its middle and its size.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct Area {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Area {
    fn has(&self, (x, y): (f32, f32), room: f32) -> bool {
        (x - self.x).abs() <= self.width / 2.0 + room && (y - self.y).abs() <= self.height / 2.0 + room
    }
}

/// Places in shares of the stage, in a ring: between any two boxes there is room for an arrow.
pub(crate) fn places(count: usize) -> Vec<(f32, f32)> {
    match count {
        3 => vec![(0.50, 0.16), (0.22, 0.82), (0.78, 0.82)],
        4 => vec![(0.24, 0.17), (0.76, 0.17), (0.24, 0.83), (0.76, 0.83)],
        5 => vec![(0.50, 0.12), (0.17, 0.46), (0.83, 0.46), (0.30, 0.87), (0.70, 0.87)],
        6 => vec![(0.32, 0.12), (0.68, 0.12), (0.16, 0.50), (0.84, 0.50), (0.32, 0.88), (0.68, 0.88)],
        _ => (0..count)
            .map(|at| {
                let turn = (at as f32 / count as f32 - 0.25) * std::f32::consts::TAU;
                (0.5 + 0.34 * turn.cos(), 0.5 + 0.38 * turn.sin())
            })
            .collect(),
    }
}

const STEPS: usize = 48;
/// How far apart two arrows between the same boxes run.
const APART: f32 = 7.0;

/// The points of one arrow, from the edge of its box to the edge of the other. It bends round a box that is in the way.
pub(crate) fn route(
    boxes: &HashMap<String, Area>,
    from: &str,
    to: &str,
    has_counterpart: bool,
) -> Option<Vec<(f32, f32)>> {
    let (start, end) = (boxes.get(from)?, boxes.get(to)?);
    let others: Vec<_> = boxes.iter().filter(|(id, _)| *id != from && *id != to).map(|(_, area)| area).collect();
    let count = boxes.len() as f32;
    let centre = (
        boxes.values().map(|area| area.x).sum::<f32>() / count,
        boxes.values().map(|area| area.y).sum::<f32>() / count,
    );
    let length = (end.x - start.x).hypot(end.y - start.y).max(1.0);
    let aside = match has_counterpart {
        true => (-(end.y - start.y) / length * APART, (end.x - start.x) / length * APART),
        false => (0.0, 0.0),
    };
    let (a, b) = ((start.x + aside.0, start.y + aside.1), (end.x + aside.0, end.y + aside.1));
    let middle = ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    // Bends towards the centre of the ring, a little more each time, until nothing stands in the way.
    let mut first = None;
    for pull in [0.0, 0.35, 0.7, 1.05, 1.4] {
        let control = (middle.0 + (centre.0 - middle.0) * pull, middle.1 + (centre.1 - middle.1) * pull);
        let points: Vec<_> = (0..=STEPS)
            .map(|step| {
                let t = step as f32 / STEPS as f32;
                let s = 1.0 - t;
                let along = |a: f32, control: f32, b: f32| s * s * a + 2.0 * s * t * control + t * t * b;
                (along(a.0, control.0, b.0), along(a.1, control.1, b.1))
            })
            .filter(|point| !start.has(*point, 0.0) && !end.has(*point, 3.0))
            .collect();
        let is_free = points.len() > 1 && !points.iter().any(|point| others.iter().any(|area| area.has(*point, 4.0)));
        if is_free {
            return Some(points);
        }
        first.get_or_insert(points);
    }
    first.filter(|points| points.len() > 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxes(places: &[(&str, f32, f32)]) -> HashMap<String, Area> {
        let area = |x, y| Area { x, y, width: 80.0, height: 40.0 };
        places.iter().map(|(id, x, y)| ((*id).to_owned(), area(*x, *y))).collect()
    }

    #[test]
    fn an_arrow_begins_and_ends_at_the_edges() {
        let boxes = boxes(&[("a", 50.0, 50.0), ("b", 350.0, 50.0)]);
        let points = route(&boxes, "a", "b", false).unwrap();
        let ((first, _), (last, _)) = (points[0], points[points.len() - 1]);
        assert!((90.0..100.0).contains(&first) && (298.0..307.1).contains(&last), "{first} {last}");
        assert_eq!(route(&boxes, "a", "c", false), None);
    }

    #[test]
    fn it_bends_round_a_box_in_the_way() {
        let boxes = boxes(&[("a", 50.0, 50.0), ("b", 550.0, 50.0), ("wall", 300.0, 50.0), ("far", 300.0, 400.0)]);
        let points = route(&boxes, "a", "b", false).unwrap();
        assert!(points.iter().all(|point| !boxes["wall"].has(*point, 0.0)));
    }

    #[test]
    fn two_arrows_between_the_same_boxes_do_not_lie_on_each_other() {
        let boxes = boxes(&[("a", 50.0, 50.0), ("b", 350.0, 50.0)]);
        let (there, back) = (route(&boxes, "a", "b", true).unwrap(), route(&boxes, "b", "a", true).unwrap());
        assert!((there[0].1 - back[0].1).abs() > 10.0);
    }
}
