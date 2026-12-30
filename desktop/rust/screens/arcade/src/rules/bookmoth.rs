//! Bookmoth: a moth is eating the words out of the lesson. Each bite it takes is a line with a hole in it, and lands
//! after a few turns; the learner's hand holds slips with words on them. The right slip closes the hole and shakes dust
//! off the moth, more when the learner said that they were sure; a wrong one spends the turn. There is no clock: the
//! pressure is which hole to mend first, and how sure to be. Named for the moth in the Old English riddle, who ate words
//! and was none the wiser.

use std::{collections::HashSet, rc::Rc};

use keating_contracts::text;
use regex::Regex;
use serde::Serialize;

use super::{
    content::{Content, Format, Item, Skill, Source, What, statement_key, text_key},
    marks::{GAP, line_gap},
    misprint::{blanks, fill_blank, has_blank, opens_with_blank, sentence_of},
    rng::Rng,
    session::{Check, Difficulty, GameId, Hud, Pip, Summary, answer_points, plain_length, round},
};

pub const PAGES: u32 = 8;
pub const CHARGE: u32 = 5;
/// Right answers in a row that daze the moth: its next turn is lost.
pub const DAZE_STREAK: u32 = 3;
const TAPE_PAGES: u32 = 2;
const CUE_LIMIT: usize = 190;
const ANSWER_LIMIT: usize = 72;
/// By level: slips in the hand, and spare turns before a new bite lands.
const HAND: [usize; 6] = [0, 4, 5, 5, 6, 6];
const SLACK: [i32; 6] = [0, 2, 1, 1, 0, 0];
/// By level, bites at once as the moth gets hungrier.
const BITES: [[usize; 3]; 6] = [[0; 3], [1, 1, 2], [1, 2, 2], [2, 2, 3], [2, 3, 3], [2, 3, 3]];
/// At the top level some bites come too quickly to be mended in turn. Smoke is for those.
const QUICK_BITE: f64 = 0.3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    /// Burns two slips that fit none of the holes.
    Lamp,
    /// Holds every hole for a turn longer.
    Smoke,
    /// Mends two pages.
    Tape,
}

impl Tool {
    pub const ALL: [Self; 3] = [Self::Lamp, Self::Smoke, Self::Tape];

