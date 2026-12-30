//! A board while a learner works on it.

use std::{iter, mem, sync::Arc};

use super::{Layout, SortBoard};
use crate::text::mixed;

/// How many moves can be taken back.
const MOST_STEPS: usize = 31;

/// Items, zones and steps go by their places in [`SortBoard`].
#[derive(Debug, Clone, PartialEq)]
pub struct SortRun {
    pub(super) board: Arc<SortBoard>,
    pub(super) now: Placed,
    before: Vec<Placed>,
    /// The order in which the items wait.
    order: Vec<usize>,
    /// Which items were right at the last check. They stay.
    locked: Vec<bool>,
    pub(super) checks: Vec<Vec<Found>>,
    pub(super) is_checked: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Placed {
    pub zones: Vec<Vec<usize>>,
    pub unsure: Vec<usize>,
}

/// Where an item lies, or can be put.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// With the items that still wait.
    Tray,
    Zone {
        zone: usize,
        /// The place among the others in the zone. They make room.
        at: usize,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Right,
    Wrong,
    /// Right, but the learner was not sure.
    Lucky,
    /// Wrong, and the learner was not sure.
    Doubted,
}

/// What a check found out about an item.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Found {
    pub verdict: Verdict,
    pub zone: usize,
    /// The step before it on the track, and the one that should be there. Nothing stands for the start.
    pub after: Option<usize>,
    pub fits_after: Option<usize>,
}

/// An item to look at again, and why.
#[derive(Debug, Clone, PartialEq)]
pub struct Miss {
    pub item: usize,
    pub verdict: Verdict,
    pub words: String,
}

impl Verdict {
    pub fn is_right(self) -> bool {
        matches!(self, Self::Right | Self::Lucky)
    }

    /// What stands beside the name of an item that the learner was not sure about.
    pub fn remark(self) -> Option<&'static str> {
        match self {
            Self::Lucky => Some("right, but unsure"),
            Self::Doubted => Some("unsure, and missed"),
            _ => None,
        }
    }
}

impl Placed {
    fn place(&self, item: usize) -> Place {
        let mut zones = self.zones.iter().enumerate();
        let found = zones.find_map(|(zone, items)| Some((zone, items.iter().position(|other| *other == item)?)));
        found.map_or(Place::Tray, |(zone, at)| Place::Zone { zone, at })
    }

    fn count(&self) -> usize {
        self.zones.iter().map(Vec::len).sum()
    }
}

impl SortRun {
    pub fn new(board: Arc<SortBoard>) -> Self {
        Self {
            now: Placed { zones: vec![vec![]; board.zones.len()], unsure: vec![] },
            before: vec![],
            order: board.order.clone(),
            locked: vec![false; board.items.len()],
            checks: vec![],
            is_checked: false,
            board,
        }
    }

    pub fn board(&self) -> &SortBoard {
        &self.board
    }

    /// The items that wait, in the order in which they lie in the tray.
    pub fn waiting(&self) -> Vec<usize> {
        self.order.iter().copied().filter(|item| self.place(*item) == Place::Tray).collect()
    }

    /// The items to place in this round, wherever they are now. After a check there are none until the next try.
    pub fn in_round(&self) -> &[usize] {
        if self.is_checked { &[] } else { &self.order }
    }

    /// The items in a zone, in their order.
    pub fn zone(&self, zone: usize) -> &[usize] {
        &self.now.zones[zone]
    }

    pub fn place(&self, item: usize) -> Place {
        self.now.place(item)
    }

    pub fn is_unsure(&self, item: usize) -> bool {
        self.now.unsure.contains(&item)
    }

    /// Whether an item was right at an earlier check and stays where it is.
    pub fn is_locked(&self, item: usize) -> bool {
        self.locked[item]
    }

    pub fn can_move(&self, item: usize) -> bool {
        !self.is_checked && !self.is_locked(item)
    }

