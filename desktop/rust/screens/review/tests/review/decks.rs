//! Decks: looking through one, writing and changing cards, and files of Anki.

use std::path::{Path, PathBuf};

use gpui::{ExternalPaths, FileDropEvent, InputEvent as _, point, px, size};
use keating_core::failure::told;
use keating_frame::{Place, files::Chosen};
use keating_kit::{Choices, TextScale};
use serde_json::json;

use super::*;

/// The files that the learner chooses next.
fn choose(theatre: &mut Theatre, stage: &Stage<Shell>, files: &[&Path]) {
    let files = files.iter().map(|file| Some(PathBuf::from(file))).collect();
    theatre.studio.act(stage, |_, cx| cx.set_global(Chosen(files)));
}

/// The one deck that was written.
fn only_deck(theatre: &Theatre) -> Value {
    let written = theatre.memory.changes().into_iter().rev().find_map(|change| {
        let id = change.strip_prefix("put keating-db/decks ")?.to_owned();
        theatre.memory.get("keating-db/decks", &id)
    });
    written.expect("a deck was written")
}

#[test]
fn a_deck_of_ones_own() {
    let mut theatre = theatre(&[]);
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::at("review"), window);
    sees(&mut theatre, &stage, "Review runway is clear");
    theatre.studio.click(&stage, "Decks");
    sees(&mut theatre, &stage, "No decks yet");
    theatre.studio.photograph(&stage, "review-20-no-decks");
    theatre.studio.click(&stage, "New deck");
    theatre.studio.click(&stage, "Make deck");
    sees(&mut theatre, &stage, "This deck has no title yet.");
    theatre.studio.click(&stage, "Title");
    theatre.studio.write(&stage, "Sea words");
    theatre.studio.photograph(&stage, "review-21-new-deck");
    theatre.studio.click(&stage, "Make deck");
    sees(&mut theatre, &stage, "This deck is empty");
    let deck = only_deck(&theatre);
    assert_eq!(
        (&deck["title"], &deck["topic"], &deck["slug"]),
        (&json!("Sea words"), &json!("Sea words"), &json!("sea-words"))
    );

    theatre.studio.click(&stage, "Add card");
    // The keyboard is in the first field already, and a press of ctrl and enter saves.
    theatre.studio.write(&stage, "What is an *ebb*?");
    theatre.studio.press(&stage, "ctrl-enter");
    sees(&mut theatre, &stage, "The back of this card is empty.");
    theatre.studio.click(&stage, "Back");
    theatre.studio.write(&stage, "Water going out, for about \\(6\\) hours");
    theatre.studio.click(&stage, "Tags");
    theatre.studio.write(&stage, "sea, slow water, sea");
    let picture = theatre.folder().join("low [tide].png");
    let bytes = PICTURE.trim().split_once("base64,").unwrap().1;
    std::fs::write(&picture, base64::Engine::decode(&base64::prelude::BASE64_STANDARD, bytes).unwrap()).unwrap();
    choose(&mut theatre, &stage, &[&picture]);
    theatre.studio.click(&stage, "Add a picture to the front");
    sees(&mut theatre, &stage, "Front in a round: What is an ebb? low tide");
    theatre.studio.photograph_both(&stage, "review-22-new-card");
    theatre.studio.click(&stage, "Save and add another");
    sees(&mut theatre, &stage, "What is an ebb? low tide. Water going out");
    let deck = only_deck(&theatre);
    let card = &deck["cards"][0];
    assert!(
        card["front"].as_str().unwrap().starts_with("What is an *ebb*?\n\n![low  tide](data:image/png;base64,"),
        "{card}"
    );
    assert_eq!((&card["tags"], &card["srs"]["dueAt"]), (&json!(["sea", "slow-water"]), &json!(NOW)));

    // The sheet is ready for the next card, and does not lose it by accident.
    theatre.studio.write(&stage, "What is a flood?");
    theatre.studio.press(&stage, "escape");
    sees(&mut theatre, &stage, "Leave without saving?");
    theatre.studio.click(&stage, "Cancel");
    sees(&mut theatre, &stage, "Front in a round: What is a flood?");
    theatre.studio.press(&stage, "escape");
    sees(&mut theatre, &stage, "Leave without saving?");
    theatre.studio.click(&stage, "Leave");
    sees(&mut theatre, &stage, "Review 1 card");
    assert!(!theatre.studio.has(&stage, "New card"));
}

