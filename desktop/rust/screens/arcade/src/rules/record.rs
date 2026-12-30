//! How a finished game reaches the learner's one record. A session on a chat, a repository or a paper leaves checks of
//! questions, as a quiz does; one on a deck reviews its cards, as flashcards do. A demo teaches nothing about the
//! learner's own lessons, so it writes nothing.

use std::{collections::HashSet, sync::LazyLock};

use keating_contracts::{
    learning::cards::{Card, Deck, Sides},
    srs::Rating,
    text, time,
};
use keating_core::failure::Result;
use keating_store::learning::Learning;
use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use super::{
    content::{Content, Format, Item, Origin, What, quoted},
    marks::{GAP, line_gap},
    misprint::fill_blank,
    session::{Check, Summary},
};

const CHECKS: &str = "question-checks";

/// One check for each statement, circuit or card, scored on the first try. The name holds the lesson, the item and the
/// day, so that an idea that was met in three games in an afternoon is one piece of evidence and not three.
pub fn check_rows(summary: &Summary, content: &Content, session: Option<&str>, day: &str) -> Vec<Value> {
    if matches!(content.origin, Origin::Deck | Origin::Demo) {
        return Vec::new();
    }
    let row = |check: &Check| {
        let mut row = json!({
            "id": format!("arcade:{}:{}:{day}", session.unwrap_or(&content.id), check.item_id),
            "topic": summary.topic,
            "question": check.prompt,
            "answer": check.picked.as_deref().unwrap_or("Ran out of time"),
            "score": keating_contracts::json::number(check.credit),
            "grading": "auto",
        });
        if let Some(session) = session {
            row["sessionId"] = session.into();
        }
        row
    };
    summary.checks.iter().map(row).collect()
}

