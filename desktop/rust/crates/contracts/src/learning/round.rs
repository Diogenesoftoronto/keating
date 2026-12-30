//! A round through some cards: which one is next, what a grade does to the
//! round, and how the last grade is taken back. The rules of
//! `web/src/components/flashcards/game.ts` and of the round in
//! `web/src/components/FlashcardRenderer.tsx`.

use super::cards::{Card, Outcome, Schedule};
use crate::srs::Rating;

/// How many cards in a row were recalled well. Good and Easy count.
pub fn streak_after(streak: usize, rating: Rating) -> usize {
    if rating >= Rating::Good { streak + 1 } else { 0 }
}

/// Points for one grade. They make a round easier to read, and change nothing about the dates.
pub fn points(rating: Rating, streak: usize) -> usize {
    let (base, bonus) = match rating {
        Rating::Again => return 0,
        Rating::Hard => return 35,
        Rating::Good => (100, 12),
        Rating::Easy => (140, 18),
    };
    base + bonus * streak.max(1).saturating_sub(1).min(9)
}

/// What the learner did so far in a round.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tally {
    /// Cards that were graded, each counted once.
    pub reviewed: usize,
    /// Cards that were missed the first time.
    pub missed: usize,
    pub streak: usize,
    pub best_streak: usize,
    pub points: usize,
}

/// A grade, with everything that is needed to take it back.
#[derive(Debug, Clone, PartialEq)]
pub struct Graded {
    pub card: String,
    /// The schedule before the grade, and when the card had been changed by then.
    pub before: Schedule,
    pub updated_at: i64,
    pub after: Schedule,
    at: usize,
    tally: Tally,
    came_back: bool,
}

/// The cards of a round in their order. One that is graded Again comes back
/// once at the end, so that it is recalled before the round ends.
#[derive(Debug, Clone, Default)]
pub struct Round {
    cards: Vec<Card>,
    /// So many cards the round began with. Those behind them have come back.
    dealt: usize,
    at: usize,
    tally: Tally,
    graded: Vec<Graded>,
}

impl Round {
    pub fn new(cards: Vec<Card>) -> Self {
        Self { dealt: cards.len(), cards, ..Self::default() }
    }

    /// The card to recall now. Nothing when the round is over.
    pub fn card(&self) -> Option<&Card> {
        self.cards.get(self.at)
    }

    /// The place of the card in the round, counted from 0.
    pub fn at(&self) -> usize {
        self.at
    }

    pub fn len(&self) -> usize {
        self.cards.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cards.is_empty()
    }

    pub fn tally(&self) -> Tally {
        self.tally
    }

    /// Whether the learner missed this card before, in this round.
    pub fn is_returning(&self) -> bool {
        self.at >= self.dealt
    }

    /// Whether there is a card behind this one that the learner can go to without a grade.
    pub fn can_skip(&self) -> bool {
        self.at < self.cards.len() && (self.at + 1 < self.cards.len() || self.is_returning())
    }

    pub fn can_go_back(&self) -> bool {
        self.at > 0
    }

    pub fn skip(&mut self) {
        if self.can_skip() {
            self.at += 1;
        }
    }

    pub fn go_back(&mut self) {
        self.at = self.at.saturating_sub(1);
    }

    /// Goes on to the next card. `outcome` is what the store made of the grade.
    pub fn grade(&mut self, rating: Rating, outcome: &Outcome, now: i64) {
        let Some(card) = self.card() else { return };
        let (id, before, updated_at) = (card.id.clone(), card.srs.clone(), card.updated_at);
        let comes_back = rating == Rating::Again
            && !self.is_returning()
            && !self.cards[self.dealt..].iter().any(|known| known.id == id);
        let (at, tally) = (self.at, self.tally);
        if !self.is_returning() {
            self.tally.reviewed += 1;
            self.tally.missed += usize::from(outcome.is_lapse);
        }
        self.tally.streak = streak_after(tally.streak, rating);
        self.tally.best_streak = tally.best_streak.max(self.tally.streak);
        self.tally.points += points(rating, self.tally.streak);
        self.reschedule(&id, &outcome.next, now);
        if comes_back {
            let again = self.cards[at].clone();
            self.cards.push(again);
        }
        let after = outcome.next.clone();
        self.graded.push(Graded { card: id, before, updated_at, after, at, tally, came_back: comes_back });
        self.at += 1;
    }

    /// The last grade, as long as it can be taken back.
    pub fn last(&self) -> Option<&Graded> {
        self.graded.last()
    }

    /// Goes back to where the learner was before the last grade.
    pub fn take_back(&mut self) {
        let Some(graded) = self.graded.pop() else { return };
        if graded.came_back {
            self.cards.pop();
        }
        self.reschedule(&graded.card, &graded.before, graded.updated_at);
        (self.at, self.tally) = (graded.at, graded.tally);
    }

    fn reschedule(&mut self, card: &str, srs: &Schedule, now: i64) {
        for known in self.cards.iter_mut().filter(|known| known.id == card) {
            (known.srs, known.updated_at) = (srs.clone(), now);
        }
    }

    /// The cards in the order of the round, with those that came back.
    pub fn cards(&self) -> &[Card] {
        &self.cards
    }
}
