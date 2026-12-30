//! The first page: what can be opened, what goes wrong, and what was begun the next day.

mod common;

use common::*;

const FIELD: &str = "A public repository on GitHub, Tangled or Radicle";

#[test]
fn a_ready_repository_opens_and_is_there_to_carry_on() {
    let mut theatre = theatre();
    let stage = theatre.open(at(""), wide());
    wait_for(&mut theatre, &stage, "micrograd");
    picture(&mut theatre, &stage, "code-list");
    large(&mut theatre, &stage, "code-list-large");

    theatre.studio.click(&stage, "Python");
    assert!(theatre.studio.has(&stage, "karpathy/micrograd"));
    assert!(!theatre.studio.has(&stage, "antirez/kilo"), "only what is written in Python is left");

    theatre.studio.click(&stage, "karpathy/micrograd");
    wait_for(&mut theatre, &stage, "Overview");
    assert!(says(&stage, &mut theatre, "GitHub · Python · 8 files · 7bc720e"));

    theatre.studio.click(&stage, "Codebases");
    wait_for(&mut theatre, &stage, "Carry on");
    let stage = theatre.open(at(""), narrow());
    wait_for(&mut theatre, &stage, "Carry on");
    picture(&mut theatre, &stage, "code-list-begun-narrow");

    theatre.studio.click(&stage, "Remove karpathy/micrograd from this device");
    wait_for(&mut theatre, &stage, "What you read and answered stays");
    picture(&mut theatre, &stage, "code-list-remove");
    theatre.studio.click(&stage, "Remove it");
    wait(&mut theatre, &stage, "the copy is gone", |window, _| !there(window, "Carry on"));
}

#[test]
fn what_cannot_be_opened_says_why() {
    let mut theatre = theatre();
    let stage = theatre.open(at(""), wide());
    wait_for(&mut theatre, &stage, "Worth reading");
    theatre.studio.click(&stage, FIELD);
    theatre.studio.write(&stage, "example.org/some/page");
    theatre.studio.press(&stage, "enter");
    wait(&mut theatre, &stage, "a sentence about the link", |window, _| !there(window, "Paste github.com/owner/name"));
    picture(&mut theatre, &stage, "code-list-problem");

    let folder = theatre.folder().join("nothing-here");
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "All codebases");
    picture(&mut theatre, &stage, "code-failed");
    theatre.studio.click(&stage, "All codebases");
    wait_for(&mut theatre, &stage, "Worth reading");
}

#[test]
fn a_folder_opens_by_its_path_and_can_be_stopped() {
    let mut theatre = theatre();
    let folder = garden(&theatre);
    let stage = theatre.open(at(""), wide());
    wait_for(&mut theatre, &stage, "Worth reading");
    theatre.studio.click(&stage, FIELD);
    theatre.studio.write(&stage, &folder.display().to_string());
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "How far it is");
    picture(&mut theatre, &stage, "code-opening");
    theatre.studio.click(&stage, "Stop");
    wait_for(&mut theatre, &stage, "Worth reading");

    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "Overview");
    picture(&mut theatre, &stage, "code-overview-folder");
    println!("{}", theatre.studio.names(&stage).join("\n"));
}
