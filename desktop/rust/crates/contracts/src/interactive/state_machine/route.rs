//! The ways of the arrows between the states, and where the events stand on them.

use super::{Arrow, Canvas, MachineRun};
use crate::document::chart::{Area, Point, Size};

/// The way of an arrow: a curve, with the two points that pull at it between its ends.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Route {
    pub curve: [Point; 4],
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Left,
    Right,
    /// In a narrow picture there is only room beside a state.
    Beside,
}

impl Route {
    fn new(curve: [[f32; 2]; 4]) -> Self {
        Self { curve: curve.map(|[x, y]| Point { x, y }) }
    }

    /// A point of the curve, from 0 at its start to 1 at its end.
    pub fn at(&self, share: f32) -> Point {
        let rest = 1.0 - share;
        let parts = [rest.powi(3), 3.0 * rest * rest * share, 3.0 * rest * share * share, share.powi(3)];
        let sum = |of: fn(&Point) -> f32| parts.iter().zip(&self.curve).map(|(part, point)| part * of(point)).sum();
        Point { x: sum(|point| point.x), y: sum(|point| point.y) }
    }

    /// How far a spot is from the curve.
    pub fn distance(&self, spot: Point) -> f32 {
        let steps = 24;
        let points: Vec<_> = (0..=steps).map(|step| self.at(step as f32 / steps as f32)).collect();
        points.windows(2).map(|pair| from_line(spot, pair[0], pair[1])).fold(f32::INFINITY, f32::min)
    }
}

fn from_line(spot: Point, start: Point, end: Point) -> f32 {
    let (x, y) = (end.x - start.x, end.y - start.y);
    let along = ((spot.x - start.x) * x + (spot.y - start.y) * y) / (x * x + y * y).max(f32::MIN_POSITIVE);
    let along = along.clamp(0.0, 1.0);
    (start.x + along * x - spot.x).hypot(start.y + along * y - spot.y)
}

fn is_in(spot: Point, area: &Area) -> bool {
    spot.x > area.x && spot.x < area.x + area.width && spot.y > area.y && spot.y < area.y + area.height
}

/// How much of two areas is the same.
fn shared(one: &Area, two: &Area) -> f32 {
    let along = |start: f32, length: f32, other: f32, other_length: f32| {
        ((start + length).min(other + other_length) - start.max(other)).max(0.0)
    };
    along(one.x, one.width, two.x, two.width) * along(one.y, one.height, two.y, two.height)
}

impl Canvas {
    /// The area of a state with some room around it.
    pub fn around(&self, state: usize, room: f32) -> Area {
        let (Point { x, y }, Size { width, height }) = (self.states[state], self.state);
        Area {
            x: x - width / 2.0 - room,
            y: y - height / 2.0 - room,
            width: width + 2.0 * room,
            height: height + 2.0 * room,
        }
    }

    /// The ways of these arrows. Each of them goes around the other states, and away from the others where it can.
    pub fn routes(&self, arrows: &[Arrow]) -> Vec<Route> {
        let mut order: Vec<_> = (0..arrows.len()).collect();
        // A loop has only one place, so the others make way for it.
        order.sort_by_key(|place| arrows[*place].from != arrows[*place].to);
        let mut routes = vec![Route::default(); arrows.len()];
        let mut others = vec![];
        for place in order {
            let Arrow { from, to, .. } = arrows[place];
            let has_way_back = arrows.iter().any(|other| (other.from, other.to) == (to, from));
            let route =
                if from == to { self.looped(from, arrows) } else { self.between(from, to, has_way_back, &others) };
            others.extend((1..12).map(|step| route.at(step as f32 / 12.0)));
            routes[place] = route;
        }
        routes
    }