    /// In sparks, which right answers earn.
    pub fn cost(self) -> u32 {
        if self == Self::Tape { 3 } else { 2 }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub item_id: String,
    pub skill: Skill,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<Format>,
    /// A question, a meaning, or a line with [`GAP`] where its words were.
    pub cue: String,
    pub answer: String,
    /// The answer as its slip has it, when that is not how the line prints it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip: Option<String>,
    /// Slips that look as if they might fit.
    pub decoys: Vec<String>,
    /// The pages that it is worth, 1 to 3: recalling a word is less than using an idea somewhere new.
    pub weight: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Slip {
    pub key: usize,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<Format>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bite {
    pub key: usize,
    /// By its place in [`Bookmoth::cards`].
    pub card: usize,
    /// Pages lost when it lands, and dust shaken off when it is mended.
    pub size: u32,
    /// Turns until it lands.
    pub lands: i32,
    /// Keys of the texts that were tried on it.
    pub tried: Vec<String>,
    /// Its answer was missed earlier in the session.
    pub is_again: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Start,
    Bite { key: usize },
    Sure(bool),
    Mend { bite: Bite, slip: Slip, dust: u32, combo: u32, points: u32, sure: bool },
    Chew { bite: usize, slip: Slip, sure: bool },
    Land { bite: Bite, pages: u32 },
    Daze,
    Mood(usize),
    Tool { tool: Tool, slips: Vec<usize> },
    Warning,
    Won,
    Lost,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Queued {
    card: usize,
    is_again: bool,
}

#[derive(Clone, Debug)]
pub struct Bookmoth {
    content: Rc<Content>,
    seed: u32,
    pub cards: Vec<Card>,
    /// Cards still to be bitten.
    queue: Vec<Queued>,
    pub bites: Vec<Bite>,
    /// A slip keeps its place while it is held, so the keys that pick it stay put.
    pub hand: Vec<Slip>,
    next_key: usize,
    pub is_done: bool,
    pub pages: u32,
    pub dust: u32,
    pub max_dust: u32,
    /// 0 nibbling, 1 hungry, 2 frantic.
    pub mood: usize,
    pub sparks: u32,
    /// The next slip is played for double, and costs a page if it is wrong.
    pub sure: bool,
    sure_calls: u32,
    sure_right: u32,
    /// Words that landed: the moth wears them on its wings.
    pub eaten: Vec<String>,
    pub turn: u32,
    pub score: u32,
    pub combo: u32,
    best_combo: u32,
    pub difficulty: Difficulty,
    pub checks: Vec<Check>,
    pub won: bool,
    /// What the last action caused, for sound and effects.
    pub events: Vec<Event>,
}

fn is_word(letter: char) -> bool {
    letter.is_alphanumeric()
}

/// Whether the lesson has this word by itself, spelled just so.
fn has_word(lesson: &str, words: &str) -> bool {
    let end = words.find(|letter: char| !is_word(letter) && !matches!(letter, '\'' | '’' | '-')).unwrap_or(words.len());
    let word = &words[..end];
    !word.is_empty()
        && lesson.match_indices(word).any(|(at, _)| {
            !lesson[..at].chars().next_back().is_some_and(is_word)
                && !lesson[at + word.len()..].chars().next().is_some_and(is_word)
        })
}

/// A slip as it lies in the hand. A capital from the start of a line, or the bold of the lesson, would say which hole it
/// came out of. The capital goes when the lesson also has the word without one, or has it nowhere at all and the answer
/// beside it lost its own. A name keeps its capital.
fn slip_form(words: &str, opens: bool, lesson: &str, is_lone: bool) -> String {
    let inner = words.strip_prefix("**").and_then(|words| words.strip_suffix("**"));
    let bare = inner.filter(|inner| !inner.is_empty() && !inner.contains('*')).unwrap_or(words);
    let mut letters = bare.chars();
    let first = letters.next().filter(|letter| letter.is_uppercase());
    let can_shrink = letters.next().is_some_and(|next| next.is_lowercase() || text::is_space(next));
    let small = match first {
        Some(first) if can_shrink => format!("{}{}", first.to_lowercase(), &bare[first.len_utf8()..]),
        _ => return bare.to_owned(),
    };
    if opens && (has_word(lesson, &small) || (is_lone && !has_word(lesson, bare))) { small } else { bare.to_owned() }
}

fn weight(skill: Skill) -> u32 {
    match skill {
        Skill::Recall => 1,
        Skill::Ordering | Skill::Discrimination => 2,
        Skill::Transfer => 3,
    }
}

fn card(item: &Item, kind: Option<&str>, cue: String, answer: String, decoys: Vec<String>) -> Card {
    Card {
        item_id: item.id.clone(),
        skill: item.skill,
        kind: kind.map(str::to_owned),
        source: item.source.clone(),
        format: None,
        cue,
        answer,
        slip: None,
        decoys,
        weight: weight(item.skill),
    }
}

/// The cards so far, and what each of them says, so that no two ask the same.
struct Deck {
    lesson: String,
    cards: Vec<Card>,
    seen: Vec<String>,
}

impl Deck {
    fn add(&mut self, card: Card) {
        let whole = if has_blank(&card.cue) {
            statement_key(&fill_blank(&card.cue, &card.answer))
        } else {
            statement_key(&format!("{} {}", card.cue, card.answer))
        };
        let key = text_key(&card.answer);
        let is_too_long = plain_length(&card.cue) > CUE_LIMIT || plain_length(&card.answer) > ANSWER_LIMIT;
        if is_too_long
            || key.is_empty()
            || self.seen.iter().any(|other| other.contains(&whole) || whole.contains(other.as_str()))
        {
            return;
        }
        self.seen.push(whole);
        let (is_code, opens) = (card.format == Some(Format::Code), opens_with_blank(&card.cue));
        let form = |words: &str, is_lone: bool| match is_code {
            true => words.to_owned(),
            false => slip_form(words, opens, &self.lesson, is_lone),
        };
        let slip = form(&card.answer, false);
        let is_small = slip.chars().next().is_none_or(|first| first.to_lowercase().eq([first]));
        let mut decoys: Vec<String> = Vec::new();
        for decoy in &card.decoys {
            let decoy = form(decoy, is_small);
            if !decoys.contains(&decoy) {
                decoys.push(decoy);
            }
        }
        decoys.retain(|decoy| plain_length(decoy) <= ANSWER_LIMIT && text_key(decoy) != key);
        self.cards.push(Card { slip: (slip != card.answer).then_some(slip), decoys, ..card });
    }
}

/// "Which was not listed" and "which did Keating say" have no answer that stands on a slip of its own, and orderings
/// belong to Trace.
const NOT_CARDS: [&str; 4] = ["oddone", "swap", "order", "truefalse"];

/// Everything in the content that can be bitten: questions, pairs, and claims that turn on one word.
pub fn cards(content: &Content) -> Vec<Card> {
    let mut lesson: Vec<&str> = Vec::new();
    for item in &content.items {
        match &item.what {
            What::Choice(choice) => lesson.extend([choice.prompt.as_str(), &choice.answer]),
            What::Claim(claim) => lesson.push(&claim.truth),
            What::Sequence(sequence) => lesson.extend(sequence.steps.iter().map(String::as_str)),
            What::Pair(_) | What::Fault(_) => {}
        }
    }
    let mut deck = Deck { lesson: lesson.join("\n"), cards: Vec::new(), seen: Vec::new() };
    for (item, choice) in content.choices() {
        let (kind, holes) = (choice.kind.as_deref(), blanks(&choice.prompt));
        if holes > 1 || kind.is_some_and(|kind| NOT_CARDS.contains(&kind)) {
            continue;
        }
        let cue = if holes == 1 { fill_blank(sentence_of(&choice.prompt), GAP) } else { choice.prompt.clone() };
        let card = card(item, kind, cue, choice.answer.clone(), choice.distractors.clone());
        deck.add(Card { format: item.format, ..card });
    }
    let asked = deck.seen.clone();
    let marks = Regex::new("[?!¿¡]").unwrap();
    for (item, pair) in content.pairs() {
        // "What does *hola* mean?" has already asked it, and once is one piece of evidence.
        let has_asked = asked.iter().any(|other| {
            let other = format!(" {} ", marks.replace_all(other, " "));
            [&pair.cue, &pair.answer].iter().all(|side| other.contains(&format!(" {} ", text_key(side))))
        });
        if has_asked {
            continue;
        }
        // The slip carries the shorter side, so a term is played on its meaning. Two short sides keep their direction.
        let length = plain_length(&pair.answer);
        let (mut cue, mut answer) = (&pair.cue, &pair.answer);
        if length > 30 && length > plain_length(&pair.cue) {
            (cue, answer) = (answer, cue);
        }
        deck.add(card(item, Some("meaning"), cue.clone(), answer.clone(), Vec::new()));
    }
    let paired: HashSet<_> = content.pairs().map(|(item, _)| format!("{}:line", item.id)).collect();
    for (item, claim) in content.claims() {
        if item.is_code() || paired.contains(&item.id) {
            continue;
        }
        let gaps: Vec<_> = claim.falsehoods.iter().filter_map(|falsehood| line_gap(falsehood, &claim.truth)).collect();
        let Some(first) = gaps.first() else { continue };
        // "It would take another study: …" is sorted under its first words, which fit half the lines of the paper.
        if text::words(&first.answer).count() > 5 || first.line.starts_with(&format!("{GAP}:")) {
            continue;
        }
        let decoys = gaps.iter().filter(|gap| gap.line == first.line).map(|gap| gap.wrong.clone()).collect();
        deck.add(card(item, Some("cloze"), first.line.clone(), first.answer.clone(), decoys));
    }
    deck.cards
}

/// Five cards, with enough different answers to fill a hand.
pub fn is_ready(content: &Content) -> bool {
    let cards = cards(content);
    cards.len() >= 5 && cards.iter().map(|card| text_key(&card.answer)).collect::<HashSet<_>>().len() >= 4
}

#[derive(Clone, Copy, PartialEq)]
enum Need {
    Must,
    Want,
    Fill,
}

impl Bookmoth {
    /// Nothing when the content has too few cards.
    pub fn new(content: Rc<Content>, seed: u32, level: u8) -> Option<Self> {
        if !is_ready(&content) {
            return None;
        }
        let cards = cards(&content);
        let queue: Vec<_> = (0..cards.len()).map(|card| Queued { card, is_again: false }).collect();
        // Sized so that a session of right answers lasts about as many turns as the lesson has cards, up to a dozen.
        let turns = cards.len().clamp(8, 12) as f64;
        let weight = f64::from(cards.iter().map(|card| card.weight).sum::<u32>()) / cards.len() as f64;
        let dust = round(turns * weight * 1.3) as u32;
        let mut game = Self {
            queue: Rng::of_round(seed, -1).shuffled(&queue),
            content,
            seed,
            cards,
            bites: Vec::new(),
            hand: Vec::new(),
            next_key: 0,
            is_done: false,
            pages: PAGES,
            dust,
            max_dust: dust,
            mood: 0,
            sparks: 0,
            sure: false,
            sure_calls: 0,
            sure_right: 0,
            eaten: Vec::new(),
            turn: 1,
            score: 0,
            combo: 0,
            best_combo: 0,
            difficulty: Difficulty::new(level),
            checks: Vec::new(),
            won: false,
            events: vec![Event::Start],
        };
        game.arrive();
        game.refill();
        Some(game)
    }

    pub fn card(&self, bite: &Bite) -> &Card {
        &self.cards[bite.card]
    }

    /// Whether this slip closes this hole.
    fn fits(&self, slip: &Slip, card: usize) -> bool {
        text_key(&slip.text) == text_key(&self.cards[card].answer)
    }

    /// New bites, up to as many as the level and the moth's hunger allow.
    fn arrive(&mut self) {
        let (level, first_key) = (usize::from(self.difficulty.level), self.next_key);
        while self.bites.len() < BITES[level][self.mood] {
            let mut rng = Rng::of_round(self.seed, 1000 + self.next_key as i64);
            if self.queue.len() < HAND[level] {
                self.restock(first_key);
            }
            // Two holes with the same answer at once would let one slip explain the other.
            let open: Vec<_> = self.bites.iter().map(|bite| text_key(&self.card(bite).answer)).collect();
            let is_new = |entry: &Queued| !open.contains(&text_key(&self.cards[entry.card].answer));
            let at = self.queue.iter().position(is_new).unwrap_or(0);
            let entry = self.queue.remove(at);
            let (count, luck) = (self.bites.len() as i32 + 1, rng.unit());
            // Mending one hole a turn, the latest must leave time for the ones before it.
            let lands = if level == 5 && count > 1 && luck < QUICK_BITE {
                count - 1
            } else {
                count + SLACK[level] + i32::from(luck > 0.7)
            };
            let size = (self.cards[entry.card].weight + u32::from(self.mood == 2)).min(3);
            let key = self.next_key;
            self.bites.push(Bite { key, card: entry.card, size, lands, tried: Vec::new(), is_again: entry.is_again });
            self.events.push(Event::Bite { key });
            self.next_key += 1;
        }
    }

    /// Deals every card that is not on the table or in the queue again. What was missed comes first.
    /// `key` is the next one as this deal began.
    fn restock(&mut self, key: usize) {
        let is_held = |card: &usize| {
            self.queue.iter().any(|entry| entry.card == *card) || self.bites.iter().any(|bite| bite.card == *card)
        };
        let is_again = |card: usize| {
            let id = &self.cards[card].item_id;
            self.checks.iter().any(|check| !check.ok && check.item_id == *id)
        };
        let all = 0..self.cards.len();
        let rest: Vec<_> = all.clone().filter(|card| !is_held(card)).collect();
        let rest = Rng::of_round(self.seed, 2000 + key as i64).shuffled(&rest);
        let (mut dealt, others): (Vec<_>, Vec<_>) = rest.into_iter().partition(|card| is_again(*card));
        dealt.extend(others);
        if dealt.is_empty() {
            dealt = all.collect();
        }
        let dealt: Vec<_> = dealt.into_iter().map(|card| Queued { card, is_again: is_again(card) }).collect();
        self.queue.extend(dealt);
    }

    /// Fills the hand. It always holds the answer to every open hole and, room allowing, to the next ones, so a slip that
    /// has just arrived says nothing about the hole that has just opened.
    fn refill(&mut self) {
        let mut rng = Rng::of_round(self.seed, 3000 + self.next_key as i64);
        let is_first = self.hand.is_empty();
        let mut hand: Vec<Option<Slip>> = std::mem::take(&mut self.hand).into_iter().map(Some).collect();
        hand.resize_with(hand.len().max(HAND[usize::from(self.difficulty.level)]), || None);
        let open: Vec<_> = self.bites.iter().map(|bite| bite.card).collect();
        let coming: Vec<_> = self.queue.iter().take(2).map(|entry| entry.card).collect();
        let wanted: HashSet<_> = open.iter().chain(&coming).map(|card| text_key(&self.cards[*card].answer)).collect();
        let next_key = &mut self.next_key;
        let mut put = |words: &str, format: Option<Format>, need: Need| {
            let key = text_key(words);
            if hand.iter().flatten().any(|slip| text_key(&slip.text) == key) {
                return;
            }
            let mut place = hand.iter().position(Option::is_none);
            if place.is_none() && need != Need::Fill {
                // The longest-held slip that nothing wants gives up its place.
                let is_spare = |slip: &&Slip| !wanted.contains(&text_key(&slip.text));
                let spare = hand.iter().flatten().filter(is_spare).map(|slip| slip.key).min();
                place = spare
                    .and_then(|key| hand.iter().position(|slip| slip.as_ref().is_some_and(|slip| slip.key == key)));
                if place.is_none() && need == Need::Must {
                    hand.push(None);
                    place = Some(hand.len() - 1);
                }
            }
            if let Some(place) = place {
                hand[place] = Some(Slip { key: *next_key, text: words.to_owned(), format });
                *next_key += 1;
            }
        };
        let slip_of = |card: &Card| card.slip.clone().unwrap_or_else(|| card.answer.clone());
        for (cards, need) in [(&open, Need::Must), (&coming, Need::Want)] {
            for card in cards {
                let card = &self.cards[*card];
                put(&slip_of(card), card.format, need);
            }
        }
        let decoys = open.iter().flat_map(|card| {
            let card = &self.cards[*card];
            card.decoys.iter().map(|decoy| (decoy.clone(), card.format))
        });
        for (words, format) in rng.shuffled(&decoys.collect::<Vec<_>>()) {
            put(&words, format, Need::Fill);
        }
        for card in rng.shuffled(&(0..self.cards.len()).collect::<Vec<_>>()) {
            let card = &self.cards[card];
            put(&slip_of(card), card.format, Need::Fill);
        }
        let held: Vec<_> = hand.into_iter().flatten().collect();
        // The opening hand is dealt in order of need, so it is shuffled before it is seen.
        self.hand = if is_first { rng.shuffled(&held) } else { held };
    }

    /// The first slip that is played on a card is the one that counts.
    fn add_check(&mut self, card: usize, picked: Option<String>, ok: bool) {
        let card = &self.cards[card];
        let check = Check {
            item_id: card.item_id.clone(),
            skill: card.skill,
            kind: card.kind.clone(),
            prompt: card.cue.clone(),
            right: card.answer.clone(),
            picked,
            ok,
            credit: f64::from(ok),
            source: card.source.clone(),
            format: card.format,
        };
        match self.checks.iter_mut().find(|old| old.item_id == check.item_id) {
            None => self.checks.push(check),
            Some(old) if ok || !old.ok => {}
            Some(old) => *old = Check { credit: 0.5, ..check },
        }
    }

    /// The learner says that they are sure of the next slip, or takes it back.
    pub fn call(&mut self) -> bool {
        if !self.is_done {
            self.sure = !self.sure;
            self.events = vec![Event::Sure(self.sure)];
        }
        !self.is_done
    }

    /// The learner put a slip into a hole. Either way it is the moth's turn next. False when nothing came of it.
    pub fn play(&mut self, slip: usize, bite: usize) -> bool {
        let Some(slip) = self.hand.iter().find(|item| item.key == slip).cloned() else { return false };
        let Some(at) = self.bites.iter().position(|item| item.key == bite) else { return false };
        let (key, bite) = (text_key(&slip.text), self.bites[at].clone());
        if self.is_done || bite.tried.contains(&key) {
            return false;
        }
        let (is_right, is_first) = (self.fits(&slip, bite.card), bite.tried.is_empty());
        let (was_sure, level) = (std::mem::take(&mut self.sure), self.difficulty.level);
        self.turn += 1;
        self.sure_calls += u32::from(was_sure);
        self.sure_right += u32::from(was_sure && is_right);
        if is_first {
            self.add_check(bite.card, Some(slip.text.clone()), is_right);
            self.difficulty = self.difficulty.adapt(is_right);
        }
        if !is_right {
            // The wrong word only feeds it: this hole is a turn nearer than the others.
            self.bites[at].tried.push(key);
            self.bites[at].lands -= 1;
            self.combo = 0;
            self.pages = self.pages.saturating_sub(u32::from(was_sure));
            self.events = vec![Event::Chew { bite: bite.key, slip, sure: was_sure }];
            self.moths_turn();
            return true;
        }
        self.combo = if is_first { self.combo + 1 } else { 0 };
        let dust = self.dust.min(bite.size * if was_sure { 2 } else { 1 });
        let worth = if is_first { 1.0 + f64::from(bite.size - 1) * 0.25 } else { 0.25 };
        let points = round(f64::from(answer_points(self.combo.max(1), level, f64::from(was_sure))) * worth) as u32;
        self.best_combo = self.best_combo.max(self.combo);
        self.score += points;
        self.dust -= dust;
        self.sparks = (self.sparks + 1).min(CHARGE);
        self.bites.remove(at);
        self.hand.retain(|item| item.key != slip.key);
        self.events = vec![Event::Mend { bite, slip, dust, combo: self.combo, points, sure: was_sure }];
        if self.dust == 0 {
            (self.is_done, self.won) = (true, true);
            self.events.push(Event::Won);
        } else if self.combo > 0 && self.combo.is_multiple_of(DAZE_STREAK) {
            self.events.push(Event::Daze);
            self.settle();
        } else {
            self.moths_turn();
        }
        true
    }

    /// Every hole that is left open is one turn nearer. The ones that arrive are eaten, words and all.
    fn moths_turn(&mut self) {
        for mut bite in std::mem::take(&mut self.bites) {
            if bite.lands > 1 {
                bite.lands -= 1;
                self.bites.push(bite);
                continue;
            }
            self.pages = self.pages.saturating_sub(bite.size);
            self.combo = 0;
            if bite.tried.is_empty() {
                self.add_check(bite.card, None, false);
                self.difficulty = self.difficulty.adapt(false);
            }
            self.eaten.push(self.card(&bite).answer.clone());
            // It comes back after a few others have been through.
            self.queue.insert(self.queue.len().min(3), Queued { card: bite.card, is_again: true });
            self.events.push(Event::Land { bite, pages: self.pages });
        }
        if self.pages == 0 {
            self.is_done = true;
            self.events.push(Event::Lost);
        } else {
            self.settle();
        }
    }

    /// The table before the learner's next turn: the moth's mood, its new bites, and a full hand.
    fn settle(&mut self) {
        let (dust, most) = (f64::from(self.dust), f64::from(self.max_dust));
        let mood = usize::from(dust <= most * 2.0 / 3.0) + usize::from(dust <= most / 3.0);
        if mood > self.mood {
            self.mood = mood;
            self.events.push(Event::Mood(mood));
        }
        self.arrive();
        self.refill();
        let due: u32 = self.bites.iter().filter(|bite| bite.lands == 1).map(|bite| bite.size).sum();
        if due >= self.pages {
            self.events.push(Event::Warning);
        }
    }

    /// Slips in the hand that fill none of the holes.
    fn idle(&self) -> Vec<Slip> {
        let is_idle = |slip: &&Slip| !self.bites.iter().any(|bite| self.fits(slip, bite.card));
        self.hand.iter().filter(is_idle).cloned().collect()
    }

    pub fn can_use(&self, tool: Tool) -> bool {
        !self.is_done
            && self.sparks >= tool.cost()
            && match tool {
                Tool::Lamp => !self.idle().is_empty(),
                Tool::Smoke => true,
                Tool::Tape => self.pages < PAGES,
            }
    }

    /// Sparks spent on a tool, which does not use up the turn.
    pub fn use_tool(&mut self, tool: Tool) -> bool {
        if !self.can_use(tool) {
            return false;
        }
        self.sparks -= tool.cost();
        let mut slips = Vec::new();
        match tool {
            Tool::Tape => self.pages = PAGES.min(self.pages + TAPE_PAGES),
            Tool::Smoke => self.bites.iter_mut().for_each(|bite| bite.lands += 1),
            Tool::Lamp => {
                let round = 4000 + self.next_key as i64 + i64::from(self.turn);
                let burnt = Rng::of_round(self.seed, round).shuffled(&self.idle());
                slips = burnt.iter().take(2).map(|slip| slip.key).collect();
                self.hand.retain(|slip| !slips.contains(&slip.key));
            }
        }
        self.events = vec![Event::Tool { tool, slips }];
        true
    }

    pub fn hud(&self) -> Hud {
        let third = f64::from(self.max_dust) / 3.0;
        let pip = |index: usize| match () {
            () if f64::from(self.dust) <= round(third * (2 - index) as f64) => Pip::Won,
            () if index == self.mood => Pip::Now,
            () => Pip::Next,
        };
        Hud {
            score: self.score,
            combo: self.combo,
            lives: self.pages,
            max_lives: PAGES,
            round: self.mood + 1,
            rounds: 3,
            pips: (0..3).map(pip).collect(),
            urgent: self.bites.iter().any(|bite| bite.lands == 1),
            level: self.difficulty.level,
        }
    }

    /// The record of the session. The rules keep no clock, so the board says how long it took. `quits` is for a learner
    /// who left before it was decided.
    pub fn summary(&self, duration_ms: f64, quits: bool) -> Summary {
        let mended = self.checks.iter().filter(|check| check.ok).count();
        let mut notes = vec![format!("{mended} of {} mended first time", self.checks.len())];
        if self.sure_calls > 0 {
            let times = if self.sure_calls == 1 { "time" } else { "times" };
            notes.push(format!("sure {} {times}, right {}", self.sure_calls, self.sure_right));
        }
        Summary {
            game: GameId::Bookmoth,
            content_id: self.content.id.clone(),
            topic: self.content.topic.clone(),
            seed: self.seed,
            won: self.is_done && self.won,
            quit: quits && !self.is_done,
            score: self.score,
            best_combo: self.best_combo,
            level: self.difficulty.level,
            duration_ms: round(duration_ms),
            checks: self.checks.clone(),
            answers: None,
            notes,
        }
    }
}
