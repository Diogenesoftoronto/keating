//! Reopen two local copies through a fresh, real reader. No provider or network is involved.

use std::{fs, path::PathBuf};

use gpui::{px, size, test::TestQueryExt as _};
use keating_core::{
    environment,
    folders::{DataFolder, Resources},
    reader::Reader,
};
use keating_frame::{
    ActiveKeating as _, Place, Screen,
    stage::{Script, Theatre},
};
use keating_screen_arcade::{SCREEN, init};
use serde_json::{Value, json};

static SCREENS: [Screen; 1] = [SCREEN];

#[test]
fn saved_code_and_paper_can_be_played_without_reopening_the_original_link() {
    let mut theatre = Theatre::new(Script(vec![]), &SCREENS);
    let desktop = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize().unwrap();
    let resources = Resources::new(desktop.join("dist"));
    let data = DataFolder::open(theatre.folder()).unwrap();
    let store = theatre.studio.cx.update(|cx| {
        init(&resources, &data, cx);
        cx.keating().store.clone()
    });
    // Use a copy of the arcade itself, in the test folder, independent of the checkout's Git layout.
    let folder = theatre.folder().join("arcade");
    fs::create_dir(&folder).unwrap();
    for entry in fs::read_dir(desktop.join("../web/src/keating/arcade")).unwrap() {
        let entry = entry.unwrap();
        if entry.path().extension().is_some_and(|ext| ext == "ts") {
            fs::copy(entry.path(), folder.join(entry.file_name())).unwrap();
        }
    }
    let title = theatre.run(async {
        let reader = Reader::new(&resources, &data, &environment::own());
        let plan = store.codebases().reader();
        reader.ask::<Value>("code.begin", json!({ "directory": plan.copies, "ready": plan.ready })).await.unwrap();
        let repo = reader.ask::<Value>("code.open", json!({ "folder": folder })).await.unwrap();
        assert!(repo["stops"].as_u64().unwrap() > 0);
        let file = desktop.join("../web/public/keating-metaharness.pdf");
        let held = reader.ask::<Value>("paper.hold", json!({ "file": file })).await.unwrap();
        let opened = reader.ask::<Value>("paper.open", json!({ "paper": held["paper"] })).await.unwrap();
        opened["paper"]["title"].as_str().unwrap().to_owned()
    });
    let stage = theatre.open(Place::new("arcade", ""), size(px(1120.0), px(1080.0)));
    for (kind, title) in [("repository", "arcade"), ("paper", title.as_str())] {
        let name = format!("Choose {kind} {title}");
        theatre.studio.click(&stage, "Choose material");
        theatre.until(&stage, &name, |window, _| !window.find_all_by_label(&name).is_empty());
        theatre.studio.click(&stage, &name);
        theatre.until(&stage, "the selected study material", |window, _| {
            !window.find_all_by_label(title).is_empty() && !window.find_all_by_label("Play Trace").is_empty()
        });
        theatre.studio.click(&stage, "Play Trace");
        assert!(theatre.studio.has(&stage, "End round"));
        theatre.studio.click(&stage, "End round");
        assert!(theatre.studio.has(&stage, "No answers to save."));
        theatre.studio.click(&stage, "Back to arcade");
    }
}
