//! Checking oneself: a round of questions, the passage that settles each, and the day on which they come back.

mod support;

use std::time::Duration;

use gpui::{px, size, test::TestQueryExt as _};
use keating_contracts::paper::Progress;
use keating_frame::{Place, Shell, stage::Theatre};
use keating_kit::studio::Stage;
use serde_json::json;

const OWN: &str = "keating/metaharness";
const RECORD: &str = "keating:metaharness";

fn record(theatre: &Theatre) -> Progress {
    Progress::read(theatre.memory.get("keating-db/papers", RECORD).expect("a record")).expect("it is one")
}

fn open(theatre: &mut Theatre) -> Stage<Shell> {
    let stage = theatre.open(Place::new("papers", OWN), size(px(1280.0), px(860.0)));
    theatre.until(&stage, "the paper", |window, _| !window.find_all_by_label("Check yourself").is_empty());
    stage
}

#[test]
fn a_round_over_the_questions_of_a_paper() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre);
    theatre.studio.click(&stage, "Check yourself");
    theatre.studio.wait(&stage, Duration::from_millis(50));
    theatre.studio.photograph_both(&stage, "papers-check");
    theatre.studio.click(&stage, "Start 6 questions");
    assert!(theatre.studio.has(&stage, "I don't know"));
    theatre.studio.photograph(&stage, "papers-check-question");
    theatre.studio.click(&stage, "I don't know");
    theatre.studio.photograph_both(&stage, "papers-check-verdict");
    for _ in 0..5 {
        theatre.studio.click(&stage, "Next question");
        theatre.studio.click(&stage, "I don't know");
    }
    theatre.studio.click(&stage, "See how it went");
    assert!(theatre.studio.has(&stage, "0 of 6 right"));
    theatre.studio.photograph(&stage, "papers-check-finished");
    theatre.studio.wait(&stage, Duration::from_secs(2));

    // Every one was missed, so every one comes back within the hour. Here that hour has passed.
    let mut value = record(&theatre).value().clone();
    let answers = value["answers"].as_object_mut().expect("the answers");
    assert_eq!(answers.len(), 6);
    for answer in answers.values_mut() {
        assert_eq!((&answer["credit"], &answer["attempts"]), (&json!(0), &json!(1)));
        answer["srs"]["dueAt"] = json!(1_000);
        answer["answeredAt"] = json!(1_000);
    }
    theatre.memory.set("keating-db/papers", RECORD, value);
    drop(stage);
    let mut theatre = support::again(theatre);
    let stage = open(&mut theatre);
    theatre.studio.click(&stage, "Check yourself");
    theatre.studio.photograph(&stage, "papers-check-due");
    let names = theatre.studio.names(&stage);
    assert!(names.iter().any(|name| name.contains("6 due")), "{names:#?}");
    theatre.studio.click(&stage, "Start 6 questions");
    // This time they recall it.
    theatre.studio.click(
        &stage,
        "Historical learner feedback could describe an old interaction but could not supply the learner’s counterfactual \
         response to a new tutor.",
    );
    theatre.studio.click(&stage, "Check");
    let names = theatre.studio.names(&stage);
    assert!(names.iter().any(|name| name.contains("“Right.")), "{names:#?}");
    // Its words are shown where they stand in the paper.
    let show = names.iter().find_map(|name| name.strip_prefix("Link “Show")).expect("the passage");
    theatre.studio.click(&stage, &format!("Show{}", show.strip_suffix('”').unwrap()));
    theatre.studio.wait(&stage, Duration::from_secs(1));
    theatre.studio.photograph(&stage, "papers-check-passage");
    let answer = record(&theatre).value()["answers"]["place-1"].clone();
    assert_eq!((&answer["credit"], &answer["attempts"]), (&json!(1), &json!(2)));
}

#[test]
fn a_paper_is_said_back_from_memory() {
    let mut theatre = support::theatre();
    let stage = open(&mut theatre);
    theatre.studio.click(&stage, "Check yourself");
    theatre.studio.click(&stage, "The paper in three sentences");
    theatre.studio.write(&stage, "They asked how a tutor can change itself safely.");
    theatre.studio.click(&stage, "Keep it");
    theatre.studio.wait(&stage, Duration::from_secs(1));
    theatre.studio.photograph(&stage, "papers-check-said");
    assert!(record(&theatre).value().to_string().contains("They asked how a tutor can change itself safely."));
}
