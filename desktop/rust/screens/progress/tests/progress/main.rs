//! The screen as a learner uses it, with a store in memory and without a window.

mod activity;
mod learner;
mod results;
mod teaching;

use std::sync::Mutex;

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_progress::SCREEN;

/// The lesson that was opened last. This stands in for the screen of lessons.
static OPENED: Mutex<Vec<String>> = Mutex::new(Vec::new());

mod stand_in {
    use gpui::{Context, IntoElement, ParentElement as _, Render, Window, div};

    pub struct Page(pub String);

    impl Render for Page {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().child(keating_kit::words(self.0.clone()))
        }
    }
}

const fn stand_in(path: &'static str) -> Screen {
    Screen {
        path,
        name: "Another screen",
        glyph: keating_kit::Glyph::Message,
        keys: None,
        open: |detail, _, cx| {
            use gpui::AppContext as _;
            OPENED.lock().unwrap().push(detail.to_owned());
            let words = format!("Another screen with {detail}");
            cx.new(|_| stand_in::Page(words)).into()
        },
    }
}

static SCREENS: [Screen; 4] = [stand_in("lesson"), SCREEN, stand_in("review"), stand_in("settings")];

const DAY: i64 = 86_400_000;
/// 24 August 2026 at noon, a Monday.
const NOW: i64 = 1_787_572_800_000;

/// The app of somebody who has not done anything yet.
fn theatre() -> Theatre {
    let theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    theatre.memory.set_time(NOW);
    theatre
}

/// Saves lessons as the app does.
fn save(theatre: &mut Theatre, sessions: Vec<keating_contracts::session::Session>) {
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    for session in sessions {
        theatre.run(store.sessions().save(session)).unwrap();
    }
}

fn open(theatre: &mut Theatre, detail: &str, width: f32, height: f32) -> Stage<Shell> {
    theatre.open(Place::new("usage", detail.to_owned()), size(px(width), px(height)))
}

fn starts(window: &Window, words: &str) -> bool {
    window.elements().iter().filter_map(|element| element.label()).any(|label| label.starts_with(words))
}

#[track_caller]
fn sees(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    theatre.until(stage, words, |window, _| starts(window, words));
}

/// Whether something on the page begins with these words.
fn starts_on(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) -> bool {
    theatre.studio.act(stage, |window, _| starts(window, words))
}

/// Presses what begins with these words.
#[track_caller]
fn press(theatre: &mut Theatre, stage: &Stage<Shell>, words: &str) {
    let label = theatre.studio.act(stage, |window, _| {
        let elements = window.elements();
        elements.iter().filter_map(|element| element.label()).find(|label| label.starts_with(words)).map(str::to_owned)
    });
    let label = label.unwrap_or_else(|| panic!("nothing on the page begins with {words}"));
    theatre.studio.click(stage, &label);
}
