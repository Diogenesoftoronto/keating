//! Work that the learner does away from the lesson: steps, notes, a draft, files, and handing it in.

mod bench;

use std::{fs, path::PathBuf, time::Duration};

use bench::Bench;
use gpui::px;
use keating_contracts::{
    activity::{Deed, TaskWork, keep::TaskDraft},
    time,
};
use keating_frame::{ActiveKeating as _, files::Chosen, now, stage::Theatre};
use keating_store::tasks::Kept;
use serde_json::{Value, json};

const HOUR: i64 = 3_600_000;

fn in_hours(hours: i64) -> String {
    time::format(now() + hours * HOUR).expect("a moment")
}

fn fieldwork() -> Value {
    let items = json!([
        { "id": "place", "title": "Choose a place at the water", "detail": "A pier or a wall is best." },
        { "id": "high", "title": "Write down when the water is highest" },
        { "id": "low", "title": "Write down when it is lowest" },
    ]);
    json!([{
        "type": "task", "id": "watch", "kind": "fieldwork", "title": "Watch one tide",
        "brief": "Go to the water on **two** days in a row.\n\nThe times are not the same on both days. Why?",
        "criteria": ["Both days have a time for high and low water", "You say why the times moved"],
        "items": items, "estimatedMinutes": 40, "dueAt": in_hours(30),
        "submission": { "format": "text", "label": "What you saw", "targetWords": 80 },
    }])
}

/// What the learner did last.
fn last(bench: &mut Bench) -> Option<Deed> {
    bench.table(|table| table.work.receipts().last().map(|receipt| receipt.action.deed.clone()))
}

fn kept(theatre: &mut Theatre, node: &str, round: Option<f64>) -> Option<Kept> {
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    theatre.runtime.block_on(store.tasks().open("tides", node, round)).expect("the store answers")
}

/// Files that the learner chooses in the system's window, one after the other.
fn choose(bench: &mut Bench, files: Vec<PathBuf>) {
    bench.theatre.studio.cx.update(|cx| cx.set_global(Chosen(files.into_iter().map(Some).collect())));
}

#[test]
fn a_task_is_worked_on_and_handed_in() {
    let mut bench = Bench::new(fieldwork(), px(980.0));
    bench.expect("0 of 3 done");
    bench.click("Choose a place at the water");
    bench.expect("1 of 3 done");
    // A note goes with the step.
    bench.until("Add a note to Write down when the water is highest");
    bench.click("Add a note to Write down when the water is highest");
    bench.write("At ten past nine");
    bench.click("Write down when the water is highest");
    let note = Some("At ten past nine".to_owned());
    assert_eq!(last(&mut bench), Some(Deed::CompleteTaskItem { item_id: "high".to_owned(), completed: true, note }));
    bench.expect("Recorded: At ten past nine");
    bench.photograph("task-1-steps");

    bench.click("What you saw");
    bench.write("The water came back fifty minutes later.");
    bench.expect("7 of about 80 words");
    bench.theatre.studio.wait(&bench.stage, Duration::from_millis(700));
    let Some(Kept::Draft(draft)) = kept(&mut bench.theatre, "watch", None) else { panic!("the draft is kept") };
    assert_eq!(draft.submission, "The water came back fifty minutes later.");

    let photo = bench.theatre.folder().join("page.txt");
    fs::write(&photo, "a scan of my notebook").unwrap();
    choose(&mut bench, vec![photo.clone()]);
    bench.click("Attach files");
    bench.until("Remove page.txt");
    fs::write(&photo, "changed later").unwrap();
    bench.photograph("task-2-draft");

    bench.table(|table| table.is_full = true);
    bench.click("Record findings");
    bench.expect("The disk is full.");
    bench.click("Record findings");
    let Some(Deed::SubmitTask(TaskWork { submission, attachments, round })) = last(&mut bench) else {
        panic!("it is handed in")
    };
    let files = attachments.expect("the file goes with it");
    assert_eq!((&*submission, round, files.len()), ("The water came back fifty minutes later.", None, 1));

    bench.expect("You handed in");
    assert!(!bench.has("Record findings") && !bench.has("Remove page.txt"));
    // The learner can take the file out again, as it was when they added it.
    let copy = bench.theatre.folder().join("copy.txt");
    choose(&mut bench, vec![copy.clone()]);
    bench.click("Save a copy of page.txt");
    bench.until(&format!("page.txt is saved as {}.", copy.display()));
    assert_eq!(fs::read_to_string(&copy).unwrap(), "a scan of my notebook");
    bench.photograph("task-3-handed-in");
}