    /// Whether the learner may read the name of an item, or has to know it by its drawing.
    pub fn shows_name(&self, item: usize) -> bool {
        self.is_checked || !self.board.hides_names || self.board.items[item].art.is_none()
    }

    /// The name of an item for a screen reader: `drawing 3` while the learner may not read it.
    pub fn name(&self, item: usize) -> String {
        if self.shows_name(item) {
            return self.board.items[item].label.clone();
        }
        let number = self.board.order.iter().position(|other| *other == item).map_or(0, |place| place + 1);
        format!("drawing {number}")
    }

    /// Everywhere an item can be put now.
    pub fn places(&self, item: usize) -> Vec<Place> {
        if !self.can_move(item) {
            return vec![];
        }
        let is_picture = matches!(self.board.layout, Layout::Picture { .. });
        let in_zone = |(zone, items): (usize, &Vec<usize>)| {
            let others: Vec<_> = items.iter().filter(|other| **other != item).collect();
            let room = match others[..] {
                [other] if is_picture && self.locked[*other] => 0,
                _ if is_picture => 1,
                _ => others.len() + 1,
            };
            (0..room).map(move |at| Place::Zone { zone, at })
        };
        iter::once(Place::Tray).chain(self.now.zones.iter().enumerate().flat_map(in_zone)).collect()
    }

    /// Puts an item somewhere else. On a picture, a name that goes to a taken
    /// spot changes places with the one that was there.
    pub fn put(&mut self, item: usize, place: Place) -> Option<String> {
        let from = self.place(item);
        if from == place || !self.places(item).contains(&place) {
            return None;
        }
        let mut next = self.now.clone();
        for zone in &mut next.zones {
            zone.retain(|other| *other != item);
        }
        if let Place::Zone { zone, at } = place {
            if matches!(self.board.layout, Layout::Picture { .. }) {
                let other = next.zones[zone].pop();
                if let Place::Zone { zone: from, .. } = from {
                    next.zones[from].extend(other);
                }
            }
            next.zones[zone].insert(at, item);
        }
        let placed = next.zones.concat();
        next.unsure.retain(|item| placed.contains(item));
        self.change(next);
        let place = match (place, &self.board.layout) {
            (Place::Tray, _) => "back in the tray".to_owned(),
            (Place::Zone { at, .. }, Layout::Line { .. }) => format!("at step {}", at + 1),
            (Place::Zone { at, .. }, Layout::Loop { .. }) => format!("at station {}", at + 1),
            (Place::Zone { zone, .. }, _) => self.board.at(zone),
        };
        Some(format!("{} {place}. {}.", self.name(item), self.progress()))
    }

    /// Marks an item as a guess, or takes the mark away.
    pub fn doubt(&mut self, item: usize) -> Option<String> {
        if !self.can_move(item) || self.place(item) == Place::Tray {
            return None;
        }
        let mut next = self.now.clone();
        let is_marked = if self.is_unsure(item) {
            next.unsure.retain(|other| *other != item);
            "no longer marked unsure"
        } else {
            next.unsure.push(item);
            "marked unsure"
        };
        self.change(next);
        Some(format!("{} {is_marked}.", self.name(item)))
    }

    fn change(&mut self, next: Placed) {
        if self.before.len() == MOST_STEPS {
            self.before.remove(0);
        }
        self.before.push(mem::replace(&mut self.now, next));
    }

    pub fn can_undo(&self) -> bool {
        !self.before.is_empty()
    }

    pub fn undo(&mut self) -> Option<String> {
        self.now = self.before.pop()?;
        Some(format!("Undone. {}.", self.progress()))
    }

    pub fn can_check(&self) -> bool {
        !self.is_checked && self.now.count() == self.board.items.len()
    }

