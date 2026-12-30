//! The map: into a box and out again, by pointer and by keyboard, and what stands beside it.

mod common;

use std::time::{Duration, Instant};

use common::*;
use gpui::{
    Role,
    base::{ReduceMotionPreference, set_reduce_motion_preference},
    px,
    test::TestQueryExt as _,
};
use keating_frame::{Shell, stage::Theatre};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};

const KY: &str = "https://github.com/sindresorhus/ky";
/// Said by the note of the whole repository, which comes last.
const NOTE: &str = "What stands out";

fn map(theatre: &mut Theatre, size: gpui::Size<gpui::Pixels>) -> Stage<Shell> {
    let stage = theatre.open(at(KY), size);
    wait_for(theatre, &stage, "Look at one month");
    press(theatre, &stage, Role::Tab, "Map");
    wait_for(theatre, &stage, NOTE);
    // The note can appear before the reader has resized the boxes beside it.
    // Until then the centre of a box can still lie under the note.
    wait(theatre, &stage, "the parts fit the map", |window, _| {
        let map = window.find_by_label("Map of the repository").bounds();
        let parts = window.find_by_label("Parts on this level").bounds();
        parts.size.width <= map.size.width + px(1.0)
    });
    stage
}

/// Presses the box whose name for a screen reader begins like this.
#[track_caller]
fn enter(theatre: &mut Theatre, stage: &Stage<Shell>, begins: &str) {
    let name = named(theatre, stage, begins);
    press(theatre, stage, Role::Button, &name);
}

#[track_caller]
fn named(theatre: &mut Theatre, stage: &Stage<Shell>, begins: &str) -> String {
    theatre.studio.act(stage, |window, _| {
        let elements = window.elements();
        let found = elements.iter().filter_map(|one| one.label()).find(|label| label.starts_with(begins));
        found.unwrap_or_else(|| panic!("nothing begins with “{begins}”")).to_owned()
    })
}

#[test]
fn a_part_opens_into_its_own_level_and_closes_again() {
    let mut theatre = theatre();
    let stage = map(&mut theatre, wide());
    picture(&mut theatre, &stage, "code-map");

    // By pointer.
    enter(&mut theatre, &stage, "core. ");
    wait_for(&mut theatre, &stage, "constants.ts. ");
    wait_for(&mut theatre, &stage, "What made it this way");
    picture(&mut theatre, &stage, "code-map-core");
    press(&mut theatre, &stage, Role::Button, "Zoom out to ky");
    wait_for(&mut theatre, &stage, "index.ts. ");

    // By keyboard: the box that was open has the focus, the arrow keys go to the next one, Enter looks into it, and
    // Escape goes out again.
    assert_eq!(focused(&mut theatre, &stage), "core");
    theatre.studio.press(&stage, "down");
    assert_eq!(focused(&mut theatre, &stage), "types");
    picture(&mut theatre, &stage, "code-map-keys");
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "hooks.ts. ");
    theatre.studio.press(&stage, "escape");
    wait_for(&mut theatre, &stage, "index.ts. ");
    assert_eq!(focused(&mut theatre, &stage), "types");
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "hooks.ts. ");
}

/// The name of the box that has the keyboard.
#[track_caller]
fn focused(theatre: &mut Theatre, stage: &Stage<Shell>) -> String {
    theatre.studio.act(stage, |window, _| {
        let elements = window.elements();
        let found = elements.iter().rfind(|one| one.focused() == Some(true)).expect("something has the keyboard");
        found.label().unwrap_or_default().split(". ").next().unwrap_or_default().to_owned()
    })
}

#[test]
fn the_deepest_level_is_a_file() {
    let mut theatre = theatre();
    let folder = garden(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "Look at one week");
    press(&mut theatre, &stage, Role::Tab, "Map");
    wait_for(&mut theatre, &stage, "main.ts. ");
    picture(&mut theatre, &stage, "code-map-small");
    enter(&mut theatre, &stage, "main.ts. ");
    wait_for(&mut theatre, &stage, "isThirsty(bed)");
    picture(&mut theatre, &stage, "code-map-file");
    // A name in the code leads to where it is defined, and stays on the map.
    let out = named(&mut theatre, &stage, "Zoom out to ");
    press(&mut theatre, &stage, Role::Button, &out);
    wait_for(&mut theatre, &stage, "water.ts. ");
}

#[test]
fn an_arrow_says_why_it_is_there() {
    let mut theatre = theatre();
    let stage = map(&mut theatre, wide());
    theatre.studio.scroll(&stage, NOTE, px(700.0));
    press(&mut theatre, &stage, Role::Button, "10 arrows");
    let arrow = named(&mut theatre, &stage, "core and utils");
    theatre.studio.click(&stage, &arrow);
    wait_for(&mut theatre, &stage, "Close");
    picture(&mut theatre, &stage, "code-map-arrow");
    println!("---- arrow\n{}", theatre.studio.names(&stage).join("\n"));
    press(&mut theatre, &stage, Role::Button, "Close");
    wait_for(&mut theatre, &stage, NOTE);
}

