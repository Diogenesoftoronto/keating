//! State machines: to draw, to follow an input through, and to mend.

use std::time::Duration;

use gpui::{
    base::{ReduceMotionPreference, set_reduce_motion_preference},
    px,
};
use keating_contracts::activity::Deed;

use crate::{Bench, beside, example};

const HTTPS: &str = "Build the HTTPS page-load machine";
const COINS: &str = "Step coins through a 75¢ vending machine";
/// Every arrow of the first machine with its event: where it starts, how many states farther it ends, and the event.
const ARROWS: [(&str, usize, &str); 5] = [
    ("Link opened", 2, "DNS query"),
    ("Waiting for DNS", 2, "DNS answer"),
    ("Address known", 3, "TLS handshake"),
    ("TLS established", 2, "HTTP request"),
    ("Waiting for page", 2, "HTTP response"),
];

const TAKEAWAY: &str = "Name first (DNS), then a private line (TLS), then the conversation (HTTP). On a fresh connection \
    TCP opens just before TLS; this machine folds it in. A cached DNS answer or a reused connection skips steps, and \
    HTTP/3 sets up transport and TLS together over QUIC.";

fn machine(title: &str, height: f32) -> Bench {
    Bench::new(example("state-machine", title), px(height))
}

/// Draws the first machine with the keyboard.
fn all_arrows(bench: &mut Bench) {
    for (from, stops, event) in ARROWS {
        bench.carry(from, &vec!["right"; stops]);
        bench.carry(event, &["end"]);
    }
}

#[test]
fn arrows_are_drawn_from_state_to_state() {
    let mut bench = machine(HTTPS, 640.0);
    bench.expect("0 of 5 transitions placed");
    bench.expect(
        "Assumes a first visit over HTTP/1.1 or HTTP/2: nothing cached in DNS and no open connection to reuse.",
    );
    assert_eq!(bench.standing("Link opened"), "Start");
    // There is no arrow yet that an event could go to.
    assert_eq!(bench.look("DNS query", |event| event.disabled()), Some(true));
    bench.photograph("activities-machine");

    let (from, to) = (bench.middle("Link opened"), bench.middle("Waiting for DNS"));
    bench.hold(from, beside(to, 20.0, 5.0));
    bench.expect("Drop to draw an arrow Link opened → Waiting for DNS.");
    bench.photograph("activities-machine-held");
    bench.let_go(beside(to, 20.0, 5.0));
    bench.expect("Arrow drawn from Link opened to Waiting for DNS. Drop an event on it.");
    bench.expect("Now drop an event from the shelf onto the new arrow.");
    bench.expect("Arrow without an event from Link opened to Waiting for DNS");
    assert_eq!(bench.middle("Link opened"), from, "the state itself stays where it was");

    let (event, arrow) =
        (bench.middle("DNS query"), bench.middle("Arrow without an event from Link opened to Waiting for DNS"));
    bench.hold(event, beside(arrow, 4.0, 14.0));
    bench.expect("Drop to label Link opened → Waiting for DNS with DNS query.");
    bench.photograph("activities-machine-event");
    bench.let_go(beside(arrow, 4.0, 14.0));
    bench.expect("DNS query: Link opened → Waiting for DNS.");
    bench.expect("1 of 5 transitions placed");
    assert_eq!(bench.middle("DNS query"), event, "it can be taken from the shelf again");

    // Beside every arrow it goes nowhere, and the shelf takes it back.
    let placed = "DNS query from Link opened to Waiting for DNS";
    let corner = bench.middle("Page received");
    bench.drag(placed, beside(corner, 0.0, 130.0));
    bench.expect(&format!("{placed} is where it was."));
    bench.drag(placed, event);
    bench.expect("Removed DNS query from Link opened → Waiting for DNS.");
    bench.expect("0 of 5 transitions placed");
    bench.click("Undo");
    bench.expect("1 of 5 transitions placed");
}

