//! What the tests of this screen share.
#![allow(dead_code)]

use gpui::{
    App, MouseButton, Pixels, Role, Size, Window, point, px, size,
    test::{TestEventExt as _, TestQueryExt as _},
};
use keating_frame::{
    Place, Screen, Shell,
    stage::{Script, Theatre},
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_codebases::SCREEN;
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

/// Runs git in a repository of a test, at the given time and with none of the settings of this computer.
pub fn git(folder: &std::path::Path, words: &[&str], when: &str) {
    let done = std::process::Command::new("git")
        .args(["-c", "user.name=Ada Example", "-c", "user.email=ada@example.org", "-c", "commit.gpgsign=false"])
        .args(words)
        .current_dir(folder)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_DATE", when)
        .env("GIT_COMMITTER_DATE", when)
        .output()
        .expect("git is there");
    assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
}

/// A small repository in the test's own folder, with a history that says why.
pub fn garden(theatre: &Theatre) -> std::path::PathBuf {
    let folder = theatre.folder().join("garden");
    let write = |path: &str, text: &str| {
        let file = folder.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    };
    let git =
        |words: &[&str], day: u32| git(&folder, words, &format!("2024-0{}-0{}T10:00:00Z", 1 + day / 9, 1 + day % 9));
    write("README.md", "# Garden\n\nGarden tells you which bed needs water today.\n");
    write(
        "package.json",
        "{ \"name\": \"garden\", \"main\": \"src/main.ts\", \"description\": \"Which bed needs water today\" }\n",
    );
    write("src/beds.ts", BEDS);
    write("src/main.ts", MAIN);
    git(&["init", "-q", "-b", "main"], 0);
    git(&["add", "."], 0);
    git(
        &["commit", "-q", "-m", "Say which bed needs water\n\nThe herbs died twice because nobody remembered them."],
        0,
    );
    write("src/water.ts", WATER);
    write(
        "src/main.ts",
        &MAIN.replace("bed.dry > 2", "isThirsty(bed)").replace(
            "import { beds } from \"./beds\";",
            "import { beds } from \"./beds\";\nimport { isThirsty } from \"./water\";",
        ),
    );
    git(&["add", "."], 9);
    git(&["commit", "-q", "-m", "Decide by the plant, not by the day\n\nA cactus drowned under one rule for all."], 9);
    folder
}

const BEDS: &str = "/** A bed in the garden. */
export interface Bed {
\tname: string;
\tplant: \"herbs\" | \"cactus\";
\t/** Days since it was watered. */
\tdry: number;
}

export const beds: Bed[] = [
\t{ name: \"By the door\", plant: \"herbs\", dry: 3 },
\t{ name: \"On the wall\", plant: \"cactus\", dry: 9 },
];
";

const MAIN: &str = "import { beds } from \"./beds\";

/** The names of the beds that need water today. */
export function thirsty(): string[] {
\treturn beds.filter((bed) => bed.dry > 2).map((bed) => bed.name);
}

console.log(thirsty().join(\", \"));
";

const WATER: &str = "import type { Bed } from \"./beds\";

const DAYS = { herbs: 2, cactus: 14 };

/** Whether a bed has been dry for longer than its plant can stand. */
export function isThirsty(bed: Bed): boolean {
\treturn bed.dry > DAYS[bed.plant];
}
";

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

/// The rules by which Keating reads code, as a folder of the learner's own: real files, some of them long.
pub fn workshop(theatre: &Theatre) -> std::path::PathBuf {
    let from = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../shared/codebase");
    let folder = theatre.folder().join("reading");
    copy(&from, &folder.join("codebase"));
    let says = "# Reading\n\nReading takes a repository apart and plans a course through it.\n";
    std::fs::write(folder.join("README.md"), says).unwrap();
    folder
}

/// How many files lie in a folder. The workshop is real code, which grows.
pub fn count_files(folder: &std::path::Path) -> usize {
    let entries = std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path());
    entries.map(|path| if path.is_dir() { count_files(&path) } else { 1 }).sum()
}

pub fn count_lines(file: &std::path::Path) -> usize {
    std::fs::read_to_string(file).unwrap().lines().count()
}

/// The line in which the words stand, counted from one.
pub fn line_with(file: &std::path::Path, words: &str) -> usize {
    1 + std::fs::read_to_string(file)
        .unwrap()
        .lines()
        .position(|line| line.contains(words))
        .expect("the words are there")
}

fn copy(from: &std::path::Path, to: &std::path::Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let to = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to);
        } else {
            std::fs::copy(entry.path(), to).unwrap();
        }
    }
}

/// Presses a word in the code. The letters of the code are all equally wide.
#[track_caller]
pub fn press_word(theatre: &mut Theatre, stage: &Stage<Shell>, line: &str, word: &str) {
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
