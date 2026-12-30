//! A deck of flashcards as something to play on.

use std::{cmp::Reverse, rc::Rc, sync::LazyLock};

use keating_contracts::{
    learning::cards::{Card, Deck},
    text,
};
use regex::Regex;

use super::content::{Claim, Content, Item, Origin, Pair, Skill, What};

const CUE_MOST: usize = 160;
const ANSWER_MOST: usize = 90;
const CARDS: usize = 24;

/// How a pair reads as one printed line: "Stroma: the fluid around the thylakoids".
fn pair_line(cue: &str, answer: &str) -> String {
    if cue.ends_with(['?', ':', '.', '!']) { format!("{cue} {answer}") } else { format!("{cue}: {answer}") }
}

/// True and false statements from pairs: each cue with its own answer, and with answers that belong to other cues. The
/// wrong answers nearest in length come first, so that a mismatch cannot be spotted by its shape.
fn claims(pairs: &[Pair]) -> Vec<Option<Claim>> {
    let is_same = |a: &str, b: &str| text::trim(a).to_lowercase() == text::trim(b).to_lowercase();
    let claim = |pair: &Pair| {
        let mut others: Vec<&str> = Vec::new();
        for other in pairs {
            let is_other = !is_same(&other.answer, &pair.answer) && !is_same(&other.cue, &pair.cue);
            if is_other && !others.contains(&other.answer.as_str()) {
                others.push(&other.answer);
            }
        }
        let own = text::length(&pair.answer);
        others.sort_by_key(|other| text::length(other).abs_diff(own));
        others.truncate(2);
        (!others.is_empty()).then(|| Claim {
            truth: pair_line(&pair.cue, &pair.answer),
            falsehoods: others.into_iter().map(|answer| pair_line(&pair.cue, answer)).collect(),
        })
    };
    pairs.iter().map(claim).collect()
}

/// Boards show Markdown, so a card with HTML in it stays in its deck, and so does an imported one whose own marks would
/// be read as formatting.
fn shows_as_written(card: &Card) -> bool {
    static HTML: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<[a-z!/][^>]*>").unwrap());
    static MARKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)[*_`~$]|^\s*(?:[#>+-]|\d+[.)])\s").unwrap());
    [&card.front, &card.back].iter().all(|side| !HTML.is_match(side) && !(card.is_plain_text() && MARKS.is_match(side)))
}

/// Cards that are due, the soonest first, and then the rest. A card that is too long to read on a playing card is left to
/// the deck's own review.
pub fn content(deck: &Deck, now: i64) -> Option<Content> {
    let is_usable = |card: &&Card| {
        !text::is_blank(&card.front)
            && !text::is_blank(&card.back)
            && shows_as_written(card)
            && text::length(&card.front) <= CUE_MOST
            && text::length(&card.back) <= ANSWER_MOST
    };
    let mut cards: Vec<_> = deck.cards.iter().filter(is_usable).collect();
    cards.sort_by_key(|card| (Reverse(card.srs.due_at <= now), card.srs.due_at));
    cards.truncate(CARDS);
    let ids: Vec<_> = cards.iter().map(|card| format!("card:{}:{}", deck.id, card.id)).collect();
    let pairs: Vec<_> = cards
        .iter()
        .map(|card| Pair { cue: text::trim(&card.front).into(), answer: text::trim(&card.back).into() })
        .collect();
    let item =
        |id: String, skill: Skill, what: What| Rc::new(Item { id, skill, source: None, why: None, format: None, what });
    let claims = claims(&pairs);
    let mut items: Vec<_> =
        ids.iter().zip(pairs).map(|(id, pair)| item(id.clone(), Skill::Recall, What::Pair(pair))).collect();
    items.extend(
        ids.iter()
            .zip(claims)
            .filter_map(|(id, claim)| Some(item(format!("{id}:line"), Skill::Discrimination, What::Claim(claim?)))),
    );
    (!items.is_empty()).then(|| Content {
        id: format!("deck:{}", deck.id),
        title: deck.title.clone(),
        topic: deck.topic.clone(),
        origin: Origin::Deck,
        items,
    })
}
