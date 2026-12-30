//! What a learner changes in their decks. Every change is made to the deck as
//! it is saved at that moment, so a review in between is not lost.

use keating_contracts::{
    learning::cards::{Card, Deck, Sides},
    topic,
};
use keating_core::failure::{Failure, Result, told};
use keating_store::learning::{DECKS, Desk, Learning};
use serde::Deserialize as _;
use serde_json::json;

/// What a deck is called and what it is about.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Facts {
    pub title: String,
    pub topic: String,
    pub description: String,
}

fn saved(desk: &Desk<'_>, id: &str) -> Result<Deck> {
    let deck = desk.get(DECKS, id).ok_or_else(|| told("This deck does not exist any more."))?;
    Deck::deserialize(deck).map_err(Failure::hidden)
}

fn save(desk: &mut Desk<'_>, mut deck: Deck) {
    deck.updated_at = desk.now;
    desk.put(DECKS, json!(deck));
}

/// Makes a deck, or gives the one with this id other words. Returns its id.
pub async fn save_deck(learning: &Learning, id: Option<String>, facts: Facts) -> Result<String> {
    let Facts { title, topic, description } = facts;
    let topic = if topic.is_empty() { title.clone() } else { topic };
    learning
        .change(&[DECKS], |desk| {
            let mut deck = match &id {
                Some(id) => saved(desk, id)?,
                None => Deck::new(&desk.new_id(), "", &topic::slug(&title), "", Vec::new(), desk.now),
            };
            (deck.title, deck.topic) = (title, topic);
            deck.description = Some(description).filter(|description| !description.is_empty());
            let id = deck.id.clone();
            save(desk, deck);
            Ok(id)
        })
        .await
}

pub async fn remove_deck(learning: &Learning, id: &str) -> Result<()> {
    learning.remove(DECKS, id).await
}

/// Adds a card to a deck, or gives the one with this id other words. Its dates stay.
pub async fn save_card(learning: &Learning, deck: &str, card: Option<String>, sides: Sides) -> Result<()> {
    learning
        .change(&[DECKS], |desk| {
            let mut deck = saved(desk, deck)?;
            match card {
                Some(id) => {
                    let card = deck.cards.iter_mut().find(|card| card.id == id);
                    let card = card.ok_or_else(|| told("This card does not exist any more."))?;
                    (card.front, card.back, card.tags) = (sides.front, sides.back, sides.tags);
                    card.updated_at = desk.now;
                }
                None => deck.cards.push(Card::new(&desk.new_id(), sides, desk.now)),
            }
            save(desk, deck);
            Ok(())
        })
        .await
}

pub async fn remove_card(learning: &Learning, deck: &str, card: &str) -> Result<()> {
    learning
        .change(&[DECKS], |desk| {
            let mut deck = saved(desk, deck)?;
            deck.cards.retain(|known| known.id != card);
            save(desk, deck);
            Ok(())
        })
        .await
}
