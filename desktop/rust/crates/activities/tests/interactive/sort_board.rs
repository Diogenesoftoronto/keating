//! Sort boards: steps on a track, in a loop, examples in groups, and names on a picture.

use gpui::px;
use keating_contracts::activity::Deed;
use serde_json::json;

use crate::{Bench, beside, example};

const MITOSIS: &str = "Put the stages of mitosis in order";
const STAGES: [&str; 5] = ["Prophase", "Metaphase", "Anaphase", "Telophase", "Cytokinesis complete"];
const KEYS: &str = "Without dragging: press Enter on one, choose its place with the arrow keys, and press Enter again.";

fn board(title: &str, height: f32) -> Bench {
    Bench::new(example("sort-board", title), px(height))
}

/// Everything in this order on the track, with the keyboard.
fn in_order(bench: &mut Bench, names: &[&str]) {
    for name in names {
        bench.carry(name, &["end"]);
    }
}

#[test]
fn things_are_dragged_into_their_order() {
    let mut bench = board(MITOSIS, 820.0);
    bench.expect("0 of 5 placed");
    bench.expect(&format!("Drag each drawing onto the track in order; the others make room. {KEYS}"));
    bench.photograph("activities-sort");

    // The first one goes to the first stop, wherever it is let go on the track.
    let waiting = bench.middle("Telophase");
    bench.drag("Telophase", beside(waiting, 0.0, 330.0));
    bench.expect("Telophase at step 1. 1 of 5 placed.");
    let first = bench.middle("Telophase");
    assert!(first.y > waiting.y + px(100.0), "it lies on the track now");
    // Another one takes its place, and it makes room.
    bench.drag("Prophase", first);
    bench.expect("Prophase at step 1. 2 of 5 placed.");
    assert_eq!(bench.standing("Telophase"), "Step 2, after Prophase");
    // On the way, the board shows how it would be.
    let (from, second) = (bench.middle("Metaphase"), bench.middle("Telophase"));
    bench.hold(from, beside(second, -14.0, 10.0));
    bench.photograph("activities-sort-held");
    bench.expect("2 of 5 placed");
    bench.let_go(beside(second, -14.0, 10.0));
    bench.expect("Metaphase at step 2. 3 of 5 placed.");

    // Far away from the board it goes back to where it was. In the tray it waits again.
    let place = bench.middle("Metaphase");
    bench.drag("Metaphase", beside(place, 0.0, 700.0));
    bench.expect("Metaphase is where it was.");
    bench.drag("Metaphase", waiting);
    bench.expect("Metaphase back in the tray. 2 of 5 placed.");
    assert_eq!(bench.standing("Metaphase"), "Not placed");
    bench.click("Undo");
    bench.expect("Undone. 3 of 5 placed.");
}

#[test]
fn a_press_takes_it_and_the_next_puts_it_down() {
    let mut bench = board(MITOSIS, 820.0);
    bench.click("Prophase");
    bench.expect("Prophase, picked up. Choose a place with the arrow keys and press Enter.");
    let track = beside(bench.middle("Prophase"), 0.0, 260.0);
    bench.point_at(track);
    bench.expect("0 of 5 placed");
    bench.press_at(track);
    bench.expect("Prophase at step 1. 1 of 5 placed.");
    // Beside the board, a press puts it back.
    bench.click("Metaphase");
    bench.press_at(gpui::point(px(4.0), px(4.0)));
    bench.expect("Metaphase is where it was.");
    // A screen reader presses, too, and goes on with the keys.
    bench.click("Metaphase");
    bench.press("right");
    bench.expect("Step 1");
    bench.press("right");
    bench.expect("Step 2, after Prophase");
    bench.press("enter");
    bench.expect("Metaphase at step 2. 2 of 5 placed.");
}

#[test]
fn the_keyboard_does_the_same() {
    let mut bench = board(MITOSIS, 820.0);
    bench.wake();
    bench.go_to("Metaphase");
    bench.press("enter");
    bench.press("down");
    bench.expect("Step 1");
    bench.photograph("activities-sort-keys");
    bench.press("escape");
    bench.expect("Metaphase is where it was.");
    bench.expect("0 of 5 placed");
    // Whoever goes on to another control lets go of it.
    bench.press("space");
    bench.press("tab");
    bench.expect("Metaphase is where it was.");
    bench.carry("Metaphase", &["right"]);
    bench.expect("Metaphase at step 1. 1 of 5 placed.");
    // It can be moved again, and past the end the places begin again.
    bench.carry("Prophase", &["left"]);
    bench.expect("Prophase at step 2. 2 of 5 placed.");
    bench.carry("Prophase", &["home"]);
    bench.expect("Prophase back in the tray. 1 of 5 placed.");
}