#[test]
fn a_state_can_stand_somewhere_else() {
    let mut bench = machine(HTTPS, 640.0);
    bench.wake();
    bench.carry("Link opened", &["right", "right"]);
    let before = bench.middle("Link opened");
    bench.drag("Link opened", beside(before, 6.0, 90.0));
    bench.expect("Moved Link opened.");
    assert_eq!(bench.middle("Link opened"), beside(before, 6.0, 90.0));
    // With the keyboard it goes in small steps, and comes back from the edge at once.
    bench.go_to("Link opened");
    bench.press("enter");
    bench.expect("Choose a state with the arrow keys and press Enter. With Shift, the arrow keys move this one about.");
    bench.photograph("activities-machine-keys");
    bench.press("shift-up");
    bench.press("shift-right");
    bench.expect("Drop to place Link opened here.");
    bench.press("enter");
    bench.expect("Moved Link opened.");
    assert_eq!(bench.middle("Link opened"), beside(before, 18.0, 78.0));
    bench.photograph("activities-machine-moved");
    bench.click("Tidy layout");
    bench.expect("Laid out from the arrows.");
    assert!(!bench.has("Tidy layout"));
    assert_eq!(bench.middle("Link opened"), before);
    // The keyboard goes on from the first button, and nothing of this has to be shared again.
    assert_eq!(bench.look("Run and check", |button| button.focused()), Some(true));
}

#[test]
fn the_keyboard_draws_it_and_the_check_says_how_it_went() {
    let mut bench = machine(HTTPS, 760.0);
    bench.wake();
    bench.carry("Link opened", &["right"]);
    bench.expect("Arrow drawn from Link opened to TLS established. Drop an event on it.");
    // The same arrow is there now, so it is not drawn twice.
    bench.go_to("Link opened");
    bench.press("enter");
    bench.press("right");
    bench.expect("Link opened already has an arrow to TLS established.");
    // The state itself comes last, for an event that changes nothing.
    bench.press("left");
    bench.expect("Drop to draw a loop on Link opened.");
    bench.press("escape");
    bench.expect("Link opened is where it was.");
    bench.carry("DNS query", &["down"]);
    bench.expect("DNS query: Link opened → TLS established.");

    // An event on an arrow is taken to another state, or back to the shelf, which then has the keyboard.
    bench.go_to("DNS query from Link opened to TLS established");
    bench.press("enter");
    bench.press("right");
    bench.expect("Drop to make DNS query loop on Link opened.");
    bench.press("right");
    bench.photograph("activities-machine-aimed");
    bench.press("enter");
    bench.expect("DNS query from Link opened now goes to Waiting for DNS.");
    let moved = "DNS query from Link opened to Waiting for DNS";
    assert_eq!(bench.look(moved, |event| event.focused()), Some(true), "it is still the same event");
    bench.press("enter");
    bench.press("end");
    bench.expect("Drop to remove DNS query from Link opened → Waiting for DNS.");
    bench.press("enter");
    bench.expect("Removed DNS query from Link opened → Waiting for DNS.");
    assert_eq!(bench.look("DNS query", |event| event.focused()), Some(true));

    bench.click("Start over");
    all_arrows(&mut bench);
    bench.expect("5 of 5 transitions placed");
    bench.photograph("activities-machine-drawn");
    // The states still stand where they were without arrows. Laid out again, they leave room for the events.
    bench.click("Tidy layout");
    let states = ARROWS.map(|(from, ..)| from).into_iter().chain(["Page received"]).collect::<Vec<_>>();
    let areas: Vec<_> = states.iter().map(|state| bench.look(state, |state| state.bounds())).collect();
    for (way, (from, _, event)) in states.windows(2).zip(ARROWS) {
        let event = bench.look(&format!("{event} from {from} to {}", way[1]), |event| event.bounds());
        assert!(areas.iter().all(|state| !state.intersects(&event)));
    }
    bench.go_to("Run and check");
    bench.press("enter");
    bench.expect(&format!("The machine works: all 5 transitions are right. {TAKEAWAY}"));
    bench.expect("the main path, right: ends at Page received");
    assert_eq!(bench.standing("Page received"), "Goal, reached");
    assert_eq!(bench.standing(moved), "Step 1");
    bench.photograph("activities-machine-checked");

    bench.table(|table| table.is_full = true);
    bench.click("Share with Keating");
    bench.expect("Not sent yet. Your work is kept here; share it again.");
    bench.click("Share with Keating");
    bench.expect("Shared. Your tutor will look at it.");
    let shared = bench.table(|table| table.work.receipts()[0].action.deed.clone());
    let Deed::ShareInteractive { share, .. } = shared else { panic!("something else was shared") };
    assert_eq!(share.learner, "My machine works: all 5 transitions are right, and it reaches Page received.");
    // To move a state is nothing new for the tutor.
    let place = bench.middle("Page received");
    bench.drag("Page received", beside(place, 0.0, 60.0));
    bench.expect("Moved Page received.");
    bench.expect("Shared. Your tutor will look at it.");
}

