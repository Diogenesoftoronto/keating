//! The films: the shelf, one that plays by itself and by keyboard, one that was asked for, and the code beside it.

mod common;

use std::time::Duration;

use common::*;
use gpui::{
    Role,
    base::{ReduceMotionPreference, set_reduce_motion_preference},
    test::TestQueryExt as _,
};
use keating_frame::{
    Shell,
    stage::{Line, Play, Theatre, last_answer},
};
use keating_kit::studio::Stage;
use serde_json::json;

const KY: &str = "https://github.com/sindresorhus/ky";
const WHOLE: &str = "How ky works, ";

/// The first name on the page that begins like this.
#[track_caller]
fn named(theatre: &mut Theatre, stage: &Stage<Shell>, begins: &str) -> String {
    let found = theatre.studio.act(stage, |window, _| {
        window.elements().iter().filter_map(|one| one.label()).find(|name| name.starts_with(begins)).map(str::to_owned)
    });
    found.unwrap_or_else(|| panic!("nothing begins with “{begins}” in\n{}", theatre.studio.names(stage).join("\n")))
}

fn time(theatre: &mut Theatre, stage: &Stage<Shell>) -> f32 {
    let name = named(theatre, stage, "Position in the film, ");
    let (minutes, seconds) = name.rsplit(' ').next().unwrap().split_once(':').unwrap();
    minutes.parse::<f32>().unwrap() * 60.0 + seconds.parse::<f32>().unwrap()
}

/// The number of the chapter on screen, from one.
fn chapter(theatre: &mut Theatre, stage: &Stage<Shell>) -> usize {
    let names = chapters(theatre, stage);
    let now = names.iter().find(|name| name.ends_with(", on screen now")).expect("a chapter is on screen");
    now.split('.').next().unwrap().parse().unwrap()
}

fn chapters(theatre: &mut Theatre, stage: &Stage<Shell>) -> Vec<String> {
    theatre.studio.act(stage, |window, _| {
        window
            .find_all_by_role(Role::Button)
            .iter()
            .filter_map(|one| one.label())
            .filter(|name| name.split_once(". ").is_some_and(|(number, _)| number.parse::<usize>().is_ok()))
            .map(str::to_owned)
            .collect()
    })
}

fn move_freely(theatre: &mut Theatre, stage: &Stage<Shell>) {
    theatre.studio.act(stage, |_, cx| set_reduce_motion_preference(ReduceMotionPreference::Allow, cx));
}

fn shelf(theatre: &mut Theatre, size: gpui::Size<gpui::Pixels>) -> Stage<Shell> {
    let stage = theatre.open(at(KY), size);
    wait_for(theatre, &stage, "Look at one month");
    press(theatre, &stage, Role::Tab, "Films");
    wait_for(theatre, &stage, "One for each part of the course");
    stage
}

#[test]
fn the_shelf_leads_to_a_film_that_is_steered_by_hand() {
    let mut theatre = theatre();
    let stage = shelf(&mut theatre, wide());

    picture(&mut theatre, &stage, "code-films");
    let whole = named(&mut theatre, &stage, WHOLE);
    press(&mut theatre, &stage, Role::Button, &whole);
    wait_for(&mut theatre, &stage, "Playback");

    picture(&mut theatre, &stage, "code-film-start");
    let count = chapters(&mut theatre, &stage).len();
    assert!(count > 5, "{count}");

    // Motion is reduced here: each chapter is one still picture, and the film goes from one to the next.
    for at in 1..=count {
        let one = chapters(&mut theatre, &stage)[at - 1].clone();
        press(&mut theatre, &stage, Role::Button, &one);
        assert_eq!(chapter(&mut theatre, &stage), at);
        picture(&mut theatre, &stage, &format!("code-film-{at:02}"));
    }
}

