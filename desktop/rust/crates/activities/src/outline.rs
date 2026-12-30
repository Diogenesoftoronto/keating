//! The commands of an SVG path, as a pen can follow them.

use keating_contracts::document::chart::Point;

/// One stroke of the pen. Every point is measured from the corner of the picture.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Step {
    Move(Point),
    Line(Point),
    /// The two points that pull at the curve, then its end.
    Curve(Point, Point, Point),
    Arc {
        radii: [f32; 2],
        /// In degrees.
        turn: f32,
        is_large: bool,
        is_clockwise: bool,
        to: Point,
    },
    Close,
}

/// Reads the commands. What comes after a mistake is left out, as in a browser.
pub(crate) fn outline(commands: &str) -> Vec<Step> {
    let mut reader = Reader { rest: commands };
    let mut steps = Vec::new();
    let (mut now, mut start) = (Point::default(), Point::default());
    // The last point that pulled, for the commands that go on smoothly: of a cubic curve, and of a quadratic one.
    let (mut cubic, mut quadratic) = (None, None);
    let mut command = None;
    while let Some(next) = reader.command(command) {
        command = Some(match next {
            'M' => 'L',
            'm' => 'l',
            other => other,
        });
        let from = if next.is_ascii_lowercase() { now } else { Point::default() };
        let (was_cubic, was_quadratic) = (cubic.take(), quadratic.take());
        let mirrored = |pull: Option<Point>| pull.map_or(now, |pull| at(2.0 * now.x - pull.x, 2.0 * now.y - pull.y));
        let step = match next.to_ascii_uppercase() {
            'Z' => Some(Step::Close),
            'M' => reader.point(from).map(Step::Move),
            'L' => reader.point(from).map(Step::Line),
            'H' => reader.number().map(|x| Step::Line(at(from.x + x, now.y))),
            'V' => reader.number().map(|y| Step::Line(at(now.x, from.y + y))),
            'C' => reader.points(from).map(|[first, second, to]| Step::Curve(first, second, to)),
            'S' => reader.points(from).map(|[second, to]| Step::Curve(mirrored(was_cubic), second, to)),
            'Q' => reader.points(from).map(|[pull, to]| {
                quadratic = Some(pull);
                bent(now, pull, to)
            }),
            'T' => reader.point(from).map(|to| {
                let pull = mirrored(was_quadratic);
                quadratic = Some(pull);
                bent(now, pull, to)
            }),
            'A' => reader.arc(from),
            _ => None,
        };
        let Some(step) = step else { break };
        match step {
            Step::Move(to) => (now, start) = (to, to),
            Step::Line(to) | Step::Arc { to, .. } => now = to,
            Step::Curve(_, second, to) => (now, cubic) = (to, quadratic.is_none().then_some(second)),
            Step::Close => now = start,
        }
        steps.push(step);
    }
    steps
}

fn at(x: f32, y: f32) -> Point {
    Point { x, y }
}

/// A curve with one point that pulls, written as one with two.
fn bent(from: Point, pull: Point, to: Point) -> Step {
    let toward = |end: Point| at(end.x + (pull.x - end.x) * 2.0 / 3.0, end.y + (pull.y - end.y) * 2.0 / 3.0);
    Step::Curve(toward(from), toward(to), to)
}

struct Reader<'a> {
    rest: &'a str,
}

impl Reader<'_> {
    fn skip(&mut self) {
        self.rest = self.rest.trim_start_matches(|letter: char| letter.is_whitespace() || letter == ',');
    }

    /// The next command. Numbers without one go on with the last.
    fn command(&mut self, last: Option<char>) -> Option<char> {
        self.skip();
        let next = self.rest.chars().next()?;
        if next.is_ascii_alphabetic() {
            self.rest = &self.rest[1..];
            return Some(next);
        }
        last.filter(|last| !last.eq_ignore_ascii_case(&'z'))
    }

    fn number(&mut self) -> Option<f32> {
        self.skip();
        let (mut has_point, mut end) = (false, 0);
        for (place, letter) in self.rest.char_indices() {
            match letter {
                '0'..='9' => {}
                '+' | '-' if place == 0 => {}
                '.' if !has_point => has_point = true,
                _ => break,
            }
            end = place + 1;
        }
        let (number, rest) = self.rest.split_at(end);
        self.rest = rest;
        number.parse().ok()
    }

    /// One digit that says yes or no. Others may follow it without a space.
    fn flag(&mut self) -> Option<bool> {
        self.skip();
        let flag = self.rest.chars().next().filter(|digit| "01".contains(*digit))?;
        self.rest = &self.rest[1..];
        Some(flag == '1')
    }

    fn point(&mut self, from: Point) -> Option<Point> {
        Some(at(from.x + self.number()?, from.y + self.number()?))
    }

    fn points<const N: usize>(&mut self, from: Point) -> Option<[Point; N]> {
        let mut points = [Point::default(); N];
        for point in &mut points {
            *point = self.point(from)?;
        }
        Some(points)
    }

    fn arc(&mut self, from: Point) -> Option<Step> {
        Some(Step::Arc {
            radii: [self.number()?, self.number()?],
            turn: self.number()?,
            is_large: self.flag()?,
            is_clockwise: self.flag()?,
            to: self.point(from)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Step::*, *};

    #[test]
    fn commands_are_followed_from_where_the_pen_is() {
        assert_eq!(
            outline("M1 2 3,4l5-6h1V0z m1 1"),
            [
                Move(at(1.0, 2.0)),
                Line(at(3.0, 4.0)),
                Line(at(8.0, -2.0)),
                Line(at(9.0, -2.0)),
                Line(at(9.0, 0.0)),
                Close,
                Move(at(2.0, 3.0)),
            ]
        );
    }

    #[test]
    fn a_smooth_curve_goes_on_as_the_last_one_ended() {
        assert_eq!(
            outline("M0 0C0 3 1 4 2 4S4 5 4 8"),
            [
                Move(at(0.0, 0.0)),
                Curve(at(0.0, 3.0), at(1.0, 4.0), at(2.0, 4.0)),
                Curve(at(3.0, 4.0), at(4.0, 5.0), at(4.0, 8.0)),
            ]
        );
        assert_eq!(
            outline("M0 0q3 3 6 0t6 0"),
            [
                Move(at(0.0, 0.0)),
                Curve(at(2.0, 2.0), at(4.0, 2.0), at(6.0, 0.0)),
                Curve(at(8.0, -2.0), at(10.0, -2.0), at(12.0, 0.0)),
            ]
        );
    }

    #[test]
    fn an_arc_is_read_and_a_mistake_ends_the_line() {
        let arc = Arc { radii: [5.0, 4.0], turn: 30.0, is_large: false, is_clockwise: true, to: at(11.0, 1.0) };
        assert_eq!(outline("M1 1a5 4 30 0110 0 L.5.5 L7 b 1 1"), [Move(at(1.0, 1.0)), arc, Line(at(0.5, 0.5))]);
        assert_eq!(outline(""), []);
    }
}