#[test]
fn the_map_can_show_the_work_the_course_and_no_names() {
    let mut theatre = theatre();
    let stage = map(&mut theatre, wide());
    press(&mut theatre, &stage, Role::RadioButton, "What is changing");
    wait_for(&mut theatre, &stage, "The time the map shows: ");
    picture(&mut theatre, &stage, "code-map-heat");
    let now = named(&mut theatre, &stage, "The time the map shows: ");
    press(&mut theatre, &stage, Role::Slider, &now);
    theatre.studio.press(&stage, "home");
    assert_ne!(named(&mut theatre, &stage, "The time the map shows: "), now);
    picture(&mut theatre, &stage, "code-map-heat-first");

    press(&mut theatre, &stage, Role::RadioButton, "The course");
    wait_for(&mut theatre, &stage, "Stop ");
    picture(&mut theatre, &stage, "code-map-course");

    press(&mut theatre, &stage, Role::RadioButton, "Name the parts");
    wait_for(&mut theatre, &stage, "Which part is which?");
    assert!(!says(&stage, &mut theatre, "constants.ts"), "a picture inside a box gives no name away");
    picture(&mut theatre, &stage, "code-map-blank");
    press(&mut theatre, &stage, Role::Button, "Name of part 1: Name this part");
    press(&mut theatre, &stage, Role::MenuItem, "index.ts");
    press(&mut theatre, &stage, Role::Button, "Check");
    wait_for(&mut theatre, &stage, "in place");
    picture(&mut theatre, &stage, "code-map-graded");
    press(&mut theatre, &stage, Role::Button, "Back to the map");
    wait_for(&mut theatre, &stage, NOTE);
}

#[test]
fn the_map_fits_a_narrow_window_and_large_letters() {
    let mut theatre = theatre();
    let stage = map(&mut theatre, narrow());
    picture(&mut theatre, &stage, "code-map-narrow");
    larger(&mut theatre, &stage, "code-map-narrow-large");
    let stage = map(&mut theatre, wide());
    larger(&mut theatre, &stage, "code-map-large");
}

/// With large letters the reader lays the level out anew.
fn larger(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    let choices = Choices { scheme: Scheme::Light, text_scale: TextScale::Larger, ..Choices::default() };
    theatre.studio.choose(stage, choices);
    for _ in 0..40 {
        std::thread::sleep(Duration::from_millis(25));
        theatre.studio.act(stage, |_, _| ());
    }
    theatre.studio.photograph(stage, name);
}

#[test]
fn a_box_grows_until_it_is_the_level() {
    let mut theatre = theatre();
    let stage = map(&mut theatre, wide());
    theatre.studio.act(&stage, |_, cx| set_reduce_motion_preference(ReduceMotionPreference::Allow, cx));
    enter(&mut theatre, &stage, "core. ");
    // The trail changes when the reader delivers the level, before its boxes fade in.
    wait_for(&mut theatre, &stage, "Zoom out to ky");
    theatre.studio.wait(&stage, Duration::from_millis(150));
    assert!(
        theatre.studio.act(&stage, |window, _| there(window, "index.ts. ") && there(window, "constants.ts. ")),
        "both levels are there on the way"
    );
    theatre.studio.photograph(&stage, "code-map-moving");
    theatre.studio.wait(&stage, Duration::from_secs(2));
    assert!(!says(&stage, &mut theatre, "index.ts. "), "the level before it is gone");
    assert!(says(&stage, &mut theatre, "constants.ts. "), "the new level stays");
    theatre.studio.photograph(&stage, "code-map-moved");
}

/// A repository of this many files, in folders within folders, that all use one another.
fn town(theatre: &Theatre, files: usize) -> std::path::PathBuf {
    let folder = theatre.folder().join(format!("town-{files}"));
    let path = |at: usize| format!("src/quarter{}/street{}/house{at}.ts", at % 9, at / 9 % 12);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("package.json"), "{ \"name\": \"town\", \"main\": \"src/main.ts\" }\n").unwrap();
    let uses = |others: &[usize], up: &str| {
        let line = |other: &usize| {
            format!(
                "import {{ house{other} }} from \"{up}{}\";\n",
                path(*other).trim_start_matches("src/").trim_end_matches(".ts")
            )
        };
        others.iter().map(line).collect::<String>()
    };
    for at in 0..files {
        let file = folder.join(path(at));
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let others: Vec<_> = [at / 2, at / 3, at / 7].into_iter().filter(|other| *other < at).collect();
        let body = format!("{}\nexport function house{at}() {{\n\treturn {at};\n}}\n", uses(&others, "../../"));
        std::fs::write(file, body).unwrap();
    }
    std::fs::create_dir_all(folder.join("src")).unwrap();
    let main = format!("{}\nhouse{}();\n", uses(&[files - 1], "./"), files - 1);
    std::fs::write(folder.join("src/main.ts"), main).unwrap();
    folder
}

#[test]
fn a_thousand_files_are_as_quick_as_ten() {
    let mut theatre = theatre();
    let mut took = Vec::new();
    for files in [10, 1_200] {
        let folder = town(&theatre, files);
        let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
        wait_for(&mut theatre, &stage, "Overview");
        press(&mut theatre, &stage, Role::Tab, "Map");
        wait_for(&mut theatre, &stage, "Start with");
        if files > 10 {
            picture(&mut theatre, &stage, "code-map-thousand");
        }
        let began = Instant::now();
        for _ in 0..20 {
            theatre.studio.act(&stage, |_, _| ());
        }
        took.push(began.elapsed() / 60);
        theatre.studio.close(stage);
    }
    println!("one picture of the map: {took:?}");
    assert!(took[1] < took[0] * 4 + Duration::from_millis(40), "{took:?}");
}
