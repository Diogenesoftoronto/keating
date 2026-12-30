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
    let files = count_files(&folder);
    wait_for(&mut theatre, &stage, &format!("Searches the text of all {files} files. / opens this anywhere."));
    picture(&mut theatre, &stage, "code-finder");
    println!("{}", theatre.studio.names(&stage).join("\n"));
    theatre.studio.press(&stage, "escape");
    wait(&mut theatre, &stage, "it is closed", |window, _| !there(window, "Results"));

    // What was asked stays, and is written over. Now a line of text.
    theatre.studio.press(&stage, "/");
    wait_for(&mut theatre, &stage, "Results");
    let (file, words) = ("codebase/question-forms.ts", "does not so much as mention its name");
    theatre.studio.write(&stage, words);
    wait_for(&mut theatre, &stage, &format!("{file}:{}", line_with(&folder.join(file), words)));
    theatre.studio.press(&stage, "enter");
    wait_for(&mut theatre, &stage, &format!("{file}, {} lines", count_lines(&folder.join(file))));
    assert!(!says(&stage, &mut theatre, "Results"));

    // In a field the same key is a letter.
    press(&mut theatre, &stage, Role::TextInput, "Filter files by name");
    theatre.studio.press(&stage, "/");
    assert!(!says(&stage, &mut theatre, "Results"));
}