    /// A loop stands on the part of a state that the other arrows leave free.
    fn side(&self, state: usize, arrows: &[Arrow]) -> Side {
        let here = self.states[state];
        let is_beside =
            |(other, place): (usize, &Point)| other != state && (place.y - here.y).abs() < self.state.height;
        if self.is_narrow && !self.states.iter().enumerate().any(is_beside) {
            return Side::Beside;
        }
        let lean = arrows.iter().filter(|arrow| arrow.from != arrow.to).filter_map(|arrow| {
            let other = if arrow.from == state { arrow.to } else { (arrow.to == state).then_some(arrow.from)? };
            let way = self.states[other].x - here.x;
            Some(if way == 0.0 { 0.0 } else { way.signum() })
        });
        if lean.sum::<f32>() > 0.0 { Side::Left } else { Side::Right }
    }

    /// Where the middle of a loop is, for whoever wants to draw one.
    pub fn loop_spot(&self, state: usize, arrows: &[Arrow]) -> Point {
        let (Point { x, y }, Size { width, height }) = (self.states[state], self.state);
        match self.side(state, arrows) {
            Side::Beside => Point { x: x + width / 2.0 + 34.0, y },
            Side::Right => Point { x: x + width * 0.2, y: y - height / 2.0 - 34.0 },
            Side::Left => Point { x: x - width * 0.2, y: y - height / 2.0 - 34.0 },
        }
    }

    fn looped(&self, state: usize, arrows: &[Arrow]) -> Route {
        let (Point { x, y }, Size { width, height }) = (self.states[state], self.state);
        let (right, top) = (x + width / 2.0, y - height / 2.0);
        let above = |start: f32, pull: f32, back: f32, end: f32| {
            Route::new([
                [x + width * start, top - 1.0],
                [x + width * pull, top - 44.0],
                [x + width * back, top - 44.0],
                [x + width * end, top - 3.0],
            ])
        };
        match self.side(state, arrows) {
            Side::Left => above(-0.34, -0.48, 0.06, -0.06),
            Side::Right => above(0.06, -0.06, 0.48, 0.34),
            Side::Beside => Route::new([
                [right + 1.0, y - height * 0.3],
                [right + 44.0, y - height * 0.55],
                [right + 44.0, y + height * 0.55],
                [right + 3.0, y + height * 0.3],
            ]),
        }
    }

    /// Of several bends, the one that crosses the least.
    fn between(&self, from: usize, to: usize, has_way_back: bool, others: &[Point]) -> Route {
        let (start, end) = (self.states[from], self.states[to]);
        let (x, y) = (end.x - start.x, end.y - start.y);
        let length = x.hypot(y).max(1.0);
        let in_the_way: Vec<_> = (0..self.states.len())
            .filter(|state| ![from, to].contains(state))
            .map(|state| self.around(state, 6.0))
            .collect();
        let bends: &[f32] =
            if has_way_back { &[0.3, 0.42, 0.56, 0.7] } else { &[0.0, 0.2, -0.2, 0.34, -0.34, 0.5, -0.5, 0.7, -0.7] };
        let mut best: Option<(Route, f32)> = None;
        for &bend in bends {
            let side = if bend == 0.0 { 0.0 } else { bend.signum() * (bend.abs() * length).min(130.0) / 0.75 };
            let pull = |share: f32| Point {
                x: start.x + x * share - y / length * side,
                y: start.y + y * share + x / length * side,
            };
            let pulls = [pull(0.3), pull(0.7)];
            let ends = [self.leave(start, pulls[0], 2.0), self.leave(end, pulls[1], 4.0)];
            let route = Route { curve: [ends[0], pulls[0], pulls[1], ends[1]] };
            let cost = bend.abs() * 40.0 + self.trouble(&route, &in_the_way, others);
            if best.is_none_or(|(_, least)| cost < least) {
                best = Some((route, cost));
            }
            if cost < 1.0 {
                break;
            }
        }
        best.map_or_else(Route::default, |(route, _)| route)
    }

    /// Where a line from the middle of a state to a point leaves it.
    fn leave(&self, middle: Point, toward: Point, room: f32) -> Point {
        let (x, y) = (toward.x - middle.x, toward.y - middle.y);
        let share = |half: f32, way: f32| if way == 0.0 { f32::INFINITY } else { half / way.abs() };
        let share = share(self.state.width / 2.0 + room, x).min(share(self.state.height / 2.0 + room, y));
        Point { x: middle.x + x * share, y: middle.y + y * share }
    }

