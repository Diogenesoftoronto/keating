//! Finding a paper: in the index, by its link, or among those that were begun.

mod support;

use gpui::{px, size, test::TestQueryExt as _};
use keating_contracts::paper::Progress;
use keating_frame::{Place, Shell, stage::Theatre};
use keating_kit::{Choices, TextScale, studio::Stage};
use keating_store::learning::PAPERS;
use serde_json::Value;

const FIELD: &str = "A paper on arXiv, bioRxiv, medRxiv, PubMed Central or OpenReview, a DOI, or a PDF";
const FIRST: &str = "Teaching the science of learning";

#[test]
fn the_index_is_grouped_by_question() {
    let mut theatre = support::theatre();
    let stage = theatre.open(Place::at("papers"), size(px(1280.0), px(860.0)));
    theatre.until(&stage, "the index", |window, _| window.find_all_by_label(FIRST).len() == 1);
    let facts = ["A good first paper", "17 pages, 50 min · 10 questions", "Number 1 in the suggested order"];
    assert!(facts.iter().all(|name| theatre.studio.has(&stage, name)));
    // Nobody claims that a person wrote or checked it before one has.
    let names = theatre.studio.names(&stage);
    assert!(names.iter().any(|name| name.contains("An AI model wrote what it says about")), "{names:#?}");
    theatre.studio.photograph_both(&stage, "papers-list");

    // A field narrows it down, and the same field again shows everything.
    theatre.studio.click(&stage, "Medicine");
    assert!(!theatre.studio.has(&stage, FIRST));
    theatre.studio.click(&stage, "Medicine");
    assert!(theatre.studio.has(&stage, FIRST));

    theatre.studio.click(&stage, "How do we know what an animal knows? Go to its papers");
    theatre.studio.photograph(&stage, "papers-list-group");

    let narrow = theatre.open(Place::at("papers"), size(px(760.0), px(900.0)));
    theatre.until(&narrow, "the index", |window, _| window.find_all_by_label(FIRST).len() == 1);
    theatre.studio.photograph(&narrow, "papers-list-narrow");
    let large = Choices { text_scale: TextScale::Larger, high_contrast: true, ..Choices::default() };
    theatre.studio.choose(&narrow, large);
    theatre.studio.photograph(&narrow, "papers-list-large");
}

#[test]
fn the_field_says_what_it_recognised() {
    let mut theatre = support::theatre();
    let stage = theatre.open(Place::at("papers"), size(px(1280.0), px(860.0)));
    let says = |theatre: &mut Theatre, words: &'static str| {
        theatre.until(&stage, words, |window, _| !window.find_all_by_label(words).is_empty());
    };
    theatre.studio.click(&stage, FIELD);
    theatre.studio.write(&stage, "10.1371/journal.pmed.0020124");
    says(
        &mut theatre,
        "This is the paper with the DOI 10.1371/journal.pmed.0020124. Keating looks for a copy that is free to read.",
    );
    theatre.studio.photograph(&stage, "papers-list-link");
    theatre.studio.press(&stage, "secondary-a");
    theatre.studio.write(&stage, "the tides");
    theatre.studio.press(&stage, "enter");
    says(&mut theatre, "That looks like a title. Keating opens papers by their address, so paste a link or the DOI.");
}

#[test]
fn a_paper_that_was_begun_waits_at_the_top() {
    let theatre = support::theatre();
    let mut begun = Progress::new("doi:10.1186/s41235-017-0087-y", &[], FIRST, 1);
    begun.open(&[], FIRST, 9);
    begun.set_read("1-abstract", 2);
    theatre.memory.set("keating-db/papers", begun.key(), begun.value().clone());
    let mut theatre = support::again(theatre);
    let stage = theatre.open(Place::at("papers"), size(px(1280.0), px(860.0)));
    let card = format!("{FIRST}. 1 of 9 sections");
    theatre.until(&stage, "the card", |window, _| !window.find_all_by_label(&card).is_empty());
    theatre.until(&stage, "the index says it too", |window, _| !window.find_all_by_label("1 of 9 sections").is_empty());
    theatre.studio.photograph(&stage, "papers-list-begun");
    assert_eq!(PAPERS, "papers");
}

/// Where the store of a test has them.
const RECORDS: &str = "keating-db/papers";

