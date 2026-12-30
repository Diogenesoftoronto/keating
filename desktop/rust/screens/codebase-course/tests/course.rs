//! The pages of the course: the whole of it, a unit, and where each thing leads.

mod common;

use common::*;
use gpui::{Role, test::TestQueryExt as _};

const KY: &str = "https://github.com/sindresorhus/ky";

#[test]
fn the_course_says_what_one_will_be_able_to_do_and_where_to_start() {
    let mut theatre = theatre();
    let stage = theatre.open(at(KY), wide());
    to_course(&mut theatre, &stage);
    picture(&mut theatre, &stage, "code-course");
    assert!(says(&stage, &mut theatre, "Start with unit 1"));
    large(&mut theatre, &stage, "code-course-larger");

    // The first unit, with its lessons and its checkpoint.
    let unit = theatre.studio.act(&stage, |window, _| {
        window
            .elements()
            .into_iter()
            .find_map(|one| one.label()?.strip_prefix("Unit 1: ").map(str::to_owned))
            .expect("the first unit")
    });
    reach(&mut theatre, &stage, Role::Link, &unit);
    wait_for(&mut theatre, &stage, "Lessons");
    wait_for(&mut theatre, &stage, "The checkpoint");
    picture(&mut theatre, &stage, "code-course-unit");

    // The way back leads to the whole course.
    theatre.studio.press(&stage, "alt-left");
    wait_for(&mut theatre, &stage, "What to do next");

    let small = theatre.open(at(KY), narrow());
    to_course(&mut theatre, &small);
    theatre.studio.photograph(&small, "code-course-narrow");
    press(&mut theatre, &small, Role::Button, "Contents");
    wait_for(&mut theatre, &small, "Units shown");
    theatre.studio.photograph(&small, "code-course-contents-narrow");
}

#[test]
fn the_course_opens_where_the_learner_left_it() {
    let mut theatre = theatre();
    let stage = open_jotter(&mut theatre, wide());
    press(&mut theatre, &stage, Role::Button, "Start with unit 1");
    wait_for(&mut theatre, &stage, "Step 1 of 4");
    let memory = theatre.memory.clone();
    wait(&mut theatre, &stage, "the place is written down", |_, _| {
        memory
            .all("keating-codebases/progress")
            .iter()
            .any(|progress| progress["course"]["last"]["lesson"] == "orientation-1")
    });
    // Another view, and back.
    view(&mut theatre, &stage, "Files");
    wait_for(&mut theatre, &stage, "Filter files by name");
    view(&mut theatre, &stage, "Course");
    wait_for(&mut theatre, &stage, "Step 1 of 4");
    // Its step is in the row of the lesson, and the rail says where it is.
    assert!(says(&stage, &mut theatre, "What jotter is made of"));
    assert_eq!(record(&mut theatre)["course"]["last"]["lesson"], "orientation-1");
}
