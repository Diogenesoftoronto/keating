//! The activities that need little more than a press: goals, plans, notes, quick checks, flashcards, handoffs.

mod bench;

use std::time::Duration;

use bench::Bench;
use gpui::px;
use keating_contracts::{activity::Deed, document::Node};
use serde_json::{Value, json};

/// What the learner did last.
fn last(bench: &mut Bench) -> Deed {
    bench.table(|table| table.work.receipts().last().expect("something was kept").action.deed.clone())
}

fn count(bench: &mut Bench) -> usize {
    bench.table(|table| table.work.receipts().len())
}

fn goal() -> Value {
    let steps = json!([
        { "id": "near", "title": "Name the two bulges", "status": "not_started" },
        { "id": "far", "title": "Explain the far one", "status": "in_progress" },
    ]);
    json!({ "type": "goal", "id": "goal", "title": "Know why there are two tides", "status": "active", "steps": steps })
}

#[test]
fn a_step_of_a_goal_stays_done() {
    let mut bench = Bench::new(json!([goal()]), px(260.0));
    bench.expect("0 of 2 done");
    bench.click("Name the two bulges");
    bench.expect("1 of 2 done");
    assert_eq!(last(&mut bench), Deed::CompleteGoalStep { step_id: "near".to_owned() });
    // It cannot be taken back.
    bench.click("Name the two bulges");
    bench.expect("1 of 2 done");
    assert_eq!(count(&mut bench), 1);
}

fn plan() -> Value {
    let items = json!([
        { "id": "pull", "title": "What pulls the water", "detail": "Read the first page and draw it.",
          "estimatedMinutes": 15, "status": "done" },
        { "id": "bulges", "title": "The two bulges", "children": [
            { "id": "near", "title": "On the side of the Moon", "estimatedMinutes": 10 },
            { "id": "far", "title": "On the far side", "estimatedMinutes": 20 },
        ] },
    ]);
    let overview = "Two evenings, from the pull of the Moon to **both** tides.";
    json!({ "type": "study-plan", "id": "plan", "title": "Tides in two evenings", "overview": overview, "items": items })
}

#[test]
fn a_plan_is_ticked_off_and_the_next_step_can_be_started() {
    let mut bench = Bench::new(json!([plan()]), px(420.0));
    bench.expect("1 of 3");
    bench.click("Start");
    let asks = bench.table(|table| table.asks.clone());
    assert_eq!(asks, ["Help me start this study plan step: On the side of the Moon"]);

    bench.click("On the side of the Moon");
    bench.expect("2 of 3");
    bench.click("What pulls the water");
    bench.expect("1 of 3");
    assert_eq!(last(&mut bench), Deed::CompletePlanItem { item_id: "pull".to_owned(), completed: false });

    bench.click("Save to Materials");
    bench.expect("Saved to Materials");
    assert_eq!(last(&mut bench), Deed::SaveArtifact);
}

#[test]
fn notes_are_kept_when_the_learner_says_so() {
    let notes = json!({ "type": "notes", "id": "notes", "title": "What I still wonder", "value": "",
                        "placeholder": "Write down one question" });
    let mut bench = Bench::new(json!([notes]), px(300.0));
    bench.click("Your notes: What I still wonder");
    bench.write("Does the Sun pull as well?");
    bench.expect("Draft · not saved");

    bench.table(|table| table.is_full = true);
    bench.click("Save notes");
    bench.expect("The disk is full.");
    bench.expect("Draft · not saved");

    bench.click("Save notes");
    assert_eq!(last(&mut bench), Deed::UpdateNotes { value: "Does the Sun pull as well?".to_owned() });
    bench.expect("Does the Sun pull as well?");
    // Saved notes read as text until the learner changes them.
    assert!(!bench.has("Your notes: What I still wonder"));
    bench.click("Edit");
    bench.write(" Yes.");
    bench.click("Discard");
    bench.expect("Your notes: What I still wonder");
    assert!(!bench.has("Draft · not saved"));
}

