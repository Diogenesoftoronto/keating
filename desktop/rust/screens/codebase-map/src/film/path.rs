//! The paths of a film.

use keating_activities::drawing::{Step, outline};
use serde::{Deserialize, Deserializer};

use super::data::Shape;

pub fn read<'de, D: Deserializer<'de>>(from: D) -> Result<Shape, D::Error> {
    Ok(shape(&String::deserialize(from)?))
}

/// Rows of code from afar are many small blocks in one path. They are found here once.
pub fn shape(commands: &str) -> Shape {
    let steps = outline(commands);
    let block = |four: &[Step]| match four {
        [Step::Move(corner), Step::Line(across), Step::Line(down), Step::Line(back), Step::Close]
            if corner.y == across.y && across.x == down.x && down.y == back.y && back.x == corner.x =>
        {
            Some([corner.x, corner.y, across.x - corner.x, down.y - corner.y])
        }
        _ => None,
    };
    match steps.chunks(5).map(block).collect::<Option<Vec<_>>>() {
        Some(blocks) if !blocks.is_empty() => Shape::Blocks(blocks),
        _ => Shape::Lines(steps),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_blocks_are_told_from_lines() {
        assert_eq!(
            shape("M0 15h10v7h-10zM12.4 15h5v7h-5z"),
            Shape::Blocks(vec![[0.0, 15.0, 10.0, 7.0], [12.4, 15.0, 5.0, 7.0]])
        );
        assert!(matches!(shape("M0 0C10 0 10 20 20 20"), Shape::Lines(steps) if steps.len() == 2));
        assert!(matches!(shape("M0 .8L8 4L0 7.2z"), Shape::Lines(_)));
    }
}