#[test]
fn a_check_explains_each_miss_and_only_those_are_tried_again() {
    let mut bench = board(MITOSIS, 900.0);
    assert_eq!(bench.look("Check · 5 to place", |button| button.disabled()), Some(true));
    in_order(&mut bench, &[STAGES[0], STAGES[2], STAGES[1], STAGES[3], STAGES[4]]);
    bench.go_to("Unsure about Prophase");
    bench.press("space");
    bench.expect("Prophase marked unsure.");
    assert_eq!(bench.standing("Prophase"), "Step 1, marked unsure");
    bench.photograph("activities-sort-placed");
    bench.go_to("Check my answers");
    bench.press("enter");
    bench.expect("4 of 5 right, 1 of them marked unsure. Each miss is explained below.");
    bench.expect("· right, but unsure");
    assert_eq!(bench.standing("Telophase"), "Step 4, after Metaphase, right");
    let missed = STAGES.iter().filter(|name| bench.standing(name).ends_with("not right yet")).count();
    assert_eq!(missed, 1);
    bench.photograph("activities-sort-checked");

    // The same button tries again, and still has the keyboard.
    bench.press("enter");
    bench.expect("2 back in the tray. The ones you got right stay put.");
    assert_eq!(bench.look("Telophase", |thing| thing.disabled()), Some(true));
    bench.photograph("activities-sort-again");
}

#[test]
fn a_solved_board_is_shared_and_a_refused_one_can_be_sent_again() {
    let mut bench = board(MITOSIS, 820.0);
    assert_eq!(bench.look("Share with Keating", |button| button.disabled()), Some(true));
    in_order(&mut bench, &STAGES);
    bench.go_to("Check my answers");
    bench.press("enter");
    bench.expect("5 of 5 right.");
    bench.expect("All right. Share it with Keating, or start over.");
    // The button that checked is gone, so sharing has the keyboard.
    assert_eq!(bench.look("Share with Keating", |button| button.focused()), Some(true));
    bench.table(|table| table.is_full = true);
    bench.press("enter");
    bench.expect("Not sent yet. Your work is kept here; share it again.");
    assert!(bench.table(|table| table.work.receipts().is_empty()));
    bench.press("enter");
    bench.expect("Shared. Your tutor will look at it.");
    let shared = bench.table(|table| table.work.receipts()[0].action.deed.clone());
    let Deed::ShareInteractive { share, .. } = shared else { panic!("something else was shared") };
    assert_eq!(share.learner, "I got all 5 stages right on the first try.");
    bench.photograph("activities-sort-shared");
    bench.click("Start over");
    bench.expect("Changed since you last shared.");
    bench.expect("0 of 5 placed");
}

#[test]
fn a_process_can_begin_again() {
    let mut bench = board("Close the water cycle", 900.0);
    in_order(&mut bench, &["Evaporation", "Condensation"]);
    assert_eq!(bench.standing("Condensation"), "Station 2, after Evaporation");
    bench.photograph("activities-sort-loop");
    bench.resize(400.0, 900.0);
    bench.photograph("activities-sort-loop-narrow");
}

#[test]
fn examples_are_put_in_groups() {
    let mut bench = board("Claim, evidence or reasoning?", 900.0);
    let (claim, measured) = (
        "Ice melts faster on a metal tray than on a wooden one.",
        "The cube on metal melted in 4 minutes; the one on wood took 11.",
    );
    bench.photograph("activities-sort-groups");
    // Each group is one place for the arrow keys.
    bench.go_to(claim);
    for (key, place) in [("enter", ""), ("right", "Claim"), ("right", "Evidence"), ("right", "Reasoning")] {
        bench.press(key);
        if !place.is_empty() {
            bench.expect(place);
        }
    }
    bench.press("home");
    bench.press("right");
    bench.press("enter");
    bench.expect(&format!("{claim} in Claim. 1 of 6 placed."));
    // The group under the pointer takes it, however low the pointer is.
    let place = bench.middle(claim);
    bench.drag(measured, beside(place, 240.0, 70.0));
    bench.expect(&format!("{measured} in Evidence. 2 of 6 placed."));
    bench.photograph("activities-sort-grouped");
    bench.resize(400.0, 1200.0);
    bench.photograph("activities-sort-groups-narrow");
}

#[test]
fn names_are_put_on_a_picture() {
    let mut bench = board("Label the plant cell", 820.0);
    bench.carry("Nucleus", &["right", "right", "right"]);
    bench.carry("Cell wall", &["right"]);
    assert_eq!(bench.standing("Nucleus"), "Spot 3");
    // A name that comes to a taken spot changes places with the other one.
    bench.go_to("Nucleus");
    bench.press("enter");
    bench.press("home");
    bench.press("right");
    bench.expect("Spot 1, where Cell wall is now");
    bench.press("enter");
    assert_eq!([bench.standing("Nucleus"), bench.standing("Cell wall")], ["Spot 1", "Spot 3"]);
    bench.photograph("activities-sort-picture");
    bench.resize(400.0, 900.0);
    bench.photograph("activities-sort-picture-narrow");
}

#[test]
fn a_board_that_cannot_be_read_says_so() {
    let node = json!([{
        "type": "interactive", "id": "hands-on", "title": "Broken", "kind": "sort-board", "config": { "layout": "pile" },
    }]);
    let mut bench = Bench::new(node, px(200.0));
    bench.expect("This sort board could not be shown here.");
    bench.photograph("activities-sort-broken");
}