#[test]
fn notes_that_keating_began_are_not_saved_yet() {
    let notes = json!({ "type": "notes", "id": "notes", "title": "Open questions", "value": "The Sun?" });
    let mut bench = Bench::new(json!([goal(), notes]), px(420.0));
    bench.click("Name the two bulges");
    bench.expect("Your notes: Open questions");
    assert!(!bench.has("Edit"));
}

#[test]
fn what_is_written_beside_a_choice_reaches_the_tutor() {
    let question = json!({
        "type": "question", "id": "count", "kind": "choice", "prompt": "How many high tides does a day have?",
        "choices": [{ "id": "one", "label": "One" }, { "id": "two", "label": "Two" }], "allowText": true,
    });
    let mut bench = Bench::new(json!([question]), px(420.0));
    bench.click("Two");
    bench.click("Your answer");
    bench.write("The Earth turns through both. ");
    bench.click("Send answer");
    bench.expect("Answer saved.");
    assert_eq!(last(&mut bench), Deed::ChooseOption { option_ids: vec!["two".to_owned()] });
    let said = bench.table(|table| table.said.clone());
    let told = "Answered: How many high tides does a day have?\nIn my own words: The Earth turns through both.";
    assert_eq!(said, [told]);
}

fn check() -> Value {
    let questions = json!([
        { "id": "count", "prompt": "How many high tides does a day have?",
          "choices": [{ "id": "one", "label": "One" }, { "id": "two", "label": "Two" }] },
        { "id": "why", "prompt": "Why is there one on the far side?" },
    ]);
    json!({ "type": "question-group", "id": "check", "title": "Before we go on", "topic": "the tides",
            "intro": "Two short questions. Nobody grades them.", "questions": questions })
}

#[test]
fn a_quick_check_is_answered_with_the_keyboard_and_handed_in_once() {
    let mut bench = Bench::new(json!([check()]), px(420.0));
    bench.expect("Question 1 of 2");
    bench.click("Before you start");
    bench.expect("Two short questions. Nobody grades them.");

    bench.click("One");
    bench.press("b");
    bench.press("enter");
    bench.expect("Question 2 of 2");
    bench.click("Your answer");
    bench.write("The water there is pulled less than the Earth.");

    bench.table(|table| table.is_full = true);
    bench.click("Finish check");
    bench.expect("Your answers are ready. Try saving again.");
    assert_eq!(count(&mut bench), 0);
    bench.click("Retry save answers");
    bench.expect("Check complete. Answers saved.");
    let Deed::SubmitQuestionGroup { responses } = last(&mut bench) else { panic!("the answers were kept") };
    let named: Vec<_> = responses.iter().map(|response| response.question_id.as_str()).collect();
    assert_eq!(named, ["count", "why"]);
    assert_eq!(serde_json::to_value(&responses[0].answer).unwrap()["optionIds"], json!(["two"]));

    bench.click("Your answers");
    bench.expect("How many high tides does a day have?");
}

fn deck() -> Value {
    let cards = json!([
        { "id": "spring", "front": "When is the tide highest?", "back": "At **new** and full Moon." },
        { "id": "neap", "front": "What is a neap tide?", "back": "A weak one, when Sun and Moon pull across." },
    ]);
    json!({ "type": "deck", "id": "deck", "title": "Words of the sea", "topic": "tides", "description": "",
            "cards": cards })
}

