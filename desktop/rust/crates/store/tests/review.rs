//! A rating that is taken back, and checks that a lesson left open.

use std::sync::Arc;

use keating_contracts::{
    learning::cards::{Card, Deck, Sides},
    srs::Rating,
};
use keating_core::failure::told;
use keating_store::{
    fake::Memory,
    learning::{CARD_REVIEWS, VERIFICATIONS},
};
use serde_json::json;

const NOW: i64 = 1_787_616_000_000;

fn deck() -> Deck {
    let side = |front: &str| Sides { front: front.into(), back: "An answer".into(), tags: None };
    let cards = ["one", "two"].map(|id| Card::new(id, side(id), NOW)).into();
    Deck::new("tides", "Tides", "tides", "Tides", cards, NOW)
}

#[tokio::test]
async fn a_rating_can_be_taken_back_until_the_card_is_reviewed_again() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    memory.set_time(NOW);
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let learning = store.learning();
    let deck = learning.save_deck(deck()).await.unwrap();
    let before = deck.cards[0].srs.clone();

    let first = learning.review_card("tides", "one", Rating::Good, None).await.unwrap().next;
    memory.set_time(NOW + 1);
    learning.review_card("tides", "two", Rating::Easy, None).await.unwrap();
    memory.set_time(NOW + 2);
    let second = learning.review_card("tides", "one", Rating::Again, None).await.unwrap().next;
    assert_eq!(learning.all(CARD_REVIEWS).await.unwrap().len(), 3);

    // The first rating is not the last one of this card any more.
    let refused = learning.undo_review("tides", "one", &before, NOW, &first).await.unwrap_err();
    assert!(refused.to_string().contains("reviewed again"));
    learning.undo_review("tides", "one", &first, NOW, &second).await.unwrap();
    learning.undo_review("tides", "one", &before, NOW, &first).await.unwrap();

    let saved = learning.decks().await.unwrap().remove(0);
    assert_eq!(saved.cards[0], deck.cards[0]);
    assert_ne!(saved.cards[1], deck.cards[1]);
    let reviews = learning.all(CARD_REVIEWS).await.unwrap();
    assert_eq!((reviews.len(), &reviews[0]["cardId"]), (1, &json!("two")));
    let state = learning.learner_state().await.unwrap();
    assert_eq!(state["topicProfiles"][0]["evidenceCount"], 1, "{state}");
    assert!(learning.undo_review("tides", "gone", &before, NOW, &first).await.is_err());
}

#[tokio::test]
async fn an_open_check_can_be_done_and_opened_again() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    store.ready().await.unwrap();
    let learning = store.learning();
    let check = json!({ "id": "v", "topic": "Tides", "createdAt": NOW, "checklist": "- Say why", "completed": false, "later": 1 });
    learning.put(VERIFICATIONS, check.clone()).await.unwrap();
    learning.complete_check("v", true).await.unwrap();
    let done = learning.get(VERIFICATIONS, "v").await.unwrap().unwrap();
    assert_eq!((&done["completed"], &done["later"]), (&json!(true), &json!(1)));
    learning.complete_check("v", false).await.unwrap();
    assert_eq!(learning.get(VERIFICATIONS, "v").await.unwrap(), Some(check));
    assert!(learning.complete_check("gone", true).await.is_err());
}

#[tokio::test]
async fn a_screen_can_go_on_while_the_disk_is_full() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    memory.set_time(NOW);
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    store.learning().save_deck(deck()).await.unwrap();
    memory.refuse(Some(told("The disk is full.")));
    let outcome = store.learning().at_once().review_card("tides", "one", Rating::Good, None).await.unwrap();
    // It holds here, the window is told, and it is written once when there is space again.
    assert_eq!(store.learning().decks().await.unwrap()[0].cards[0].srs, outcome.next);
    store.trouble().wait_for(Option::is_some).await.unwrap();
    assert_eq!(memory.get("keating-db/decks", "tides").unwrap()["cards"][0]["srs"]["reps"], 0);
    memory.refuse(None);
    store.close().await.unwrap();
    assert_eq!(memory.get("keating-db/decks", "tides").unwrap()["cards"][0]["srs"]["reps"], 1);
    // What cannot be done at all is still said.
    assert!(store.learning().at_once().review_card("tides", "gone", Rating::Good, None).await.is_err());
}
