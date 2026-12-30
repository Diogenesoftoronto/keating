//! What a board says about a miss, and what a learner shares of their work.

use super::{Idea, Item, Layout, SortBoard, SortRun, Verdict, run::Found};
use crate::{
    document::interactive::Share,
    interactive::{listed, small},
    text::{self, length},
};

const MARKS: [char; 4] = ['.', ';', ':', ','];

impl SortBoard {
    /// `on spot 2`, `in Evidence`.
    pub(super) fn at(&self, zone: usize) -> String {
        let place = if matches!(self.layout, Layout::Picture { .. }) { "on" } else { "in" };
        format!("{place} {}", self.zones[zone].label)
    }

    /// The name of a step, or of what stands before the first one.
    fn step(&self, step: Option<usize>) -> &str {
        match (step, &self.layout) {
            (Some(step), _) => &self.items[step].label,
            (None, Layout::Line { start: Some(start), .. }) => &start.label,
            _ => "the start",
        }
    }

    /// Why an item is not right where it lies, or why it is.
    pub(super) fn why(&self, item: usize, found: &Found) -> String {
        let item = &self.items[item];
        let why = item.wrong.get(&self.zones[found.zone].id).map_or(&item.why, |wrong| &wrong.why);
        if found.verdict == Verdict::Lucky {
            return format!("Right, though you weren’t sure. {}", item.why);
        }
        if self.is_process() {
            let [after, fits_after] = [found.after, found.fits_after].map(|step| self.step(step));
            return format!("You put it after {after}; it comes right after {fits_after}. {why}");
        }
        let belongs = if matches!(self.layout, Layout::Picture { .. }) {
            format!("labels {}", self.zones[item.zone].label)
        } else {
            format!("belongs in {}", self.zones[item.zone].label)
        };
        format!("You put it {}; it {belongs}. {why}", self.at(found.zone))
    }

    /// Where a learner put an item, for the tutor.
    fn placed(&self, found: &Found) -> String {
        if self.is_process() { format!("after {}", self.step(found.after)) } else { self.at(found.zone) }
    }

    /// The wrong idea that a miss shows. The place where the item lies says it better than the item.
    fn idea(&self, item: usize, found: &Found) -> Option<(&str, &Idea)> {
        let item = &self.items[item];
        let of_place = item.wrong.get(&self.zones[found.zone].id).and_then(|wrong| wrong.idea.as_ref());
        let name = of_place.or(item.idea.as_ref())?;
        Some((name, self.ideas.get(name)?))
    }

    /// The names of some items in a sentence.
    fn names(&self, items: &[usize]) -> String {
        listed(&items.iter().map(|item| short(&self.items[*item].label)).collect::<Vec<_>>())
    }

    fn noun(&self) -> &str {
        self.noun.as_deref().unwrap_or(match self.layout {
            Layout::Line { .. } | Layout::Loop { .. } => "steps",
            Layout::Groups => "examples",
            Layout::Picture { .. } => "labels",
        })
    }

    fn heading(&self) -> String {
        let layout = match self.layout {
            Layout::Line { .. } | Layout::Loop { .. } => "sequence",
            Layout::Groups => "bins",
            Layout::Picture { .. } => "label",
        };
        format!("SortBoard · {} · {layout}", self.title)
    }
}

/// A long name as its first words.
fn short(label: &str) -> String {
    if length(label) <= 32 {
        return label.to_owned();
    }
    let label = label.strip_suffix(MARKS).unwrap_or(label);
    let words = text::words(label).take(6).collect::<Vec<_>>().join(" ");
    format!("“{}…”", words.strip_suffix(MARKS).unwrap_or(&words))
}

fn without_point(words: &str) -> &str {
    words.strip_suffix('.').unwrap_or(words)
}

fn one_or(items: &[usize], one: &'static str, more: &'static str) -> &'static str {
    if items.len() == 1 { one } else { more }
}

impl SortRun {
    /// What the learner has done so far, or nothing while they have done nothing.
    pub fn share(&self) -> Option<Share> {
        match self.checks.first() {
            Some(first) => Some(self.result(first)),
            None => self.has_begun().then(|| self.halfway()),
        }
    }