#[test]
fn flashcards_are_rated_one_by_one_and_saved_at_the_end() {
    let mut bench = Bench::new(json!([deck()]), px(460.0));
    bench.expect("1 of 2");
    bench.expect("When is the tide highest?");
    // Nobody rates an answer that they have not seen.
    bench.press("3");
    bench.expect("1 of 2");

    bench.click("Reveal answer");
    bench.expect("At new and full Moon.");
    bench.press("1");
    bench.expect("2 of 2");
    bench.expect("Marked for more practice. Keep going.");
    assert_eq!(count(&mut bench), 0);

    // The card has the keyboard, so Space turns it.
    bench.press("space");
    bench.expect("A weak one, when Sun and Moon pull across.");
    bench.table(|table| table.is_full = true);
    bench.click("Good, back in 1d");
    bench.expect("Final rating is ready to retry.");
    bench.click("Retry save deck");
    bench.expect("Deck complete. Session complete. 2 cards reviewed.");
    let Deed::CompleteDeck { ratings, summary } = last(&mut bench) else { panic!("the round was kept") };
    let given: Vec<_> = ratings.iter().map(|card| (card.card_id.as_str(), card.rating)).collect();
    assert_eq!(given, [("spring", 0), ("neap", 2)]);
    assert_eq!((summary.reviewed, summary.lapses), (2, 1));
}

#[test]
fn an_answer_can_show_itself_after_a_while() {
    let mut bench = Bench::new(json!([deck()]), px(460.0));
    let wait = |bench: &mut Bench, millis: u64| {
        // The clock of the deck ticks five times a second, and each tick sets the next one.
        for _ in 0..millis / 200 {
            bench.theatre.studio.wait(&bench.stage, Duration::from_millis(200));
        }
    };
    bench.click("Reveal: Off");
    bench.click("5 s");
    wait(&mut bench, 4_000);
    bench.expect("Reveal answer");
    bench.click("Pause reveal timer");
    wait(&mut bench, 10_000);
    bench.expect("Reveal answer");
    bench.click("Resume reveal timer");
    wait(&mut bench, 1_200);
    bench.expect("Hide answer");
    // It never rates.
    assert_eq!(count(&mut bench), 0);
}

#[test]
fn a_card_can_be_kept() {
    let mut bench = Bench::new(json!([deck()]), px(460.0));
    bench.click("Keep this card");
    let store = bench.theatre.studio.cx.update(|cx| keating_frame::bookmarks::all(cx));
    assert_eq!(store, ["spring"]);
}

fn handoff() -> Value {
    json!({ "type": "handoff", "id": "handoff", "target": "web", "reason": "Your class shares this course on the web.",
            "context": "Course: The sea, week 3" })
}

#[test]
fn a_handoff_opens_the_web_and_is_recorded() {
    let mut bench = Bench::new(json!([handoff()]), px(260.0));
    bench.click("Open Keating web");
    assert_eq!(*bench.theatre.visited.borrow(), ["https://chat.keating.help/"]);
    bench.expect("Handoff recorded.");
    // It can be opened again, and is recorded once.
    bench.click("Open Keating web");
    assert_eq!(bench.theatre.visited.borrow().len(), 2);
    assert_eq!(count(&mut bench), 1);
}

#[test]
fn a_plan_says_its_title_once() {
    let mut bench = Bench::new(json!([plan()]), px(420.0));
    let Node::StudyPlan(plan) = bench.table(|table| table.work.document.nodes[0].clone()) else { panic!("a plan") };
    let title = plan.title.expect("it has a title");
    let names = bench.theatre.studio.names(&bench.stage);
    assert_eq!(names.iter().filter(|name| name.contains(&title)).count(), 1, "{names:?}");
}

#[test]
fn how_they_look() {
    let mut bench = Bench::new(json!([goal(), plan(), check(), handoff()]), px(1_150.0));
    bench.click("Name the two bulges");
    bench.click("Two");
    bench.photograph("activities-simple");

    let notes = json!({ "type": "notes", "id": "notes", "title": "What I still wonder",
                        "value": "Does the Sun pull as well? How much of a tide is its work?" });
    let mut bench = Bench::new(json!([deck(), notes]), px(700.0));
    bench.click("Reveal answer");
    bench.photograph("activities-deck");
}