    /// How much a way crosses states, the edges and other arrows.
    fn trouble(&self, route: &Route, in_the_way: &[Area], others: &[Point]) -> f32 {
        let of = |step: usize| {
            let spot = route.at(step as f32 / 16.0);
            let states = in_the_way.iter().filter(|area| is_in(spot, area)).count();
            let is_outside = spot.y < self.top + 4.0
                || spot.y > self.size.height - 6.0
                || spot.x < 4.0
                || spot.x > self.size.width - 4.0;
            let is_close = |other: &&Point| (spot.x - other.x).abs() < 10.0 && (spot.y - other.y).abs() < 10.0;
            let near = others.iter().filter(is_close).count();
            400.0 * states as f32 + if is_outside { 300.0 } else { 0.0 } + 25.0 * near as f32
        };
        (1..16).map(of).sum()
    }

    /// For each arrow where its events stand: on it when there is room, and else beside it.
    pub fn labels(&self, run: &MachineRun, arrows: &[Arrow], routes: &[Route]) -> Vec<Vec<Area>> {
        let states = &run.machine().states;
        let mut taken: Vec<_> = (0..states.len()).map(|state| self.around(state, 3.0)).collect();
        // The kind of a state stands above its corner.
        for (state, _) in states.iter().enumerate().filter(|(_, state)| state.kind.is_some()) {
            let Area { x, y, .. } = self.around(state, 0.0);
            taken.push(Area { x, y: y - 17.0, width: 46.0, height: 14.0 });
        }
        let mut labels = vec![];
        for (arrow, route) in arrows.iter().zip(routes) {
            let events = arrow.transitions.iter().map(|place| self.event(run.transitions()[*place].event));
            let events: Vec<_> = events.collect();
            let gap = 4.0;
            let width = events.iter().map(|event| event.width + gap).sum::<f32>() - gap;
            let area = self.beside(route, arrow.from == arrow.to, Size { width, ..events[0] }, &taken);
            taken.push(Area { x: area.x - 3.0, y: area.y - 3.0, width: area.width + 6.0, height: area.height + 6.0 });
            let mut x = area.x;
            let place = |event: Size| {
                let place = Area { x, y: area.y, width: event.width, height: event.height };
                x += event.width + gap;
                place
            };
            labels.push(events.into_iter().map(place).collect());
        }
        labels
    }

    fn beside(&self, route: &Route, is_loop: bool, size: Size, taken: &[Area]) -> Area {
        let Size { width, height } = size;
        let aside = height / 2.0 + 5.0;
        let (sides, shares): (&[f32], &[f32]) = if is_loop {
            (&[0.0], &[0.5, 0.42, 0.58])
        } else {
            (&[0.0, -aside, aside], &[0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73])
        };
        let mut best: Option<(Area, f32)> = None;
        for (&side, &share) in sides.iter().flat_map(|side| shares.iter().map(move |share| (side, share))) {
            let (here, next) = (route.at(share), route.at((share + 0.02).min(1.0)));
            let (x, y) = (next.x - here.x, next.y - here.y);
            let length = x.hypot(y).max(0.001);
            let middle = Point { x: here.x - y / length * side, y: here.y + x / length * side };
            let area = Area { x: middle.x - width / 2.0, y: middle.y - height / 2.0, width, height };
            let outside = (2.0 - area.x).max(0.0) + (area.x + width - self.size.width + 2.0).max(0.0);
            let cost = taken.iter().map(|other| shared(&area, other)).sum::<f32>()
                + outside * 40.0
                + (share - 0.5).abs() * 30.0
                + if side == 0.0 { 0.0 } else { 40.0 };
            if best.is_none_or(|(_, least)| cost < least) {
                best = Some((area, cost));
            }
            if cost < 6.0 {
                break;
            }
        }
        let area = best.map_or_else(Area::default, |(area, _)| area);
        Area { x: area.x.min(self.size.width - width - 2.0).max(2.0), ..area }
    }
}