    /// Before the first check.
    fn halfway(&self) -> Share {
        let (board, unsure) = (&*self.board, &self.now.unsure);
        let found = self.found();
        let placed: Vec<_> =
            found.iter().enumerate().filter_map(|(item, found)| Some((item, found.as_ref()?))).collect();
        let (count, all) = (placed.len(), board.items.len());
        let off: Vec<_> = placed.iter().filter(|(_, found)| !found.verdict.is_right()).map(|(item, _)| *item).collect();
        let right = count - off.len();
        let doubts = |before: &str| match unsure.len() {
            0 => String::new(),
            _ => format!("{before}{}", board.names(unsure)),
        };
        let noun = board.noun();
        let learner = if count == all {
            format!("I’ve placed all {all} {noun} but haven’t checked yet{}.", doubts(". I’m unsure about "))
        } else {
            format!("I’ve placed {count} of {all} {noun} so far{}.", doubts(", and I’m unsure about "))
        };
        let places =
            placed.iter().map(|(item, found)| format!("{} ({})", board.items[*item].label, board.placed(found)));
        let data = format!(
            "{} · progress, not checked · placed {count}/{all} · placements: {}{} · in order or in place so far: {right}/{count}",
            board.heading(),
            places.collect::<Vec<_>>().join("; "),
            doubts(" · unsure: "),
        );
        if let [(item, found)] = placed[..] {
            return Share::new(&learner, &data, &self.first_step(&board.items[item], found));
        }
        let mut reply = if off.is_empty() {
            format!("So far all {count} are where they belong. ")
        } else {
            let question = if board.is_process() {
                "what has to have happened just before it?"
            } else {
                "what is it really an example of?"
            };
            let first = board.names(&off[..off.len().min(2)]);
            format!(
                "{right} of the {count} you’ve placed are where they belong. Have another look at {first} before you check: {question} "
            )
        };
        if !unsure.is_empty() {
            let names = board.names(unsure);
            reply += &format!("You marked {names} as unsure; say what you’d need to know to decide. ");
        }
        reply += &if count == all {
            "When you’re ready, press Check and I’ll explain any that don’t fit.".to_owned()
        } else {
            format!("Place the other {}, then check.", all - count)
        };
        Share::new(&learner, &data, &reply)
    }

    /// The answer to a single move: only what was moved, and what its place says now.
    fn first_step(&self, item: &Item, found: &Found) -> String {
        let board = &*self.board;
        let (label, rest) = (&item.label, board.items.len() - 1);
        let effect = item.effect.as_ref().map(|effect| small(without_point(effect)));
        match board.layout {
            Layout::Loop { .. } => {
                let effect = effect.map_or_else(String::new, |effect| format!(" ({effect})"));
                format!(
                    "You’ve put {label} on the loop{effect}. On a loop one stage can’t be out of order by itself; what matters is what leads into it. Place the stage that has to come just before it next."
                )
            }
            Layout::Line { .. } => {
                let effect = effect.map_or_else(|| "this".to_owned(), |effect| format!("“{effect}”"));
                format!(
                    "You’ve put {label} first on the track, straight after {}. As it stands, that says {effect} is the very next thing to happen. Is that true, or does something else have to happen first? Place the other {rest} around it and check.",
                    board.step(found.after)
                )
            }
            Layout::Groups | Layout::Picture { .. } => {
                let zone = &board.zones[found.zone].label;
                let verdict = match board.layout {
                    _ if found.verdict.is_right() => "That one is where it belongs.".to_owned(),
                    Layout::Groups => {
                        format!("Have another look before you check: is it really {}?", zone.to_lowercase())
                    }
                    _ => format!("Have another look before you check: does {zone} point at {label}?"),
                };
                let unsure = if self.now.unsure.is_empty() {
                    ""
                } else {
                    " You marked it unsure; say what you’d need to know to decide."
                };
                let (label, place) = (short(label), board.at(found.zone));
                format!("You’ve put {label} {place}. {verdict}{unsure} Place the other {rest}, then check.")
            }
        }
    }

