//! What a paper is, before it is read.

mod support;

use gpui::{px, size, test::TestQueryExt as _};
use keating_contracts::paper::Progress;
use keating_frame::{Place, stage::Theatre};
use keating_kit::{Choices, TextScale};
use serde_json::json;

const TITLE: &str = "Keating: A Metaharness for Agency-Preserving AI Instruction";

fn record(theatre: &Theatre) -> Progress {
    Progress::read(theatre.memory.get("keating-db/papers", "keating:metaharness").expect("a record"))
        .expect("it is one")
}

#[test]
fn a_guess_is_kept_and_nobody_marks_it() {
    let mut theatre = support::theatre();
    let stage = theatre.open(Place::new("papers", "keating/metaharness"), size(px(1280.0), px(860.0)));
    theatre.until(&stage, "the paper", |window, _| !window.find_all_by_label("Read").is_empty());
    theatre.studio.click(&stage, "About");
    assert!(
        theatre.studio.has(&stage, "Its licence is not known here. Keating keeps this copy on your computer only.")
    );
    theatre.studio.photograph_both(&stage, "papers-about-own");
    theatre.studio.click(&stage, "Your guess");
    theatre.studio.write(&stage, "That a tutor is hard to measure");
    theatre.studio.click(&stage, "Keep my guess");
    assert!(theatre.studio.has(&stage, "That a tutor is hard to measure"));
    let memory = theatre.memory.clone();
    theatre.until(&stage, "it is saved", |_, _| memory.get("keating-db/papers", "keating:metaharness").is_some());
    assert_eq!(record(&theatre).expected(), Some(("That a tutor is hard to measure", false)));
    assert_eq!(record(&theatre).value()["title"], json!(TITLE));
}

/// A paper that somebody prepared, when its file is at hand: `KEATING_PAPER_FILES` names a folder with the PDFs of the index.
#[test]
fn a_prepared_paper() {
    let Some(file) = support::prepared("weinstein-2018") else { return };
    let mut theatre = support::theatre();
    let stage = theatre.open(Place::new("papers", "doi/10.1186/s41235-017-0087-y"), size(px(1280.0), px(1000.0)));
    theatre.until(&stage, "no network", |window, _| !window.find_all_by_label("Choose the PDF").is_empty());
    theatre.studio.photograph_both(&stage, "papers-failure");
    theatre.studio.click(&stage, "Open its page");
    assert_eq!(theatre.visited.borrow().as_slice(), ["https://doi.org/10.1186/s41235-017-0087-y"]);
    support::drop_file(&mut theatre, &stage, file);
    theatre.until(&stage, "the paper", |window, _| !window.find_all_by_label("Keep my guess").is_empty());
    theatre.studio.photograph_both(&stage, "papers-about");
    let narrow = theatre.open(Place::new("papers", "doi/10.1186/s41235-017-0087-y"), size(px(760.0), px(1000.0)));
    theatre.until(&narrow, "the paper", |window, _| !window.find_all_by_label("Keep my guess").is_empty());
    theatre.studio.photograph(&narrow, "papers-about-narrow");
    theatre.studio.choose(&narrow, Choices { text_scale: TextScale::Larger, ..Choices::default() });
    theatre.studio.photograph(&narrow, "papers-about-large");
}