#[test]
fn a_check_goes_through_the_input_step_by_step() {
    let mut bench = machine(HTTPS, 760.0);
    all_arrows(&mut bench);
    let let_it_move = |bench: &mut Bench| {
        bench.theatre.studio.act(&bench.stage, |_, cx| set_reduce_motion_preference(ReduceMotionPreference::Allow, cx));
    };
    let_it_move(&mut bench);
    bench.click("Run and check");
    bench.expect("Running “the main path”…");
    assert_eq!(bench.standing("Link opened"), "Start, the input is here");
    bench.pass(Duration::from_millis(230));
    assert_eq!(bench.standing("Waiting for DNS"), "the input is here");
    bench.pass(Duration::from_millis(230));
    assert_eq!(bench.standing("Address known"), "the input is here");
    bench.photograph("activities-machine-running");
    // Nothing moves on a picture, so the photographer has stopped it.
    let_it_move(&mut bench);
    bench.pass(Duration::from_millis(800));
    assert_eq!(bench.standing("Page received"), "Goal, reached");
    bench.expect(&format!("The machine works: all 5 transitions are right. {TAKEAWAY}"));
    // A press shows it again, and nobody has to wait for the end.
    bench.click("the main path, right: ends at Page received");
    bench.expect("Running “the main path”…");
    bench.click("Skip");
    assert_eq!(bench.standing("Page received"), "Goal, reached");
    assert_eq!(bench.look("Run and check", |button| button.focused()), Some(true));
}

#[test]
fn an_input_is_followed_through_a_machine() {
    let mut bench = machine(COINS, 760.0);
    bench.wake();
    bench.expect("0 of 3 inputs");
    bench.expect(
        "Step 1 of 4: read “25¢”. Drag the marker from No credit along the 25¢ arrow. Without dragging: press Enter on \
         the marker, choose its place with the arrow keys, and press Enter again.",
    );
    bench.expect("25¢ 25¢ 25¢ Take drink: at No credit");
    assert_eq!(bench.look("No credit", |state| state.disabled()), Some(true), "the machine itself stays as it is");
    bench.photograph("activities-machine-trace");

    // A marker that comes right back has not moved.
    let marker = bench.middle("Marker");
    bench.drag("Marker", beside(marker, 6.0, 0.0));
    bench.expect("Marker is where it was.");
    let wrong = beside(bench.middle("50¢ in"), 8.0, 0.0);
    bench.hold(marker, wrong);
    bench.expect("Drop to move the marker to 50¢ in.");
    bench.photograph("activities-machine-trace-held");
    bench.let_go(wrong);
    bench.expect("Not 50¢ in. From No credit, follow the arrow labelled 25¢.");
    assert_eq!(bench.middle("Marker"), marker);
    bench.expect("25¢ 25¢ 25¢ Take drink: at No credit · 1 slip");

    // The keyboard goes from the state after the marker's own to that state itself.
    bench.carry("Marker", &["right"]);
    bench.expect("25¢: moved to 25¢ in.");
    assert_eq!(bench.standing("Marker"), "At 25¢ in");
    assert_eq!(bench.look("Marker", |marker| marker.focused()), Some(true));
    bench.carry("Marker", &["right"]);
    bench.carry("Marker", &["right"]);
    bench.photograph("activities-machine-trace-later");
    bench.carry("Marker", &["right"]);
    bench.expect(
        "“25¢ 25¢ 25¢ Take drink” ends at No credit. Three quarters buy the drink; taking it resets the machine. (1 wrong \
         move on the way.)",
    );
    assert!(!bench.has("Marker"), "this input has been read");
    // The keyboard goes on to what comes next, and back to the marker.
    assert_eq!(bench.look("Next input", |button| button.focused()), Some(true));
    bench.press("enter");
    bench.expect("Input 2: 25¢ 25¢ Refund 25¢.");
    assert_eq!(bench.look("Marker", |marker| marker.focused()), Some(true));
    bench.table(|table| assert!(table.work.receipts().is_empty()));
    bench.resize(400.0, 1200.0);
    bench.photograph("activities-machine-trace-narrow");
}