#[test]
fn looking_through_and_changing_a_deck() {
    let mut theatre = theatre(&[tides(), verbs()]);
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::new("review", "decks"), window);
    sees(&mut theatre, &stage, "Tides. 4 cards · 3 due now · 1 new");
    theatre.studio.photograph_both(&stage, "review-23-decks");
    theatre.studio.click(&stage, "Find a deck or a card");
    theatre.studio.write(&stage, "yo soy");
    sees(&mut theatre, &stage, "Spanish verbs. 1 card");
    assert!(!starts_on(&mut theatre, &stage, "Tides. 4 cards"));
    for _ in 0..6 {
        theatre.studio.press(&stage, "backspace");
    }
    let label = label_on(&mut theatre, &stage, "Tides. 4 cards");
    theatre.studio.click(&stage, &label);
    sees(&mut theatre, &stage, "What is slack water? The moment");
    theatre.studio.photograph_both(&stage, "review-24-deck");

    // By keyboard: to the last card and back, a bookmark, and an edit.
    tab_to(&mut theatre, &stage, "How does the pull");
    theatre.studio.press(&stage, "down");
    assert!(has_keyboard(&mut theatre, &stage, "What does this print?"));
    theatre.studio.press(&stage, "end");
    theatre.studio.press(&stage, "b");
    sees(&mut theatre, &stage, "What is slack water? The moment when the water stands still. in 3d. Bookmarked");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Edit card");
    theatre.studio.press(&stage, "ctrl-a");
    theatre.studio.write(&stage, "What do sailors call slack water?");
    theatre.studio.click(&stage, "Save card");
    sees(&mut theatre, &stage, "What do sailors call slack water? The moment");
    let card = saved_card(&theatre, "tides", "later");
    // Other words, and the same day.
    assert_eq!((&card["srs"]["dueAt"], &card["srs"]["reps"]), (&json!(NOW + 3 * DAY), &json!(2)));
    assert_eq!(card["updatedAt"], json!(NOW));

    theatre.studio.press(&stage, "delete");
    sees(&mut theatre, &stage, "Delete this card?");
    theatre.studio.click(&stage, "Delete");
    sees(&mut theatre, &stage, "Card deleted.");
    assert_eq!(theatre.memory.get("keating-db/decks", "tides").unwrap()["cards"].as_array().unwrap().len(), 3);

    theatre.studio.click(&stage, "Rename, export or delete");
    sees(&mut theatre, &stage, "Rename");
    theatre.studio.click(&stage, "Delete deck");
    sees(&mut theatre, &stage, "Delete this deck?");
    theatre.studio.click(&stage, "Delete");
    sees(&mut theatre, &stage, "Tides deleted.");
    sees(&mut theatre, &stage, "Spanish verbs. 1 card");
    theatre.until(&stage, "the decks without this one", |window, _| !starts(window, "Tides. "));
    assert!(theatre.memory.get("keating-db/decks", "tides").unwrap().get("removedAt").is_some());
}