    /// After at least one check. The first one shows what the learner knew.
    fn result(&self, first: &[Found]) -> Share {
        let (board, tries, all) = (&*self.board, self.checks.len(), first.len());
        let which = |check: &[Found], wanted: fn(Verdict) -> bool| -> Vec<usize> {
            (0..check.len()).filter(|item| wanted(check[*item].verdict)).collect()
        };
        let missed = which(first, |verdict| !verdict.is_right());
        let lucky = which(first, |verdict| verdict == Verdict::Lucky);
        let still = self.checks.last().map_or(vec![], |last| which(last, |verdict| !verdict.is_right()));
        let right = all - missed.len();
        let names = |items: &[usize]| board.names(items);
        let them = one_or(&missed, "it", "them");

        let learner = if missed.is_empty() && lucky.is_empty() {
            format!("I got all {all} {} right on the first try.", board.noun())
        } else if missed.is_empty() {
            format!("I got all {all} right, but I wasn’t sure about {}.", names(&lucky))
        } else {
            let mut words = format!("I got {right} of {all} on the first try and missed {}.", names(&missed));
            if tries > 1 && still.is_empty() {
                words += &format!(" I fixed {them} on the retry.");
            } else if tries > 1 {
                let retries = if tries == 2 { "a retry".to_owned() } else { format!("{} retries", tries - 1) };
                words += &format!(" After {retries} I still have {} wrong.", names(&still));
            }
            if !self.is_checked {
                words += &format!(" I’m partway through {} retry.", if tries > 1 { "another" } else { "the" });
            }
            words
        };

        let doubts =
            if lucky.is_empty() { String::new() } else { format!(" ({} unsure: {})", lucky.len(), names(&lucky)) };
        let miss = |item: &usize| {
            let found = &first[*item];
            let idea = board.idea(*item, found).map(|(_, idea)| format!("; {}", small(&idea.name))).unwrap_or_default();
            format!("{} ({}{idea})", without_point(&board.items[*item].label), board.placed(found))
        };
        let misses: Vec<_> = missed.iter().map(miss).collect();
        let misses = if misses.is_empty() { "none".to_owned() } else { misses.join("; ") };
        let mut data = format!("{} · try 1: {right}/{all} right{doubts} · missed: {misses}", board.heading());
        if tries > 1 {
            data += &format!(" · latest try {tries}: {}/{all}", all - still.len());
        }
        if !self.is_checked {
            data += &format!(" · retry in progress: {}/{all} placed", self.now.zones.concat().len());
        }

        let reply = if let Some(guess) = lucky.first().filter(|_| missed.is_empty()) {
            let Item { label, why, .. } = &board.items[*guess];
            format!(
                "Everything’s right, and it’s good you flagged {} as unsure, because a lucky guess doesn’t stick. Here’s the reason for {label}: {why} Could you say that back in your own words?",
                names(&lucky)
            )
        } else if missed.is_empty() {
            board.praise.clone().unwrap_or_else(|| {
                format!(
                    "All {all} right first time. Next, try explaining one of them out loud: why does it go where you put it?"
                )
            })
        } else {
            let mut parts = self.slips(first, &missed);
            parts.push(if tries > 1 && still.is_empty() {
                format!(
                    "You fixed {them} on the retry, which is the part that makes it stick. I’ll bring this back in a few minutes to check it held."
                )
            } else if tries > 1 {
                format!(
                    "{} {} still out of place, so let’s go through {} together.",
                    names(&still),
                    one_or(&still, "is", "are"),
                    one_or(&still, "that one", "those")
                )
            } else if self.is_checked {
                "Want to retry just those?".to_owned()
            } else {
                "Finish placing the retry, then check again.".to_owned()
            });
            parts.join(" ")
        };
        Share::new(&learner, &data, &reply)
    }

    /// The wrong ideas behind the misses, the one behind most of them first.
    fn slips(&self, first: &[Found], missed: &[usize]) -> Vec<String> {
        let board = &*self.board;
        let (mut slips, mut loose): (Vec<(&str, &Idea, Vec<usize>)>, _) = (vec![], vec![]);
        for item in missed {
            match board.idea(*item, &first[*item]) {
                Some((name, idea)) => match slips.iter_mut().find(|(known, ..)| *known == name) {
                    Some((.., items)) => items.push(*item),
                    None => slips.push((name, idea, vec![*item])),
                },
                None => loose.push(*item),
            }
        }
        slips.sort_by_key(|(.., items)| std::cmp::Reverse(items.len()));
        let slip = |(place, (_, idea, items)): (usize, &(&str, &Idea, Vec<usize>))| {
            let (names, idea, reply) = (board.names(items), small(&idea.name), &idea.reply);
            match (place, items.len()) {
                (0, 1) => format!("{names} suggests {idea}. {reply}"),
                (0, 2) => format!("{names} both suggest {idea}. {reply}"),
                (0, _) => format!("{names} all suggest {idea}. {reply}"),
                (1, _) => format!("{names} {} a different slip: {idea}. {reply}", one_or(items, "is", "are")),
                _ => format!("And {names}: {idea}."),
            }
        };
        let mut parts: Vec<_> = slips.iter().enumerate().map(slip).collect();
        if let Some(item) = loose.first() {
            let (names, why) = (board.names(&loose), &board.items[*item].why);
            parts.push(if parts.is_empty() {
                format!("You missed {names}. {why}")
            } else {
                format!("{names} {} worth another look too: {why}", one_or(&loose, "is", "are"))
            });
        }
        parts
    }
}
