//! Going from one level to another is one camera move, so that the learner never loses their place.

use std::time::Duration;

use super::data::{Rect, Spot, Way};

const NEAR: Duration = Duration::from_millis(430);
const FAR: Duration = Duration::from_millis(560);

/// Where a level stands at one moment of the move.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pose {
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub opacity: f32,
}

pub const REST: Pose = Pose { x: 0.0, y: 0.0, scale: 1.0, opacity: 1.0 };

fn ease(at: f32) -> f32 {
    if at < 0.5 { 4.0 * at.powi(3) } else { 1.0 - (2.0 - 2.0 * at).powi(3) / 2.0 }
}

fn fade(at: f32, from: f32, to: f32) -> f32 {
    ((at - from) / (to - from)).clamp(0.0, 1.0)
}

/// How long the move takes. A jump over several levels gets more time.
pub fn lasts(way: Option<&Way>) -> Duration {
    let steps = way.and_then(|way| way.picture).map_or(0.0, |picture| picture.scale.ln().abs());
    if steps > 3.0 { FAR } else { NEAR }
}

/// Both levels at a moment from 0 to 1: the one that the learner leaves, and the one they come to.
///
/// The outer level grows until the picture of the inner one fills the page, while the inner one grows out of that
/// picture; at every moment they lie exactly on top of each other. Each step multiplies the scale by the same amount,
/// which is what the eye reads as a steady zoom. `scrolled` is how far the page's own scrolling jumped.
pub fn poses(way: Option<&Way>, at: f32, scrolled: f32) -> [Pose; 2] {
    let Some((way, Spot { x, y, scale })) =
        way.and_then(|way| Some((way, way.picture?))).filter(|(_, at)| at.scale > 0.0)
    else {
        // They have nothing in common, so one gives way to the other.
        return [Pose { y: scrolled, opacity: 1.0 - at, ..REST }, Pose { opacity: at, ..REST }];
    };
    let done = ease(at);
    let near = if way.is_inward { done } else { 1.0 - done };
    let most = 1.0 / scale;
    // 0 while the outer level is at rest, 1 when the inner one is.
    let open = if most > 1.001 { (most.powf(near) - 1.0) / (most - 1.0) } else { near };
    let left = scrolled * (1.0 - done);
    let outer = Pose {
        x: -x * most * open,
        y: left - y * most * open,
        scale: 1.0 + (most - 1.0) * open,
        opacity: if way.is_alone && !way.is_inward { fade(done, 0.0, 0.25) } else { 1.0 - fade(near, 0.4, 0.92) },
    };
    let inner = if way.is_alone {
        Pose { x: 0.0, y: left, scale: 1.0, opacity: fade(near, 0.35, 0.85) }
    } else {
        Pose {
            x: x * (1.0 - open),
            y: left + y * (1.0 - open),
            scale: scale + (1.0 - scale) * open,
            opacity: fade(near, 0.08, 0.6),
        }
    };
    if way.is_inward { [outer, inner] } else { [inner, outer] }
}

/// The box that an arrow key leads to: the closest one in that direction, preferring the ones straight ahead. Home and
/// End lead to the first and the last. The boxes come in the order in which they are read.
pub fn box_towards<'a>(boxes: &[(&'a str, Rect)], from: &str, key: &str) -> Option<&'a str> {
    let (across, down) = match key {
        "home" => return boxes.first().map(|(id, _)| *id),
        "end" => return boxes.last().map(|(id, _)| *id),
        "left" => (-1.0, 0.0),
        "right" => (1.0, 0.0),
        "up" => (0.0, -1.0),
        "down" => (0.0, 1.0),
        _ => return None,
    };
    let middle = |one: &Rect| (one.x + one.width / 2.0, one.y + one.height / 2.0);
    let start = boxes.iter().find(|(id, _)| *id == from)?.1;
    let here = middle(&start);
    let mut best: Option<(&str, f32)> = None;
    for (id, place) in boxes.iter().filter(|(id, _)| *id != from) {
        let there = middle(place);
        let (right, below) = (there.0 - here.0, there.1 - here.1);
        let ahead: f32 = right * across + below * down;
        let aside = (right * down).abs() + (below * across).abs();
        if ahead < 4.0 || (down == 0.0 && aside > start.height / 2.0) {
            continue;
        }
        let cost = ahead + aside * 2.0;
        if best.is_none_or(|(_, least)| cost < least) {
            best = Some((id, cost));
        }
    }
    best.map(|(id, _)| id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn way(is_inward: bool, is_alone: bool) -> Way {
        Way { is_inward, picture: Some(Spot { x: 600.0, y: 40.0, scale: 0.25 }), is_alone, through: String::new() }
    }

    /// The inner level lies where the outer one draws it.
    #[test]
    fn both_levels_lie_on_top_of_each_other() {
        for is_inward in [true, false] {
            for step in 0..=24 {
                let [leaving, coming] = poses(Some(&way(is_inward, false)), step as f32 / 24.0, 0.0);
                let (outer, inner) = if is_inward { (leaving, coming) } else { (coming, leaving) };
                let drawn = [outer.x + 600.0 * outer.scale, outer.y + 40.0 * outer.scale, 0.25 * outer.scale];
                for (drawn, is) in drawn.into_iter().zip([inner.x, inner.y, inner.scale]) {
                    assert!((drawn - is).abs() < 0.01, "{drawn} is not {is} at step {step}");
                }
            }
        }
    }

    #[test]
    fn a_move_begins_and_ends_at_rest() {
        for way in
            [Some(way(true, false)), Some(way(false, false)), Some(way(true, true)), Some(way(false, true)), None]
        {
            let [leaving, _] = poses(way.as_ref(), 0.0, 0.0);
            let [_, coming] = poses(way.as_ref(), 1.0, 30.0);
            let is_file = way.as_ref().is_some_and(|way| way.is_alone && !way.is_inward);
            assert_eq!(Pose { opacity: 1.0, ..leaving }, REST);
            assert!(leaving.opacity == 1.0 || is_file);
            assert!((coming.x.abs() + coming.y.abs() + (coming.scale - 1.0).abs()) < 0.001 && coming.opacity == 1.0);
        }
        assert_eq!(lasts(Some(&way(true, false))), NEAR);
        assert_eq!(poses(None, 0.25, 8.0)[0], Pose { y: 8.0, opacity: 0.75, ..REST });
    }

    #[test]
    fn arrow_keys_go_to_the_box_ahead() {
        let place = |x, y| Rect { x, y, width: 100.0, height: 60.0 };
        let boxes =
            [("a", place(0.0, 0.0)), ("b", place(120.0, 0.0)), ("c", place(60.0, 100.0)), ("d", place(190.0, 100.0))];
        let go = |from, key| box_towards(&boxes, from, key);
        assert_eq!(go("a", "right"), Some("b"));
        assert_eq!(go("a", "down"), Some("c"));
        assert_eq!(go("d", "left"), Some("c"));
        assert_eq!(go("b", "right"), None);
        assert_eq!(go("a", "up"), None);
        assert_eq!((go("b", "home"), go("b", "end"), go("b", "x")), (Some("a"), Some("d"), None));
    }
}
