//! Texts, pictures, recordings and films that belong to a lesson.

mod bench;

use std::{cell::RefCell, path::Path, rc::Rc};

use bench::Bench;
use gpui::{App, SharedString, Task, px};
use keating_contracts::activity::Deed;
use keating_kit::picture::{Pictures, set_pictures};
use serde_json::{Value, json};

const TIDE: &str = "https://upload.wikimedia.org/tides/high-tide.png";

fn resource(title: &str, more: Value) -> Value {
    let mut resource = json!({ "id": title.replace(' ', "-"), "title": title });
    resource.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    resource
}

fn picture(title: &str, address: &str) -> Value {
    json!({ "type": "image", "id": "picture", "alt": "The head of Keating Bot",
        "resource": resource(title, json!({ "format": "uri", "uri": address })) })
}

/// The web of this test. It answers everything but the first question with a picture.
struct Web {
    asked: Rc<RefCell<Vec<String>>>,
    welcome: RefCell<Vec<String>>,
}

impl Pictures for Web {
    fn site(&self, address: &str) -> Option<String> {
        keating_core::picture::site(address)
    }

    fn fetch(&self, address: &str, _: &mut App) -> Task<Result<Vec<u8>, SharedString>> {
        self.asked.borrow_mut().push(address.to_owned());
        if self.asked.borrow().len() == 1 {
            return Task::ready(Err("The site did not send it.".into()));
        }
        let file = "../../../../web/public/brand/mascot-head.png";
        Task::ready(Ok(std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap()))
    }

    fn is_welcome(&self, site: &str, _: &App) -> bool {
        self.welcome.borrow().iter().any(|known| known == site)
    }

    fn welcome(&self, site: &str, _: &mut App) {
        self.welcome.borrow_mut().push(site.to_owned());
    }
}

/// What is asked of the web from now on.
fn web(bench: &mut Bench) -> Rc<RefCell<Vec<String>>> {
    let asked = Rc::<RefCell<Vec<String>>>::default();
    let web = Web { asked: asked.clone(), welcome: RefCell::default() };
    bench.theatre.studio.act(&bench.stage, |_, cx| set_pictures(web, cx));
    asked
}

#[test]
fn a_picture_waits_until_the_learner_asks_for_it() {
    let second = "https://upload.wikimedia.org/tides/low-tide.png";
    let mut bench = Bench::new(json!([picture("High tide", TIDE)]), px(520.0));
    let asked = web(&mut bench);
    bench.expect("A picture from upload.wikimedia.org");
    bench.expect("The head of Keating Bot");
    assert!(asked.borrow().is_empty());
    bench.photograph("activities-picture-asks");
    bench.click("Show it");
    bench.expect("The picture could not be loaded. The site did not send it.");
    bench.click("Try again");
    assert_eq!(*asked.borrow(), [TIDE, TIDE]);
    assert!(!bench.has("Try again"));
    bench.photograph("activities-picture");
    bench.click("Save to Materials");
    bench.expect("Saved to Materials");
    let deed = bench.table(|table| table.work.receipts().last().unwrap().action.deed.clone());
    assert_eq!(deed, Deed::SaveArtifact);

    // The next one of a welcome site comes by itself.
    let mut bench = Bench::new(json!([picture("Low tide", second)]), px(520.0));
    let asked = web(&mut bench);
    bench.click("Always from this site");
    bench.click("Try again");
    assert_eq!(*asked.borrow(), [second, second]);
    let text = format!("Now look at this:\n\n![High tide at noon]({TIDE})\n\nAnd so on.");
    let mut lesson = Bench::new(json!([{ "type": "markdown", "id": "text", "markdown": text }]), px(420.0));
    let asked = web(&mut lesson);
    lesson.expect("A picture from upload.wikimedia.org");
    lesson.expect("High tide at noon");
    lesson.click("Always from this site");
    lesson.click("Try again");
    assert_eq!(*asked.borrow(), [TIDE, TIDE]);
    lesson.photograph("activities-picture-in-a-text");
}

#[test]
fn pictures_from_nowhere_are_described() {
    for address in ["https://pictures.invalid/tide.png", "https://127.0.0.1/tide.png", "artifact:tide"] {
        let mut bench = Bench::new(json!([picture("Tide", address)]), px(260.0));
        let asked = web(&mut bench);
        bench.expect("This picture is not available here.");
        bench.expect("The head of Keating Bot");
        assert!(!bench.has("Show it") && asked.borrow().is_empty(), "{address}");
    }
}

#[test]
fn texts_are_read_here_and_the_rest_in_the_browser() {
    let text = "# Tides\nThe Moon pulls the **near** side more.";
    let page = "https://tides.example.org/film";
    let nodes = json!([
        { "type": "artifact", "id": "text", "resource":
            resource("The first page", json!({ "format": "markdown", "content": text, "uri": page })) },
        { "type": "artifact", "id": "table", "resource":
            resource("Heights", json!({ "format": "text", "content": "noon   2.1 m\nnight  1.9 m" })) },
        { "type": "media", "id": "film", "kind": "video", "resource":
            resource("A day at the coast", json!({ "format": "uri", "uri": page })) },
        { "type": "media", "id": "talk", "kind": "audio", "resource":
            resource("A talk", json!({ "format": "uri", "uri": "https://talks.invalid/tides.mp3" })) },
    ]);
    let mut bench = Bench::new(nodes, px(640.0));
    bench.expect("noon   2.1 m\nnight  1.9 m");
    bench.expect("Your browser plays this film.");
    bench.expect("This is not available here. The lesson can go on without it.");
    bench.photograph("activities-resources");
    bench.click("Watch in the browser");
    bench.click("Open in the browser");
    assert_eq!(*bench.theatre.visited.borrow(), [page, page]);
}
