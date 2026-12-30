//! Which game to offer first, and why. The reason is always a fact that the learner can check: what the lesson holds,
//! what they have been missing, or how many cards are due.

use super::{
    catalog::{Fit, fit},
    content::{Content, Origin, Skill},
    memory::{Mastery, Memory},
    session::GameId,
};

pub struct Situation<'a> {
    /// What the open lesson can feed the games.
    pub lesson: Option<&'a Content>,
    /// The deck with the most cards due, and how many of its cards are.
    pub due: Option<(&'a Content, usize)>,
    /// How the learner has done on each kind of question, from the games that they have played.
    pub mastery: &'a Mastery,
    pub memory: &'a Memory,
    pub now: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Feed {
    Lesson,
    Due,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pick {
    pub game: GameId,
    /// What it would be played on.
    pub feed: Feed,
    pub reason: String,
}

const HOUR: i64 = 60 * 60 * 1000;
/// This many due cards are worth a session of their own.
const DUE_ENOUGH: usize = 5;

/// What the questions of each kind exercise.
pub fn skill_of(kind: &str) -> Option<Skill> {
    Some(match kind {
        "cloze" | "name" | "formula" | "meaning" => Skill::Recall,
        "order" => Skill::Ordering,
        "swap" | "correction" | "truefalse" | "oddone" | "compare" => Skill::Discrimination,
        "apply" | "example" | "why" => Skill::Transfer,
        _ => return None,
    })
}

/// Right and missed for a skill, over the kinds of question that exercise it.
fn done(mastery: &Mastery, skill: Skill) -> (f64, f64) {
    let kinds = mastery.iter().filter(|(kind, _)| skill_of(kind) == Some(skill));
    kinds.fold((0.0, 0.0), |(right, missed), (_, record)| (right + record.right, missed + record.missed))
}

/// Above 1 for a skill that the learner misses, 1 for one that they have not been asked for, below it for one that they
/// have.
fn need(mastery: &Mastery, skills: &[Skill]) -> f64 {
    let each = skills.iter().map(|skill| {
        let (right, missed) = done(mastery, *skill);
        let seen = right + missed;
        if seen < 1.0 { 1.0 } else { 0.6 + (missed + 0.5) / (seen + 1.0) }
    });
    each.fold(f64::NEG_INFINITY, f64::max)
}

/// What the lesson of this page is called: it is played on where it was taught.
pub fn lesson_name(lesson: Option<&Content>) -> &'static str {
    match lesson.map(|lesson| lesson.origin) {
        Some(Origin::Repository) => "This repository",
        Some(Origin::Paper) => "This paper",
        _ => "This chat",
    }
}

fn reason(id: GameId, situation: &Situation<'_>, has: &str) -> String {
    let share = |skill: Skill| {
        let (right, missed) = done(situation.mastery, skill);
        missed / (right + missed).max(1.0)
    };
    let mut skills = id.info().trains.to_vec();
    skills.sort_by(|a, b| share(*b).total_cmp(&share(*a)));
    let skill = skills[0];
    let (right, missed) = done(situation.mastery, skill);
    let here = lesson_name(situation.lesson);
    if missed >= 1.5 && missed >= right * 0.5 {
        let what = match skill {
            Skill::Ordering => "steps in order",
            Skill::Discrimination => "telling right from nearly right",
            Skill::Recall => "bringing back a term",
            Skill::Transfer => "using an idea somewhere new",
        };
        return format!("{here} has {has}, and {what} is what you have missed most lately.");
    }
    if right + missed < 1.0 {
        let what = match id {
            GameId::Trace => "putting them in order",
            GameId::Misprint => "telling the true ones from the wrong ones",
            GameId::Bookmoth => "playing them",
        };
        return format!("{here} has {has}, and you have not tried {what} yet.");
    }
    format!("{here} has {has}.")
}

/// The game to offer first. A pile of due cards comes before anything. Otherwise it is the game that trains what the
/// learner misses most, on a lesson that can fill it, and not the one that they have just played.
pub fn recommend(situation: &Situation<'_>) -> Option<Pick> {
    let has_just_played = |id: GameId| situation.memory.get(&id).is_some_and(|last| situation.now - last.at < HOUR);
    let due = situation.due.filter(|(deck, _)| fit(GameId::Bookmoth, Some(deck)).is_ready);
    let on_due = |reason: String| Pick { game: GameId::Bookmoth, feed: Feed::Due, reason };
    if let Some((deck, count)) = due
        && count >= DUE_ENOUGH
        && !has_just_played(GameId::Bookmoth)
    {
        return Some(on_due(format!("{count} cards are due in “{}”, and Bookmoth deals those first.", deck.title)));
    }
    let mut best: Option<(GameId, Fit, f64)> = None;
    for id in GameId::ALL {
        let fit = fit(id, situation.lesson);
        if !fit.is_ready {
            continue;
        }
        // The items at which a game has all that it can use of a lesson.
        let plenty = match id {
            GameId::Trace => 2.0,
            GameId::Misprint => 9.0,
            GameId::Bookmoth => 10.0,
        };
        let fill = (0.4 + 0.6 * fit.count as f64 / plenty).min(1.0);
        let score = need(situation.mastery, id.info().trains) * fill * if has_just_played(id) { 0.5 } else { 1.0 };
        if best.as_ref().is_none_or(|(.., most)| score > *most) {
            best = Some((id, fit, score));
        }
    }
    if let Some((game, fit, _)) = best {
        return Some(Pick { game, feed: Feed::Lesson, reason: reason(game, situation, &fit.has) });
    }
    due.filter(|(_, count)| *count > 0).map(|(deck, count)| {
        let cards = if count == 1 { "1 card is".into() } else { format!("{count} cards are") };
        on_due(format!("{cards} due in “{}”.", deck.title))
    })
}