/// What the learner's store holds about papers. Where a record was removed, a note of it stays, so that nothing brings
/// it back.
fn kept_records(theatre: &Theatre) -> Vec<Value> {
    theatre.memory.all(RECORDS).into_iter().filter(|record| record.get("removedAt").is_none()).collect()
}

fn guess_at_a_file(theatre: &mut Theatre, stage: &Stage<Shell>, returning: bool) {
    let guess = "That a tutor is hard to measure";
    theatre.until(stage, "the list", |window, _| !window.find_all_by_label("Medicine").is_empty());
    support::drop_file(theatre, stage, support::own_file());
    theatre.until(stage, "the paper", |window, _| !window.find_all_by_label("Check yourself").is_empty());
    theatre.studio.click(stage, "About");
    if returning {
        assert!(!theatre.studio.has(stage, "Your guess"));
    } else {
        theatre.studio.click(stage, "Your guess");
        theatre.studio.write(stage, guess);
        theatre.studio.click(stage, "Keep my guess");
    }
    assert!(theatre.studio.has(stage, guess));
    theatre.studio.click(stage, "Papers");
}

/// Its file goes. What the learner did with it is theirs, and stays until they want it gone as well.
#[test]
fn a_file_dropped_on_the_list_opens_and_can_be_removed_again() {
    let mut theatre = support::theatre();
    let stage = theatre.open(Place::at("papers"), size(px(1280.0), px(860.0)));
    guess_at_a_file(&mut theatre, &stage, false);
    let files = |theatre: &Theatre| {
        let kept = std::fs::read_dir(theatre.folder().join("papers")).expect("the folder of the papers");
        kept.filter(|file| file.as_ref().is_ok_and(|file| file.path().extension().is_some_and(|end| end == "pdf")))
            .count()
    };
    let bin = "Remove Keating: A Metaharness for Agency-Preserving AI Instruction from this computer";
    theatre.until(&stage, "its card", |window, _| !window.find_all_by_label(bin).is_empty());
    assert_eq!(files(&theatre), 1);
    theatre.studio.click(&stage, bin);
    theatre.studio.photograph(&stage, "papers-list-remove");
    theatre.studio.click(&stage, "Remove the file");
    // Nobody else has this file, so without it there is nothing to open. The guess waits until it comes back.
    theatre.until(&stage, "its card is gone", |window, _| window.find_all_by_label(bin).is_empty());
    assert!(files(&theatre) == 0 && !kept_records(&theatre).is_empty());

    // The same file restores the guess. This time the learner removes both.
    guess_at_a_file(&mut theatre, &stage, true);
    theatre.until(&stage, "its card is back", |window, _| !window.find_all_by_label(bin).is_empty());
    assert!(files(&theatre) == 1 && !kept_records(&theatre).is_empty());
    theatre.studio.click(&stage, bin);
    theatre.studio.click(&stage, "Remove both");
    theatre.until(&stage, "both are gone", |window, _| window.find_all_by_label(bin).is_empty());
    theatre.studio.wait(&stage, std::time::Duration::from_secs(2));
    assert!(files(&theatre) == 0 && kept_records(&theatre).is_empty());
}

#[test]
fn what_was_done_with_a_paper_from_elsewhere_can_be_forgotten() {
    let mut theatre = support::theatre();
    let key = "doi:10.1186/s41235-017-0087-y";
    let mut record = Progress::new(key, &[key.to_owned()], "Teaching the science of learning", 1);
    record.set_read("spacing", 2);
    theatre.memory.set(RECORDS, key, record.value().clone());
    let stage = theatre.open(Place::at("papers"), size(px(1280.0), px(860.0)));
    let forget = "Forget what you did with Teaching the science of learning";
    theatre.until(&stage, "its card", |window, _| !window.find_all_by_label(forget).is_empty());
    theatre.studio.click(&stage, forget);
    assert!(theatre.studio.has(&stage, "Forget what you did with this paper?"));
    assert!(!theatre.studio.has(&stage, "Remove both"), "there is no file to remove");
    theatre.studio.photograph(&stage, "papers-list-forget");
    theatre.studio.click(&stage, "Forget it");
    theatre.until(&stage, "nothing is left", |window, _| window.find_all_by_label(forget).is_empty());
    assert!(kept_records(&theatre).is_empty());
}