#[test]
fn a_film_plays_and_is_heard_by_every_key() {
    let mut theatre = theatre();
    let stage = shelf(&mut theatre, wide());
    move_freely(&mut theatre, &stage);
    let whole = named(&mut theatre, &stage, WHOLE);
    press(&mut theatre, &stage, Role::Button, &whole);
    wait_for(&mut theatre, &stage, "Playback");
    // Space works on entry, before a learner has clicked the picture or a control.
    theatre.studio.press(&stage, "space");
    assert!(theatre.studio.has(&stage, "Pause"));
    theatre.studio.press(&stage, "space");
    assert!(theatre.studio.has(&stage, "Play"));
    // Clicking the picture also starts the film. The buttons keep their own key bindings.
    let screen = theatre.studio.act(&stage, |window, _| {
        window
            .find_all_by_role(Role::Image)
            .iter()
            .filter_map(|one| one.label())
            .find(|name| name.ends_with(", the film"))
            .expect("the film is on screen")
            .to_owned()
    });
    press(&mut theatre, &stage, Role::Image, &screen);
    theatre.studio.wait(&stage, Duration::from_secs(4));
    let four = time(&mut theatre, &stage);
    assert!((3.0..=5.0).contains(&four), "{four}");
    theatre.studio.photograph(&stage, "code-film-playing");
    theatre.studio.press(&stage, "space");
    assert!(theatre.studio.has(&stage, "Play"));
    theatre.studio.wait(&stage, Duration::from_secs(2));
    assert_eq!(time(&mut theatre, &stage), four, "it stands still");
    theatre.studio.press(&stage, "right");
    assert_eq!(time(&mut theatre, &stage), four + 5.0);
    theatre.studio.press(&stage, "left");
    assert_eq!(time(&mut theatre, &stage), four);
    let here = chapter(&mut theatre, &stage);
    theatre.studio.press(&stage, "n");
    theatre.studio.press(&stage, "n");
    assert_eq!(chapter(&mut theatre, &stage), here + 2);
    theatre.studio.press(&stage, "p");
    assert_eq!(chapter(&mut theatre, &stage), here + 1);

    // Twice as fast is twice as far.
    press(&mut theatre, &stage, Role::Button, "Speed: 1×");
    press(&mut theatre, &stage, Role::MenuItem, "2×");
    let before = time(&mut theatre, &stage);
    press(&mut theatre, &stage, Role::Button, "Play");
    theatre.studio.wait(&stage, Duration::from_secs(3));
    let after = time(&mut theatre, &stage);
    assert!((after - before - 6.0).abs() <= 1.0, "{before} to {after}");
    press(&mut theatre, &stage, Role::Button, "Pause");

    // Every word is there to read, and the captions can be put away.
    press(&mut theatre, &stage, Role::Tab, "Transcript");
    picture(&mut theatre, &stage, "code-film-transcript");
    theatre.studio.press(&stage, "c");
    theatre.studio.photograph(&stage, "code-film-no-captions");

    // End belongs to the position slider. The player reports a chapter once it has stayed on screen.
    let slider = named(&mut theatre, &stage, "Position in the film, ");
    press(&mut theatre, &stage, Role::Slider, &slider);
    theatre.studio.press(&stage, "end");
    theatre.studio.wait(&stage, Duration::from_millis(200));
    press(&mut theatre, &stage, Role::Button, "Films");
    wait_for(&mut theatre, &stage, &format!("{whole}, watched"));
    picture(&mut theatre, &stage, "code-films-watched");
}