    /// Looks at every item. Until the learner tries again, nothing can be moved.
    pub fn check(&mut self) -> Option<String> {
        if !self.can_check() {
            return None;
        }
        let found: Vec<_> = self.found().into_iter().flatten().collect();
        let count = found.len();
        let right = found.iter().filter(|found| found.verdict.is_right()).count();
        let lucky = found.iter().filter(|found| found.verdict == Verdict::Lucky).count();
        self.checks.push(found);
        self.is_checked = true;
        self.before.clear();
        let lucky = if lucky > 0 { format!(", {lucky} of them marked unsure") } else { String::new() };
        let more = if right < count { " Each miss is explained below." } else { "" };
        Some(format!("{right} of {count} right{lucky}.{more}"))
    }

    pub fn is_checked(&self) -> bool {
        self.is_checked
    }

    fn last_check(&self) -> &[Found] {
        self.checks.last().filter(|_| self.is_checked).map_or(&[], Vec::as_slice)
    }

    /// What the check says about an item.
    pub fn verdict(&self, item: usize) -> Option<Verdict> {
        self.last_check().get(item).map(|found| found.verdict)
    }

    /// Everything that was wrong at the check, or right by luck.
    pub fn misses(&self) -> Vec<Miss> {
        let found = self.last_check().iter().enumerate();
        let misses = found.filter(|(_, found)| found.verdict != Verdict::Right);
        misses.map(|(item, found)| Miss { item, verdict: found.verdict, words: self.board.why(item, found) }).collect()
    }

    /// Puts the misses back in the tray. The rest stays where it is.
    pub fn retry(&mut self) -> Option<String> {
        let mut again: Vec<_> = self.misses().iter().map(|miss| miss.item).collect();
        if again.is_empty() {
            return None;
        }
        for zone in &mut self.now.zones {
            zone.retain(|item| !again.contains(item));
        }
        self.now.unsure.clear();
        self.locked = (0..self.locked.len()).map(|item| !again.contains(&item)).collect();
        let round = self.checks.len();
        again.sort_by_key(|item| mixed(&format!("retry{round}{}", self.board.items[*item].id)));
        self.is_checked = false;
        let said = format!("{} back in the tray. The ones you got right stay put.", again.len());
        self.order = again;
        Some(said)
    }

    /// Whether there is anything to clear.
    pub fn has_begun(&self) -> bool {
        self.now.count() > 0 || !self.checks.is_empty()
    }

    pub fn restart(&mut self) -> Option<String> {
        if !self.has_begun() {
            return None;
        }
        *self = Self::new(self.board.clone());
        Some("Board cleared.".to_owned())
    }

    fn progress(&self) -> String {
        format!("{} of {} placed", self.now.count(), self.board.items.len())
    }

    /// How far the learner is: `3 of 5 placed`, `4 of 5 right · try 2`.
    pub fn count(&self) -> String {
        let right = self.last_check().iter().filter(|found| found.verdict.is_right()).count();
        let count =
            if self.is_checked { format!("{right} of {} right", self.board.items.len()) } else { self.progress() };
        match self.round() {
            1 => count,
            round => format!("{count} · try {round}"),
        }
    }

    fn round(&self) -> usize {
        self.checks.len() + usize::from(!self.is_checked)
    }

    /// What to do next.
    pub fn hint(&self) -> String {
        let has_art = self.board.items.iter().any(|item| item.art.is_some());
        let step = if has_art { "drawing" } else { "step" };
        let left = self.locked.iter().filter(|is_locked| !**is_locked).count();
        match &self.board.layout {
            _ if self.is_checked && self.misses().is_empty() => {
                "All right. Share it with Keating, or start over.".to_owned()
            }
            _ if self.is_checked => "Read why below, then retry just those.".to_owned(),
            _ if left < self.locked.len() => {
                format!("Try {}: place the {left} that went back. The rest are locked in.", self.round())
            }
            Layout::Line { .. } => format!("Drag each {step} onto the track in order; the others make room."),
            Layout::Loop { .. } => format!("Drag each {step} onto the loop in order; the others make room."),
            Layout::Groups => "Drag each example into the group it belongs to.".to_owned(),
            Layout::Picture { .. } => "Drag each name onto its numbered spot on the diagram.".to_owned(),
        }
    }