#[test]
fn files_of_anki() {
    let mut theatre = theatre(&[tides()]);
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::new("review", "decks"), window);
    sees(&mut theatre, &stage, "Your data");
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/files/bare.apkg");
    choose(&mut theatre, &stage, &[&from]);
    theatre.studio.click(&stage, "Import Anki");
    sees(&mut theatre, &stage, "Imported 4 cards across 2 decks · 4 added · 0 updated · 0 kept · 1 card was skipped");
    sees(&mut theatre, &stage, "Biology::Cells. 2 cards");
    theatre.studio.photograph_both(&stage, "review-25-imported");

    // The same file again, dropped on the page, changes nothing.
    let paths = ExternalPaths([from.clone()].into_iter().collect());
    let position = point(px(600.0), px(500.0));
    theatre.studio.act(&stage, |window, cx| {
        window.dispatch_event(FileDropEvent::Entered { position, paths }.to_platform_input(), cx);
        window.dispatch_event(FileDropEvent::Pending { position }.to_platform_input(), cx);
        window.dispatch_event(FileDropEvent::Submit { position }.to_platform_input(), cx);
    });
    sees(&mut theatre, &stage, "Imported 4 cards across 2 decks · 0 added · 0 updated · 4 kept");

    let to = theatre.folder().join("out.apkg");
    let text = theatre.folder().join("out.tsv");
    choose(&mut theatre, &stage, &[&to, &text]);
    theatre.studio.click(&stage, "Export .apkg");
    sees(&mut theatre, &stage, "Exported 8 cards as a native Anki package, out.apkg.");
    theatre.studio.click(&stage, "TSV fallback");
    sees(&mut theatre, &stage, "Exported 8 cards as tab-separated text");
    let lines = std::fs::read_to_string(&text).unwrap();
    assert!(lines.starts_with("#separator:tab\n#html:false\n") && lines.contains("What is slack water?\tThe moment"));

    // What Keating wrote comes back as the same cards.
    choose(&mut theatre, &stage, &[&to]);
    theatre.studio.click(&stage, "Import Anki");
    sees(&mut theatre, &stage, "Imported 8 cards across 3 decks · 4 added · 0 updated · 4 kept");

    // The text file too: its first lines say which column holds the deck.
    choose(&mut theatre, &stage, &[&text]);
    theatre.studio.click(&stage, "Import Anki");
    sees(&mut theatre, &stage, "Imported 8 cards across 3 decks");

    let other = theatre.folder().join("notes.apkg");
    std::fs::write(&other, "not a package").unwrap();
    choose(&mut theatre, &stage, &[&other]);
    theatre.studio.click(&stage, "Import Anki");
    sees(&mut theatre, &stage, "This file is not an Anki package. Export it from Anki again, as an .apkg file.");
}

#[test]
fn cards_as_anki_shows_them() {
    let mut theatre = theatre(&[]);
    let stage = theatre.open(Place::new("review", "decks"), size(px(1200.0), px(860.0)));
    let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/files/current.apkg");
    choose(&mut theatre, &stage, &[&from]);
    theatre.studio.click(&stage, "Import Anki");
    let said = "Imported 25 cards across 3 decks · 25 added · 0 updated · 0 kept · 4 cards were skipped because a front or \
                back has no text. 2 cards are suspended in Anki.";
    sees(&mut theatre, &stage, said);
    let decks = theatre.memory.all("keating-db/decks");
    let biology = decks.iter().find(|deck| deck["title"] == "Biology").unwrap()["id"].as_str().unwrap().to_owned();
    let stage = theatre.open(Place::new("review", format!("deck/{biology}")), size(px(1200.0), px(860.0)));
    // Each gap is a card of its own, and a suspended card is here but asks for nothing.
    sees(&mut theatre, &stage, "The [organelle] makes ATP.");
    sees(&mut theatre, &stage, "Suspended. Yes. not due.");
    theatre.studio.photograph_both(&stage, "review-26-from-anki");
}

#[test]
fn a_card_that_the_disk_refuses_is_written_once() {
    let mut theatre = theatre(&[verbs()]);
    let stage = theatre.open(Place::new("review", "deck/verbs"), size(px(760.0), px(700.0)));
    sees(&mut theatre, &stage, "Review 1 card");
    theatre.studio.photograph(&stage, "review-narrow-deck");
    theatre.studio.click(&stage, "Add card");
    theatre.studio.write(&stage, "tú … (ser)");
    theatre.studio.click(&stage, "Back");
    theatre.studio.write(&stage, "eres");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, ..Choices::default() });
    theatre.studio.photograph(&stage, "review-large-editor");
    theatre.memory.refuse(Some(told("There is no space left on the disk. Keating keeps your work and tries again.")));
    theatre.studio.click(&stage, "Save card");
    sees(&mut theatre, &stage, "There is no space left on the disk.");
    sees(&mut theatre, &stage, "tú … (ser). eres. new. Card 2 of 2");
    let memory = theatre.memory.clone();
    let count = move || memory.get("keating-db/decks", "verbs").unwrap()["cards"].as_array().unwrap().len();
    assert_eq!(count(), 1);
    theatre.memory.refuse(None);
    theatre.until(&stage, "the card is written", |_, _| count() == 2);
}