#[test]
fn an_event_that_leads_nowhere_ends_an_input() {
    let mut bench = machine("A lock with two digits", 760.0);
    bench.wake();
    // “7” leads from the first state back to itself.
    bench.carry("Marker", &["left"]);
    bench.expect("7: moved to Nothing right.");
    bench.carry("Marker", &["right"]);
    bench.carry("Marker", &["left"]);
    bench.carry("Marker", &["right"]);
    bench.press("enter");
    bench.expect("Input 2: too much.");
    bench.carry("Marker", &["right"]);
    bench.go_to("No 7 arrow");
    bench.press("enter");
    bench.expect("There is a 7 arrow out of One right. Follow it.");
    assert_eq!(bench.look("No 7 arrow", |button| button.focused()), Some(true));
    bench.carry("Marker", &["right"]);
    bench.go_to("No 7 arrow");
    bench.press("enter");
    bench.expect("“too much” gets stuck at Open. An open lock hears nothing. (1 wrong move on the way.)");
    assert_eq!(bench.look("Next input", |button| button.focused()), Some(true));
    bench.press("enter");
    bench.carry("Marker", &["left"]);
    bench.expect("3 of 3 inputs");
    assert_eq!(bench.look("Share with Keating", |button| button.focused()), Some(true));
    bench.photograph("activities-machine-traced");
}

#[test]
fn a_wrong_machine_is_mended() {
    let mut bench = machine("Fix the machine for ab*c", 760.0);
    bench.expect("5 inputs to check");
    bench.click("Run the inputs");
    bench.expect(
        "“abc” stuck at Start on c but should end at Seen c (accept). It goes astray at b out of Seen a, which leads to \
         Start.",
    );
    assert_eq!(bench.standing("Start"), "Start, it goes wrong here");
    assert_eq!(bench.standing("b from Seen a to Start"), "Not right yet, Step 2");
    bench.photograph("activities-machine-wrong");
    // Another input is shown on the machine.
    bench.click("ac, right: ends at Seen c (accept)");
    assert_eq!(bench.standing("Seen c (accept)"), "Goal, the input is here");

    let place = bench.middle("Seen a");
    bench.drag("b from Seen a to Start", beside(place, 10.0, 6.0));
    bench.expect("b from Seen a now goes to Seen a.");
    bench.photograph("activities-machine-loop");
    bench.click("Run the inputs");
    bench.expect(
        "The machine works: every input ends where it should. A star becomes a loop on the state the starred letter \
         returns to. Going back to the start would mean (ab)*c instead.",
    );
    bench.photograph("activities-machine-mended");
    bench.resize(400.0, 1200.0);
    bench.photograph("activities-machine-mended-narrow");
}

#[test]
fn a_machine_fits_a_narrow_window() {
    let mut bench = machine(HTTPS, 1300.0);
    bench.resize(400.0, 1300.0);
    let (from, to) = (bench.middle("Link opened"), bench.middle("Waiting for DNS"));
    assert!(to.y > from.y + px(60.0), "the states stand below each other");
    all_arrows(&mut bench);
    bench.photograph("activities-machine-narrow");
    // Back in a wide window, the states stand beside each other again.
    bench.resize(760.0, 760.0);
    let (from, to) = (bench.middle("Link opened"), bench.middle("Waiting for DNS"));
    assert!(to.x > from.x + px(100.0) && to.y == from.y);
    bench.photograph("activities-machine-wide-again");
}