#[test]
fn a_draft_is_there_on_another_day() {
    let essay = json!([{
        "type": "task", "id": "essay", "kind": "draft", "title": "Explain the far tide", "round": 2,
        "brief": "One page, for somebody who has never seen the sea.",
        "submission": { "format": "text", "targetWords": 300 },
    }]);
    let draft = TaskDraft { submission: "Most people think of the Moon.".to_owned(), ..TaskDraft::default() };
    let before = |theatre: &mut Theatre| {
        let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
        theatre.runtime.block_on(store.tasks().keep("tides", "essay", Some(2.0), draft)).expect("it is kept");
    };
    let mut bench = Bench::after(before, essay, px(520.0));
    bench.until("6 of about 300 words");
    bench.expect("Round 2");
    bench.click("Your submission");
    bench.press("ctrl-end");
    bench.write(" Few think of the Earth.");
    // The learner leaves in the middle of it.
    let Some(Kept::Draft(draft)) = kept(&mut bench.leave(), "essay", Some(2.0)) else { panic!("the draft is kept") };
    assert_eq!(draft.submission, "Most people think of the Moon. Few think of the Earth.");
}

#[test]
fn a_task_can_be_read_before_it_opens_and_handed_in_late() {
    let task = |id: &str, title: &str, more: Value| {
        let mut task = json!({
            "type": "task", "id": id, "kind": "assignment", "title": title, "brief": "Draw both bulges.",
            "submission": { "format": "link", "label": format!("Link for {title}") },
        });
        task.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        task
    };
    let early = task("early", "A task for next week", json!({ "availableFrom": in_hours(24 * 7) }));
    let mut bench = Bench::new(json!([early]), px(420.0));
    bench.fill("Link for A task for next week", "https://example.org/bulges");
    bench.click("Submit assignment");
    assert_eq!(last(&mut bench), None);

    let late = task("late", "A task from last week", json!({ "dueAt": in_hours(-24 * 7) }));
    let mut bench = Bench::new(json!([late]), px(420.0));
    // An empty page is not work.
    bench.click("Submit assignment");
    assert_eq!(last(&mut bench), None);
    bench.fill("Link for A task from last week", "https://example.org/bulges");
    bench.photograph("task-4-late");
    bench.click("Submit assignment");
    let work = TaskWork { submission: "https://example.org/bulges".to_owned(), attachments: None, round: None };
    assert_eq!(last(&mut bench), Some(Deed::SubmitTask(work)));
}

#[test]
fn every_kind_has_its_own_words() {
    let person = json!({
        "type": "task", "id": "person", "kind": "person", "title": "Talk to a harbour pilot", "dueAt": in_hours(50),
        "brief": "She brings ships in **with** the tide.", "criteria": ["The harbour’s own page about pilots"],
        "items": [{ "id": "how", "title": "How do you know when the water turns?" }],
        "submission": { "format": "text", "label": "What you learned" },
    });
    let connect = json!({
        "type": "task", "id": "connect", "kind": "connect", "title": "Tell somebody why",
        "brief": "There are two bulges because the Earth is pulled as well.",
        "items": [{ "id": "say", "title": "Explain it at dinner" }], "criteria": ["Let them guess first"],
    });
    let speech = json!({
        "type": "task", "id": "speech", "kind": "practice", "title": "Explain it in two minutes",
        "brief": "Without notes.",
        "submission": { "format": "text", "capture": { "kind": "audio", "timeLimitSeconds": 120 } },
    });
    let mut bench = Bench::new(json!([person, connect, speech]), px(1250.0));
    bench.expect("up to 2 min");
    bench.expect("Save what you learned");
    bench.expect("Log this session");
    // An idea to share has nothing to hand in here.
    assert!(!bench.has("Share what happened"));
    bench.photograph("task-5-kinds");
}
