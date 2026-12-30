//! The first page: what can be opened, what goes wrong, and what was begun the next day.

mod common;

use common::*;
use serde_json::json;

const FIELD: &str = "A public repository on GitHub, Tangled or Radicle";
const PROGRESS: &str = "keating-codebases/progress";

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
    wait_for(&mut theatre, &stage, "Removing the code leaves what you read and answered");
    picture(&mut theatre, &stage, "code-list-remove");
    theatre.studio.click(&stage, "Remove the code");
    wait(&mut theatre, &stage, "the copy is gone", |window, _| !there(window, "Remove karpathy/micrograd"));
}

#[test]
fn what_was_done_stays_without_the_code_until_it_is_forgotten() {
    let mut theatre = theatre();
    let record =
        |key: &str, at: u64| json!({ "version": 1, "key": key, "studiedAt": at, "stops": {}, "questions": {} });
    for (key, at) in [("ada/garden", 2_u64), ("local/orchard", 1)] {
        theatre.memory.set(PROGRESS, key, record(key, at));
    }
    let stage = theatre.open(at(""), wide());
    wait_for(&mut theatre, &stage, "ada/garden. Begun. The code is not on this device.");
    picture(&mut theatre, &stage, "code-list-records");
    theatre.studio.click(&stage, "Forget what you did with ada/garden");
    wait_for(&mut theatre, &stage, "goes for good");
    assert!(!theatre.studio.has(&stage, "Remove both"), "there is no code to remove");
    theatre.studio.click(&stage, "Forget it");
    wait(&mut theatre, &stage, "it is forgotten", |window, _| !there(window, "ada/garden"));
    assert!(says(&stage, &mut theatre, "local/orchard"));
    assert!(theatre.memory.get(PROGRESS, "ada/garden").is_none());

    // Both at once: the code, and what was done with it.
    theatre.studio.click(&stage, "karpathy/micrograd");
    wait_for(&mut theatre, &stage, "Overview");
    theatre.memory.set(PROGRESS, "karpathy/micrograd", record("karpathy/micrograd", 3));
    theatre.studio.click(&stage, "Codebases");
    wait_for(&mut theatre, &stage, "Carry on");
    theatre.studio.click(&stage, "Remove karpathy/micrograd from this device");
    wait_for(&mut theatre, &stage, "Removing the code leaves");
    theatre.studio.click(&stage, "Remove both");
    wait(&mut theatre, &stage, "nothing of it is left", |window, _| {
        !there(window, "Remove karpathy/micrograd") && !there(window, "Forget what you did with karpathy")
    });
    assert!(theatre.memory.get(PROGRESS, "karpathy/micrograd").is_none());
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
    // This one takes long enough to be stopped.
    let long = workshop(&theatre);
    theatre.studio.click(&stage, FIELD);
    theatre.studio.write(&stage, &long.display().to_string());
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "How far it is");
    theatre.studio.click(&stage, "Stop");
    wait_for(&mut theatre, &stage, "Worth reading");
    // Stop opens a fresh shelf. Give it the path again before retrying.
    theatre.studio.click(&stage, FIELD);
    theatre.studio.write(&stage, &long.display().to_string());
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "How far it is");
    picture(&mut theatre, &stage, "code-opening");

    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "Overview");
    picture(&mut theatre, &stage, "code-overview-folder");
    println!("{}", theatre.studio.names(&stage).join("\n"));
}