    /// What stands over the items that wait.
    pub fn tray_title(&self) -> &'static str {
        match &self.board.layout {
            Layout::Groups => "Examples to sort",
            Layout::Picture { .. } => "Labels to place",
            _ if self.board.items.iter().any(|item| item.art.is_some()) => "Drawings to place",
            _ => "Steps to place",
        }
    }

    /// The name of the button that checks.
    pub fn check_label(&self) -> String {
        match self.board.items.len() - self.now.count() {
            0 => "Check my answers".to_owned(),
            left => format!("Check · {left} to place"),
        }
    }

    /// The name of the button that tries the misses again, when there are any.
    pub fn retry_label(&self) -> Option<String> {
        let misses = self.misses();
        let lucky = misses.iter().filter(|miss| miss.verdict == Verdict::Lucky).count();
        let which = match lucky {
            _ if misses.is_empty() => return None,
            0 => "missed",
            lucky if lucky == misses.len() => "wasn’t sure of",
            _ => "missed or wasn’t sure of",
        };
        let count = if misses.len() == 1 { "one".to_owned() } else { misses.len().to_string() };
        Some(format!("Retry the {count} I {which}"))
    }

    /// How every item lies that has been placed.
    pub(super) fn found(&self) -> Vec<Option<Found>> {
        let (board, count) = (&*self.board, self.board.items.len());
        let track = if board.is_process() { self.zone(0) } else { &[] };
        let in_order = self.in_order(track);
        let found = |item: usize| {
            let Place::Zone { zone, at } = self.place(item) else { return None };
            let is_right = if board.is_process() { in_order.contains(&item) } else { zone == board.items[item].zone };
            let verdict = match (is_right, self.is_unsure(item)) {
                (true, false) => Verdict::Right,
                (true, true) => Verdict::Lucky,
                (false, false) => Verdict::Wrong,
                (false, true) => Verdict::Doubted,
            };
            // Inside a loop the last step stands before the first.
            let (after, fits_after) = if board.is_loop() {
                (Some(track[(at + track.len() - 1) % track.len()]), Some((item + count - 1) % count))
            } else {
                (at.checked_sub(1).and_then(|before| track.get(before).copied()), item.checked_sub(1))
            };
            Some(Found { verdict, zone, after, fits_after })
        };
        (0..count).map(found).collect()
    }

    /// The steps on the track that stand in the right order already. What was right
    /// at an earlier check counts for more, so that it is not doubted again. A loop
    /// may begin anywhere.
    fn in_order(&self, track: &[usize]) -> Vec<usize> {
        let weight = |step: usize| if self.is_locked(step) { 100 } else { 1 };
        let turns = if self.board.is_loop() { track.len() } else { 1 };
        let turned = |turn: usize| heaviest_run(&[&track[turn..], &track[..turn]].concat(), weight);
        (0..turns).map(turned).reduce(heavier).unwrap_or_default().1
    }
}

type Run = (u32, Vec<usize>);

/// Of two that weigh the same, the first.
fn heavier(first: Run, second: Run) -> Run {
    if second.0 > first.0 { second } else { first }
}

/// The steps that can stay when all others are taken away and the rest is in order.
fn heaviest_run(track: &[usize], weight: impl Fn(usize) -> u32) -> Run {
    // For each step so far the best run that ends with it.
    let mut runs: Vec<Run> = vec![];
    for step in track {
        let longer = |(sum, run): &Run| {
            let is_later = run.last().is_some_and(|last| last < step);
            is_later.then(|| (sum + weight(*step), [&run[..], &[*step]].concat()))
        };
        let alone = (weight(*step), vec![*step]);
        runs.push(runs.iter().filter_map(longer).fold(alone, heavier));
    }
    runs.into_iter().reduce(heavier).unwrap_or_default()
}
