//! The text of a paper as one long column: its paragraphs, and a place to stop where a section ends.

use std::{collections::HashMap, rc::Rc};

use crate::{paper::Paper, set::Set};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Row {
    Block {
        page: usize,
        block: usize,
    },
    /// The end of a section.
    End(usize),
    /// Room below the last line, so that it can be read in the middle of the window.
    Foot,
}

pub(crate) struct Rows {
    rows: Vec<Row>,
    sets: Vec<Option<Rc<Set>>>,
    places: HashMap<(usize, usize), usize>,
}

impl Rows {
    pub(crate) fn new(paper: &Paper) -> Self {
        let mut rows = Vec::new();
        for page in &paper.pages {
            for block in 0..page.blocks.len() {
                let begins = |section: &&crate::paper::Section| (section.page, section.block) == (page.number, block);
                let ends = paper.sections.iter().skip(1).filter(begins).count();
                if ends > 0 {
                    let first = paper.sections.iter().skip(1).position(|section| begins(&section)).unwrap_or(0);
                    rows.extend((first..first + ends).map(Row::End));
                }
                rows.push(Row::Block { page: page.number, block });
            }
        }
        rows.extend(paper.sections.len().checked_sub(1).map(Row::End));
        rows.push(Row::Foot);
        let set = |row: &Row| match row {
            Row::Block { page, block } => {
                let block = paper.block(*page, *block)?;
                (!block.kind.is_drawn()).then(|| Rc::new(Set::new(block)))
            }
            _ => None,
        };
        let sets = rows.iter().map(set).collect();
        let place = |(at, row): (usize, &Row)| match row {
            Row::Block { page, block } => Some(((*page, *block), at)),
            _ => None,
        };
        let places = rows.iter().enumerate().filter_map(place).collect();
        Self { rows, sets, places }
    }

    pub(crate) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(crate) fn get(&self, at: usize) -> Option<Row> {
        self.rows.get(at).copied()
    }

    /// The words of a row, when it has any.
    pub(crate) fn set(&self, at: usize) -> Option<&Rc<Set>> {
        self.sets.get(at)?.as_ref()
    }

    /// The row of a place in the paper, or the nearest one before it on a page without text.
    pub(crate) fn of(&self, page: usize, block: usize) -> usize {
        self.places.get(&(page, block)).copied().unwrap_or_else(|| {
            let before = self.places.iter().filter(|(place, _)| **place <= (page, block));
            before.map(|(_, at)| *at).max().unwrap_or(0)
        })
    }

    /// The page and the block of a row. The end of a section belongs to what is above it.
    pub(crate) fn place(&self, at: usize) -> Option<(usize, usize)> {
        let above = self.rows.get(..=at.min(self.rows.len().checked_sub(1)?))?;
        above.iter().rev().find_map(|row| match row {
            Row::Block { page, block } => Some((*page, *block)),
            _ => None,
        })
    }

    /// The next paragraph in this direction.
    pub(crate) fn beside(&self, at: usize, is_down: bool) -> Option<usize> {
        let is_block = |at: &usize| matches!(self.rows[*at], Row::Block { .. });
        if is_down { (at + 1..self.rows.len()).find(is_block) } else { (0..at).rev().find(is_block) }
    }

    /// The rows from one to the other that have words and are printed on the same page as the first.
    pub(crate) fn between(&self, from: usize, to: usize) -> impl Iterator<Item = usize> {
        let page = self.place(from).map(|(page, _)| page);
        (from.min(to)..=from.max(to))
            .filter(move |at| self.set(*at).is_some() && self.place(*at).map(|(page, _)| page) == page)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn paper() -> Paper {
        let block = |kind: &str| json!({ "kind": kind, "text": "words", "box": [0, 0, 1, 1] });
        let page = |number, kinds: &[&str]| json!({ "number": number, "width": 1, "height": 1, "blocks": kinds.iter().map(|kind| block(kind)).collect::<Vec<_>>() });
        let section =
            |id: &str, page, at| json!({ "id": id, "name": id, "title": id, "page": page, "block": at, "words": 1 });
        serde_json::from_value(json!({
            "key": "a", "keys": ["a"], "path": "a", "file": "/a", "title": "A", "opening": "", "rest": "", "minutes": 1,
            "sections": [section("one", 1, 0), section("two", 1, 2), section("three", 2, 0)],
            "pages": [page(1, &["title", "paragraph", "heading", "figure"]), page(2, &["heading", "paragraph"])],
        }))
        .expect("this is a paper")
    }

    #[test]
    fn a_section_ends_before_the_next_begins() {
        let rows = Rows::new(&paper());
        let shown: Vec<_> = (0..rows.len()).filter_map(|at| rows.get(at)).collect();
        let block = |page, block| Row::Block { page, block };
        let expected = [
            block(1, 0),
            block(1, 1),
            Row::End(0),
            block(1, 2),
            block(1, 3),
            Row::End(1),
            block(2, 0),
            block(2, 1),
            Row::End(2),
            Row::Foot,
        ];
        assert_eq!(shown, expected);
        assert_eq!((rows.of(2, 1), rows.place(5), rows.of(1, 9)), (7, Some((1, 3)), 4));
        assert_eq!((rows.beside(1, true), rows.beside(6, false), rows.beside(0, false)), (Some(3), Some(4), None));
    }

    #[test]
    fn a_passage_stays_on_its_page_and_has_words() {
        let rows = Rows::new(&paper());
        assert_eq!(rows.between(1, 7).collect::<Vec<_>>(), [1, 3]);
        assert_eq!(rows.between(7, 3).collect::<Vec<_>>(), [6, 7]);
    }
}