#[test]
fn a_film_that_was_asked_for_stays_and_has_its_code_beside_it() {
    let play = Play(vec![
        Line::Then(|step| {
            let tools: Vec<_> = step.tools.iter().map(|tool| tool.name.as_str()).collect();
            assert!(tools.contains(&"make_film"), "{tools:?}");
            assert!(step.system.contains("can be a film"));
            Line::Use(
                "make_film",
                json!({
                    "title": "Which bed needs water",
                    "opening": "How does Garden know which bed is thirsty?",
                    "steps": [
                        { "title": "Every bed is asked", "path": "src/main.ts", "start_line": 4, "end_line": 7,
                          "why": "The function `thirsty` goes through all `beds`. It asks `isThirsty` about each one, and keeps the names." },
                        { "title": "The plant decides", "path": "src/water.ts", "start_line": 3, "end_line": 8,
                          "why": "Here `isThirsty` looks up how long a plant can stand it. Herbs get 2 days, and a cactus gets 14." },
                        { "title": "A bed knows how dry it is", "path": "src/beds.ts", "start_line": 1, "end_line": 7,
                          "why": "A `Bed` has a name, a plant, and the days since it was watered." },
                    ],
                    "question": "Why does a cactus not need a rule of its own?",
                    "answer": "Because `DAYS` has a number for each plant.",
                }),
            )
        }),
        Line::Then(|step| {
            let told: String = step.messages.last().into_iter().flat_map(|message| message.texts()).collect();
            assert!(told.contains("The film is made and is on the learner's screen"), "{told}");
            Line::Say("Watch what `isThirsty` looks at.")
        }),
    ]);
    let mut theatre = with_tutor(play);
    theatre.connect();
    let folder = garden(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "What it is");
    press(&mut theatre, &stage, Role::Tab, "Films");
    wait_for(&mut theatre, &stage, "Ask for a film");
    theatre.studio.click(&stage, "Ask for a film of your own");
    theatre.studio.write(&stage, "how a bed gets thirsty");
    picture(&mut theatre, &stage, "code-films-ask");
    theatre.studio.press(&stage, "enter");
    wait(&mut theatre, &stage, "the answer", |_, cx| last_answer(cx).starts_with("Watch what"));
    wait_for(&mut theatre, &stage, "Playback");
    picture(&mut theatre, &stage, "code-film-asked");
    theatre.studio.press(&stage, "escape");
    wait(&mut theatre, &stage, "it is closed", |window, _| !has(window, "Guide me"));

    // The code goes along with the film.
    let of = chapters(&mut theatre, &stage);

    let place = |words: &str| of.iter().find(|name| name.contains(words)).unwrap().clone();
    press(&mut theatre, &stage, Role::Button, &place("Every bed is asked"));
    press(&mut theatre, &stage, Role::Button, "Open the code beside it");
    wait_for(&mut theatre, &stage, "isThirsty(bed)");
    picture(&mut theatre, &stage, "code-film-beside");
    press(&mut theatre, &stage, Role::Button, &place("The plant decides"));
    wait_for(&mut theatre, &stage, "DAYS[bed.plant]");

    // With code beside the player, the chapters sit below the picture and push the question below the fold.
    theatre.studio.scroll(&stage, "Playback", gpui::px(720.0));
    let check = "The question at the end, and its answer";
    press(&mut theatre, &stage, Role::Button, check);
    wait_for(&mut theatre, &stage, "has a number for each plant");
    theatre.studio.scroll(&stage, check, gpui::px(240.0));
    picture(&mut theatre, &stage, "code-film-check");

    // It is on the shelf from now on, until it is deleted.
    press(&mut theatre, &stage, Role::Button, "Films");
    wait_for(&mut theatre, &stage, "You asked for");
    theatre.studio.scroll(&stage, "Ask for a film", gpui::px(360.0));
    picture(&mut theatre, &stage, "code-films-asked");
    let card = named(&mut theatre, &stage, "Which bed needs water");
    press(&mut theatre, &stage, Role::Button, &card);
    wait_for(&mut theatre, &stage, "Playback");
    press(&mut theatre, &stage, Role::Button, "Delete this film");
    wait_for(&mut theatre, &stage, "Ask for a film");
    assert!(!says(&stage, &mut theatre, "You asked for"));
    // The way back leads to a film that is not there any more.
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "That film is not here");
    picture(&mut theatre, &stage, "code-film-gone");
}

#[test]
fn a_film_fits_a_narrow_window_and_large_letters() {
    let mut theatre = theatre();
    let stage = shelf(&mut theatre, narrow());
    picture(&mut theatre, &stage, "code-films-narrow");
    large(&mut theatre, &stage, "code-films-narrow-large");
    let whole = named(&mut theatre, &stage, WHOLE);
    press(&mut theatre, &stage, Role::Button, &whole);
    wait_for(&mut theatre, &stage, "Playback");
    theatre.studio.press(&stage, "n");
    press(&mut theatre, &stage, Role::Button, "Next chapter");
    picture(&mut theatre, &stage, "code-film-narrow");
    large(&mut theatre, &stage, "code-film-narrow-large");
}
