//! What the tests of the course and of practice share.
#![allow(dead_code)]

use gpui::{
    App, InputEvent as _, MouseButton, Pixels, Role, ScrollDelta, ScrollEvent, Size, Window, point,
    px, size,
    test::{TestEventExt as _, TestQueryExt as _},
};
use keating_frame::{
    Place, Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_codebases::SCREEN;
use serde_json::Value;
use keating_tutor::answers::Answers;

pub static SCREENS: [Screen; 1] = [SCREEN];

/// The window of the web app's pictures.
pub fn wide() -> Size<Pixels> {
    size(px(1280.0), px(860.0))
}

pub fn narrow() -> Size<Pixels> {
    size(px(760.0), px(860.0))
}

pub fn theatre() -> Theatre {
    with_tutor(Script(Vec::new()))
}

pub fn with_tutor(tutor: impl Answers + 'static) -> Theatre {
    keating_screen_codebases::bring(keating_screen_codebase_course::VIEWS);
    Theatre::new(tutor, &SCREENS)
}

pub fn at(link: &str) -> Place {
    Place::new(SCREEN.path, link.to_owned())
}

pub fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

/// Whether something on the page has a name with this in it.
pub fn there(window: &Window, words: &str) -> bool {
    window.elements().iter().filter_map(|element| element.label()).any(|name| name.contains(words))
}

pub fn says(stage: &Stage<Shell>, theatre: &mut Theatre, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| there(window, words))
}

/// Waits for the reader, which has to start and to read a whole repository on a computer that may be busy.
#[track_caller]
pub fn wait(theatre: &mut Theatre, stage: &Stage<Shell>, what: &str, is_so: impl Fn(&Window, &App) -> bool) {
    for _ in 0..4_000 {
        if theatre.studio.act(stage, |window, cx| is_so(window, cx)) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
        theatre.studio.wait(stage, std::time::Duration::from_millis(10));
    }
    theatre.until(stage, what, |window, cx| is_so(window, cx));
}

#[track_caller]
pub fn wait_for(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    wait(theatre, stage, name, |window, _| there(window, name));
}

/// The window as it is now, in light and dark, and in light with larger text.
pub fn picture(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    theatre.studio.photograph_both(stage, name);
    theatre.studio.choose(stage, Choices { scheme: Scheme::Light, ..Choices::default() });
}

pub fn large(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    let choices = Choices { scheme: Scheme::Light, text_scale: TextScale::Larger, ..Choices::default() };
    theatre.studio.choose(stage, choices);
    theatre.studio.photograph(stage, name);
    theatre.studio.choose(stage, Choices { scheme: Scheme::Light, ..Choices::default() });
}

/// Presses what has this name and this role. A title may be named like the button that leads to it.
#[track_caller]
pub fn press(theatre: &mut Theatre, stage: &Stage<Shell>, role: Role, name: &str) {
    theatre.studio.act(stage, |window, cx| {
        let found = window.find_all_by_role(role).into_iter().find(|element| element.label() == Some(name));
        let place = found.unwrap_or_else(|| panic!("no {role:?} “{name}”")).bounds().center();
        window.pointer_move(place, None, cx);
        window.pointer_down(place, MouseButton::Left, cx);
        window.pointer_up(place, MouseButton::Left, cx);
    });
}


