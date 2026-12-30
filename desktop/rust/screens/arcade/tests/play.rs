//! All three games work offline. Only the learner’s own material reaches the store.

use gpui::{px, size, test::TestQueryExt as _};
use keating_contracts::learning::cards::{Card, Deck, Sides};
use keating_frame::{
    ActiveKeating as _, Place, Screen,
    stage::{Script, Theatre},
};
use keating_screen_arcade::SCREEN;

static SCREENS: [Screen; 1] = [SCREEN];

#[test]
fn starter_games_can_end_and_replay() {
    let mut theatre = Theatre::new(Script(vec![]), &SCREENS);
    let stage = theatre.open(Place::new("arcade", ""), size(px(1080.0), px(960.0)));
    let studio = &mut theatre.studio;
    for game in ["Play Trace", "Play Misprint", "Play Bookmoth"] {
        studio.click(&stage, game);
        assert!(studio.has(&stage, "End round"));
        if game == "Play Misprint" {
            studio.click(&stage, "Roll paper");
        } else if game == "Play Bookmoth" {
            studio.click(&stage, "I’m sure");
            assert!(studio.has(&stage, "Cancel double"));
        }
        studio.click(&stage, "End round");
        assert!(studio.has(&stage, "Starter topic. No changes to your study record."));
        studio.click(&stage, "Play again");
        studio.click(&stage, "End round");
        studio.click(&stage, "Back to arcade");
    }
    let store = studio.act(&stage, |_, cx| cx.keating().store.clone());
    assert!(theatre.run(store.learning().all("question-checks")).unwrap().is_empty());
}

#[test]
fn a_slip_from_a_saved_deck_counts_as_a_review() {
    let mut theatre = Theatre::new(Script(vec![]), &SCREENS);
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let now = store.learning().now();
    let cards = (1..=8)
        .map(|i| {
            let sides = Sides { front: format!("Question {i}"), back: format!("answer {i}"), tags: None };
            Card::new(&format!("c{i}"), sides, now)
        })
        .collect();
    let deck = Deck::new("words", "Words", "words", "My words", cards, now);
    theatre.run(store.learning().save_deck(deck)).unwrap();
    let stage = theatre.open(Place::new("arcade", ""), size(px(1120.0), px(1220.0)));
    theatre.studio.click(&stage, "Choose material");
    theatre.until(&stage, "the saved deck", |window, _| !window.find_all_by_label("Choose My words").is_empty());
    theatre.studio.click(&stage, "Choose My words");
    theatre.studio.click(&stage, "Play Bookmoth");
    let number = theatre.studio.act(&stage, |window, _| {
        window
            .elements()
            .iter()
            .filter_map(|element| element.label())
            .find(|label| label.starts_with("Selected") && label.contains("Question"))
            .unwrap()
            .split_whitespace()
            .last()
            .unwrap()
            .to_owned()
    });
    theatre.studio.click(&stage, &format!("Mend answer {number}"));
    theatre.studio.click(&stage, "End round");
    theatre.until(&stage, "the answer to be recorded", |window, _| {
        !window.find_all_by_label("Saved one result to your study record.").is_empty()
    });
    let decks = theatre.run(store.learning().decks()).unwrap();
    let reviewed: Vec<_> = decks[0].cards.iter().filter(|card| card.srs.reps > 0).collect();
    assert_eq!(reviewed.len(), 1);
    assert_eq!(reviewed[0].id, format!("c{number}"));
}
