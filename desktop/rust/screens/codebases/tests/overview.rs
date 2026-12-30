//! The story of a repository: read from the top, followed to a turning point, and found again with Back.

mod common;

use common::*;
use gpui::Role;

#[test]
fn a_story_is_read_from_top_to_bottom() {
    let mut theatre = theatre();
    let stage = theatre.open(at("https://github.com/sindresorhus/ky"), wide());
    wait_for(&mut theatre, &stage, "Look at one month");
    picture(&mut theatre, &stage, "code-overview");
    println!("{}", theatre.studio.names(&stage).join("\n"));
    for (place, name) in [
        ("The beginnings", "chapter"),
        ("Who makes it", "people"),
        ("What is happening now", "now"),
        ("What comes next", "next"),
        ("What it rests on", "rests"),
    ] {
        press(&mut theatre, &stage, Role::Button, place);
        theatre.studio.act(&stage, |_, _| ());
        picture(&mut theatre, &stage, &format!("code-overview-{name}"));
        println!("---- {name}\n{}", theatre.studio.names(&stage).join("\n"));
    }
}

#[test]
fn a_turning_point_says_what_was_done_and_why() {
    let mut theatre = theatre();
    let stage = theatre.open(at("https://github.com/sindresorhus/ky"), wide());
    wait_for(&mut theatre, &stage, "Look at one month");
    press(&mut theatre, &stage, Role::Button, "Something new: Add retry.backoffLimit option, December 12, 2022");
    wait_for(&mut theatre, &stage, "Ask about it");
    picture(&mut theatre, &stage, "code-overview-moment");
    println!("---- moment\n{}", theatre.studio.names(&stage).join("\n"));
    let stage = theatre.open(at("https://github.com/sindresorhus/ky"), narrow());
    wait_for(&mut theatre, &stage, "Look at one month");
    picture(&mut theatre, &stage, "code-overview-narrow");
    large(&mut theatre, &stage, "code-overview-narrow-large");
}
