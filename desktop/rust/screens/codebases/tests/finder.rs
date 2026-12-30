//! Finding things with the keyboard alone.

mod common;

use common::*;
use gpui::Role;

#[test]
fn a_name_and_a_line_are_found_without_the_mouse() {
    let mut theatre = theatre();
    let folder = workshop(&theatre);
    let stage = theatre.open(at(&format!("folder:{}", folder.display())), wide());
    wait_for(&mut theatre, &stage, "What it is");
    theatre.studio.press(&stage, "/");
    wait_for(&mut theatre, &stage, "Results");
    picture(&mut theatre, &stage, "code-finder-empty");

    theatre.studio.write(&stage, "seeded random");
    wait_for(&mut theatre, &stage, "seededRandom, ");
    theatre.studio.press(&stage, "escape");
    theatre.studio.press(&stage, "/");
    wait_for(&mut theatre, &stage, "Results");
    theatre.studio.write(&stage, "difficulty");
    wait_for(&mut theatre, &stage, "QuestionDifficulty, ");
    wait_for(&mut theatre, &stage, "codebase/questions.ts:");
    theatre.studio.press(&stage, "down");
    theatre.studio.press(&stage, "down");
    wait_for(&mut theatre, &stage, "Searches the text of all 115 files. / opens this anywhere.");
    picture(&mut theatre, &stage, "code-finder");
    println!("{}", theatre.studio.names(&stage).join("\n"));
    theatre.studio.press(&stage, "escape");
    wait(&mut theatre, &stage, "it is closed", |window, _| !there(window, "Results"));

    // What was asked stays, and is written over. Now a line of text.
    theatre.studio.press(&stage, "/");
    wait_for(&mut theatre, &stage, "Results");
    theatre.studio.write(&stage, "does not so much as mention its name");
    wait_for(&mut theatre, &stage, "codebase/question-forms.ts:4");
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, "codebase/question-forms.ts, 1232 lines");
    assert!(!says(&stage, &mut theatre, "Results"));

    // In a field the same key is a letter.
    press(&mut theatre, &stage, Role::TextInput, "Filter files by name");
    theatre.studio.press(&stage, "/");
    assert!(!says(&stage, &mut theatre, "Results"));
}
