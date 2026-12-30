//! The files: from the tree to a file, from a name to where it is defined, and what is known about each.

mod common;

use common::*;
use gpui::{
    MouseButton, Role, point, px,
    test::{TestEventExt as _, TestQueryExt as _},
};
use keating_frame::{Shell, stage::Theatre};
use keating_kit::studio::Stage;

/// Presses a word in the code. The letters of the code are all equally wide.
#[track_caller]
fn press_word(theatre: &mut Theatre, stage: &Stage<Shell>, line: &str, word: &str) {
    theatre.studio.act(stage, |window, cx| {
        let rows = window.find_all_by_role(Role::ListItem);
        let row = rows.iter().find(|row| row.label().is_some_and(|label| label.starts_with(line))).expect("the line");
        let label = row.label().unwrap();
        let text = &label[label.find(": ").unwrap() + 2..];
        let column = text.find(word).expect("the word is in the line") as f32 + word.len() as f32 / 2.0;
        let size = f32::from(window.rem_size()) * 1.3;
        let left = f32::from(row.bounds().left()) + size * (1.6 + 0.34) + column * size * 0.625 * 0.61;
        let place = point(px(left), row.bounds().center().y);
        window.pointer_move(place, None, cx);
        window.pointer_down(place, MouseButton::Left, cx);
        window.pointer_up(place, MouseButton::Left, cx);
    });
}

#[test]
fn a_name_leads_to_where_it_is_defined_and_back() {
    let mut theatre = theatre();
    let folder = garden(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "Look at one week");
    picture(&mut theatre, &stage, "code-overview-folder");
    press(&mut theatre, &stage, Role::Tab, "Files");
    wait_for(&mut theatre, &stage, "Pick a file");
    wait_for(&mut theatre, &stage, "main.ts, in the course");
    println!("{}", theatre.studio.names(&stage).join("\n"));
    press(&mut theatre, &stage, Role::TreeItem, "main.ts, in the course");
    wait_for(&mut theatre, &stage, "isThirsty(bed)");
    wait_for(&mut theatre, &stage, "Uses");
    press_word(&mut theatre, &stage, "6:", "isThirsty");
    wait_for(&mut theatre, &stage, "Go to water.ts");
    picture(&mut theatre, &stage, "code-files-name");
    println!("{}", theatre.studio.names(&stage).join("\n"));
    press(&mut theatre, &stage, Role::Button, "Go to water.ts");
    wait_for(&mut theatre, &stage, "DAYS[bed.plant]");

    // The reason stands beside it, in the words of the one who wrote it.
    wait_for(&mut theatre, &stage, "Why is this file here?");
    press(&mut theatre, &stage, Role::Button, "Why is this file here?");
    wait_for(&mut theatre, &stage, "Decide by the plant, not by the day");
    picture(&mut theatre, &stage, "code-files-why");

    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "src/main.ts, 9 lines");
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "src/main.ts, 9 lines");
}

/// `#L184` in a link leads to that line.
const LONG: &str = "codebase/question-forms.ts";

#[test]
fn a_long_file_is_read_with_the_keyboard() {
    let mut theatre = theatre();
    let folder = workshop(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "What it is");
    press(&mut theatre, &stage, Role::Tab, "Files");
    wait_for(&mut theatre, &stage, "Filter files by name");
    press(&mut theatre, &stage, Role::TextInput, "Filter files by name");
    theatre.studio.write(&stage, "question");
    wait_for(&mut theatre, &stage, "question-forms.ts, codebase");
    picture(&mut theatre, &stage, "code-files-filter");
    press(&mut theatre, &stage, Role::Button, "question-forms.ts, codebase");
    wait_for(&mut theatre, &stage, &format!("{LONG}, 1232 lines"));
    wait_for(&mut theatre, &stage, "In this file");
    picture(&mut theatre, &stage, "code-files");
    println!("{}", theatre.studio.names(&stage).join("\n"));

    press_word(&mut theatre, &stage, "4:", "a");
    theatre.studio.press(&stage, "home");
    for key in ["down", "enter", "shift-down", "shift-down"] {
        theatre.studio.press(&stage, key);
    }
    wait_for(&mut theatre, &stage, "Lines 2 to 4");
    picture(&mut theatre, &stage, "code-files-picked");
    theatre.studio.press(&stage, "escape");
    wait(&mut theatre, &stage, "nothing is selected", |window, _| !there(window, "Selected lines"));
    theatre.studio.press(&stage, "end");
    wait_for(&mut theatre, &stage, "1232: ");
}

#[test]
fn a_file_whose_text_is_not_here_still_says_what_is_known() {
    let mut theatre = theatre();
    let link = "https://github.com/sindresorhus/ky/blob/main/source/core/Ky.ts";
    let stage = theatre.open(at(link), wide());
    wait_for(&mut theatre, &stage, "GitHub did not answer.");
    wait_for(&mut theatre, &stage, "How it changed");
    picture(&mut theatre, &stage, "code-files-unread");
    let stage = theatre.open(at(link), narrow());
    wait_for(&mut theatre, &stage, "How it changed");
    picture(&mut theatre, &stage, "code-files-narrow");
    press(&mut theatre, &stage, Role::Button, "Files");
    wait_for(&mut theatre, &stage, "Filter files by name");
    picture(&mut theatre, &stage, "code-files-narrow-tree");
}