/// What a run gives the companion: a cog for finishing, one more for winning, and sparks for accuracy. Fewer than four
/// answers are not a session, so they earn nothing.
pub fn reward(summary: &Summary) -> (u32, u32) {
    if summary.quit || summary.answers().of < 4 {
        return (0, 0);
    }
    let accuracy = summary.accuracy();
    (if summary.won { 2 } else { 1 }, u32::from(accuracy >= 0.85) + u32::from(accuracy >= 0.6))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardRating {
    pub deck_id: String,
    pub card_id: String,
    pub rating: Rating,
}

/// Cards of a deck to review. Missing one is a lapse whenever it happens. Getting one right moves it on only when it was
/// due and the game asked for the answer itself: spotting a mismatch is easier than recalling.
pub fn card_ratings(summary: &Summary, content: &Content, is_due: impl Fn(&str, &str) -> bool) -> Vec<CardRating> {
    let mut rated: Vec<CardRating> = Vec::new();
    if content.origin != Origin::Deck {
        return rated;
    }
    for check in &summary.checks {
        let mut parts = check.item_id.split(':');
        let (Some("card"), Some(deck), Some(card)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let is_missed = check.credit < 1.0;
        if deck.is_empty()
            || card.is_empty()
            || (!is_missed && (check.skill != super::content::Skill::Recall || !is_due(deck, card)))
        {
            continue;
        }
        let rating = if is_missed { Rating::Again } else { Rating::Good };
        match rated.iter_mut().find(|known| known.deck_id == deck && known.card_id == card) {
            Some(known) if is_missed => known.rating = rating,
            Some(_) => {}
            None => rated.push(CardRating { deck_id: deck.into(), card_id: card.into(), rating }),
        }
    }
    rated
}

/// Prepares the checks on the screen, so the store can finish writing them even when the board (with its Rc items)
/// has gone away. Returns the number of entries added.
pub fn save(
    learning: &Learning,
    summary: &Summary,
    content: &Content,
    session: Option<&str>,
) -> impl Future<Output = Result<usize>> + Send + 'static + use<> {
    let now = learning.now();
    let day = time::format(now).unwrap_or_default().chars().take(10).collect::<String>();
    let rows = check_rows(summary, content, session, &day);
    // Take all potential ratings now. Only the store can say which of the recalled cards are due.
    let ratings = card_ratings(summary, content, |_, _| true);
    let session = session.map(str::to_owned);
    let learning = learning.clone();
    async move {
        let mut written = 0;
        for row in rows {
            // The first look of the day is the evidence. Playing again to mend a miss does not rewrite it.
            let id = row["id"].as_str().unwrap_or_default();
            if learning.get(CHECKS, id).await?.is_none() {
                learning.save_check(row, session.as_deref()).await?;
                written += 1;
            }
        }
        if !ratings.is_empty() {
            let decks = learning.decks().await?;
            for CardRating { deck_id, card_id, rating } in ratings {
                let card = decks
                    .iter()
                    .find(|deck| deck.id == deck_id)
                    .and_then(|deck| deck.cards.iter().find(|card| card.id == card_id));
                if card.is_some_and(|card| rating == Rating::Again || card.srs.is_due(now)) {
                    learning.review_card(&deck_id, &card_id, rating, None).await?;
                    written += 1;
                }
            }
        }
        Ok(written)
    }
}

/// A run of backticks that nothing in the code can close early, so that the code stays a quotation whatever it holds.
fn ticks(words: &str, least: usize) -> String {
    let longest = words.split(|letter| letter != '`').map(str::len).max().unwrap_or(0);
    "`".repeat(least.max(if longest > 0 { longest + 1 } else { 0 }))
}

fn code_span(words: &str) -> String {
    let (fence, gap) = (ticks(words, 1), if words.starts_with('`') || words.ends_with('`') { " " } else { "" });
    format!("{fence}{gap}{words}{gap}{fence}")
}

fn code_block(words: &str) -> String {
    let fence = ticks(words, 3);
    format!("{fence}\n{words}\n{fence}")
}

/// Results keep to one line, so a listing or a long line is cut there.
fn short(words: &str, limit: usize) -> String {
    if text::length(words) <= limit {
        return words.to_owned();
    }
    format!("{}…", text::cut(words, limit - 1).trim_end_matches(text::is_space))
}

fn said(words: &str, format: Option<Format>) -> String {
    static LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^Line \d+: ").unwrap());
    if format != Some(Format::Code) {
        return quoted(&short(words, 160));
    }
    // "Line 12: a <= b" names the line, and then quotes it.
    let words = text::trim(words);
    let (line, code) = words.split_at(LINE.find(words).map_or(0, |found| found.end()));
    format!("{line}{}", code_span(&short(text::trim(code), 160)))
}

/// Closed with a stop, unless the words already are.
fn sentence(words: &str) -> String {
    let end = words.trim_end_matches(['”', '’', ')', ']']);
    if end.ends_with(['.', '!', '?', '…']) { words.to_owned() } else { format!("{words}.") }
}

/// Hands one miss to the tutor, in the learner's words.
pub fn miss_draft(check: &Check, game: &str) -> String {
    let asked = sentence(&short(&check.prompt, 240));
    let answer = sentence(&format!("The answer was {}", said(&check.right, check.format)));
    match &check.picked {
        Some(picked) if !picked.is_empty() => {
            let picked = sentence(&format!("I answered {}", said(picked, check.format)));
            format!("In {game} I was asked: {asked} {picked} {answer} Can you help me see why?")
        }
        _ => format!("In {game} I didn’t get to answer this: {asked} {answer} Can you walk me through it?"),
    }
}

/// Hands the misses of a session to the tutor together.
pub fn misses_draft(summary: &Summary, game: &str) -> Option<String> {
    let misses: Vec<_> = summary.misses().take(5).collect();
    if misses.len() < 2 {
        return misses.first().map(|miss| miss_draft(miss, game));
    }
    let mut draft = format!("I missed these in {game}. Take them one at a time: ask me why before you explain.");
    for miss in misses {
        let answer = sentence(&format!("The answer was {}", said(&miss.right, miss.format)));
        draft.push_str(&format!("\n- {} {answer}", sentence(&short(&miss.prompt, 200))));
    }
    Some(draft)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MissCard {
    pub front: String,
    pub back: String,
}

/// A miss as something worth meeting again: the idea itself, and not the board on which it was missed.
fn miss_card(check: &Check, item: Option<&Item>) -> Option<MissCard> {
    let card = |front: String, back: String| Some(MissCard { front, back });
    match item.map(|item| (item, &item.what)) {
        Some((_, What::Choice(choice))) => {
            static FILL_IN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*Fill in:\s*").unwrap());
            card(fill_blank(&FILL_IN.replace(&choice.prompt, ""), GAP), choice.answer.clone())
        }
        Some((_, What::Pair(pair))) => card(pair.cue.clone(), pair.answer.clone()),
        Some((_, What::Claim(claim))) => {
            match claim.falsehoods.iter().find_map(|falsehood| line_gap(falsehood, &claim.truth)) {
                Some(gap) => card(gap.line, gap.answer),
                None => card(format!("True or false? {}", claim.falsehoods[0]), format!("False. {}", claim.truth)),
            }
        }
        Some((item, What::Fault(fault))) => {
            // Numbered as on the board, because the answer names a line.
            let first = fault.first_line.unwrap_or(1) as usize;
            let wide = (first + fault.lines.len() - 1).to_string().len();
            let line = |(at, words): (usize, &String)| match item.is_code() {
                true => format!("{:>wide$}  {words}", first + at).trim_end_matches(text::is_space).to_owned(),
                false => format!("{}. {words}", first + at),
            };
            let lines = fault.lines.iter().enumerate().map(line).collect::<Vec<_>>().join("\n");
            let (lines, fix) = match item.is_code() {
                true => (code_block(&lines), code_span(text::trim(&fault.fix))),
                false => (lines, fault.fix.clone()),
            };
            card(
                format!("{}: which line is wrong?\n\n{lines}", fault.prompt.as_deref().unwrap_or("These lines")),
                format!("Line {} should read: {fix}", first + fault.wrong),
            )
        }
        _ if check.prompt.is_empty() || check.right.is_empty() => None,
        _ => {
            let is_code = check.format == Some(Format::Code);
            card(check.prompt.clone(), if is_code { code_span(&check.right) } else { check.right.clone() })
        }
    }
}

pub fn miss_cards(summary: &Summary, content: &Content) -> Vec<MissCard> {
    // The cards of a deck are to come back already.
    if content.origin == Origin::Deck {
        return Vec::new();
    }
    let mut seen = HashSet::new();
    let cards = summary.misses().filter_map(|check| miss_card(check, content.item(&check.item_id).map(AsRef::as_ref)));
    cards.filter(|card| text::length(text::trim(&card.front)) >= 3 && seen.insert(card.front.clone())).collect()
}

pub fn miss_deck_slug(topic: &str) -> String {
    let plain: String =
        topic.to_lowercase().nfkd().filter(|letter| !('\u{300}'..='\u{36f}').contains(letter)).collect();
    let words = plain.split(|letter: char| !letter.is_ascii_alphanumeric()).filter(|word| !word.is_empty());
    let slug = words.collect::<Vec<_>>().join("-");
    let slug = text::cut(&slug, 60);
    format!("arcade-misses-{}", if slug.is_empty() { "lesson" } else { slug })
}

/// The misses as a deck of their own for this topic, or added to the one that was made earlier: a card that is in it
/// already keeps its schedule.
fn miss_deck(cards: &[MissCard], topic: &str, existing: Option<Deck>, now: i64) -> Deck {
    let mut deck = existing.unwrap_or_else(|| {
        let title = format!("Missed in games: {topic}");
        let mut deck = Deck::new(&keating_store::new_id(), topic, &miss_deck_slug(topic), &title, Vec::new(), now);
        deck.description = Some("Cards made from answers you missed in a game.".into());
        deck
    });
    for card in cards {
        if !deck.cards.iter().any(|known| known.front == card.front) {
            let sides = Sides { front: card.front.clone(), back: card.back.clone(), tags: None };
            deck.cards.push(Card::new(&keating_store::new_id(), sides, now));
        }
    }
    deck
}

/// Saves misses to the topic's deck of them, and gives that back.
pub async fn save_miss_cards(
    learning: &Learning,
    cards: &[MissCard],
    topic: &str,
    session: Option<&str>,
) -> Result<Deck> {
    let slug = miss_deck_slug(topic);
    let existing = learning.decks().await?.into_iter().find(|deck| deck.slug == slug);
    let mut deck = miss_deck(cards, topic, existing, learning.now());
    if session.is_some() {
        deck.session_id = session.map(str::to_owned);
    }
    learning.save_deck(deck).await
}