/// Scrolls the page until something on it can be pressed, and presses it.
#[track_caller]
pub fn reach(theatre: &mut Theatre, stage: &Stage<Shell>, role: Role, name: &str) {
    for _ in 0..40 {
        let left = theatre.studio.act(stage, |window, _| {
            let found = window.find_all_by_role(role).into_iter().find(|element| element.label() == Some(name));
            let bounds = found.unwrap_or_else(|| panic!("no {role:?} “{name}”")).bounds();
            let height = window.viewport_size().height;
            match () {
                () if bounds.bottom() > height - px(24.0) => Some(px(-160.0)),
                () if bounds.top() < px(150.0) && bounds.bottom() < height / 2.0 => Some(px(160.0)),
                () => None,
            }
        });
        let Some(by) = left else { break };
        let before = place_of(theatre, stage, role, name);
        theatre.studio.act(stage, |window, cx| {
            let middle = window.find_all_by_role(Role::Article).into_iter().next().expect("a page").bounds().center().x;
            let at = point(middle, window.viewport_size().height / 2.0);
            let delta = ScrollDelta::Pixels(point(px(0.0), by));
            window.dispatch_event(ScrollEvent { position: at, delta, ..Default::default() }.to_platform_input(), cx);
        });
        if place_of(theatre, stage, role, name) == before {
            break;
        }
    }
    press(theatre, stage, role, name);
}

fn place_of(theatre: &mut Theatre, stage: &Stage<Shell>, role: Role, name: &str) -> Option<Pixels> {
    theatre.studio.act(stage, |window, _| {
        let found = window.find_all_by_role(role).into_iter().find(|element| element.label() == Some(name));
        found.map(|element| element.bounds().top())
    })
}

/// Everything that has a role and a name, for looking at in the output of a test.
pub fn all(theatre: &mut Theatre, stage: &Stage<Shell>) -> String {
    theatre.studio.names(stage).join("\n")
}

/// A small project whose course is always the same: `test/fixtures/codebase/notes-repository.ts`.
pub fn jotter(theatre: &Theatre) -> std::path::PathBuf {
    let from = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../test/fixtures/codebase/notes-repository.ts");
    let folder = theatre.folder().join("jotter");
    let script = "
        const { NOTES } = await import(process.argv[1]);
        const { mkdirSync, writeFileSync } = await import('node:fs');
        const { dirname, join } = await import('node:path');
        for (const [path, text] of Object.entries(NOTES)) {
            const file = join(process.argv[2], path);
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, text);
        }";
    let done = std::process::Command::new("node")
        .args(["--no-warnings", "--input-type=module", "-e", script])
        .args([&from, &folder])
        .output()
        .expect("node is there");
    assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
    folder
}

/// Opens that project at its course.
pub fn open_jotter(theatre: &mut Theatre, size: Size<Pixels>) -> Stage<Shell> {
    let folder = jotter(theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), size);
    to_course(theatre, &stage);
    stage
}

/// Presses the name of a view. It can have a count behind it.
#[track_caller]
pub fn view(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    wait(theatre, stage, name, |window, _| tab(window, name).is_some());
    let label = theatre.studio.act(stage, |window, _| tab(window, name)).expect("the view is in the row");
    press(theatre, stage, Role::Tab, &label);
}

fn tab(window: &Window, name: &str) -> Option<String> {
    let tabs = window.find_all_by_role(Role::Tab);
    let label = tabs.iter().filter_map(|tab| tab.label()).find(|label| label.starts_with(name))?;
    Some(label.to_owned())
}

#[track_caller]
pub fn to_course(theatre: &mut Theatre, stage: &Stage<Shell>) {
    view(theatre, stage, "Course");
    wait_for(theatre, stage, "What to do next");
}

/// The learner's record of the only codebase that was opened.
pub fn record(theatre: &mut Theatre) -> Value {
    let store = theatre.studio.cx.update(|cx| keating_frame::ActiveKeating::keating(cx).store.clone());
    let all = theatre.run(async move { store.codebases().all_progress().await });
    all.expect("the store in memory opens").into_iter().next().expect("a record")
}

/// What the rest of Keating keeps of one kind, once there are so many of it.
pub fn history(theatre: &mut Theatre, kind: &str, count: usize) -> Vec<Value> {
    for _ in 0..500 {
        let store = theatre.studio.cx.update(|cx| keating_frame::ActiveKeating::keating(cx).store.clone());
        let kind = kind.to_owned();
        let all = theatre.run(async move { store.learning().all(&kind).await }).expect("the store opens");
        if all.len() >= count {
            return all;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    panic!("there are not {count} of {kind}");
}
