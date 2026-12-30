//! Work that a lesson gave: found on the board, done step by step, handed in, answered. And a check that was left open.

use std::time::Duration;

use gpui::{px, size};
use keating_contracts::{
    activity::{TaskWork, keep},
    learning::homework::presentations,
    message::Message,
    openui::{Reply, Scope},
    session::Session,
    time,
};
use keating_frame::{
    ActiveKeating as _, Place,
    files::Chosen,
    stage::{Line, Play, Theatre, last_answer},
};
use keating_kit::{Choices, TextScale};
use keating_tutor::answers::Step;
use serde_json::{Value, json};

use crate::*;

const HOUR: i64 = 3_600_000;
const SECOND: &str =
    "The breathing is a **good picture**. Now say what breathes: which force lifts the water, and why twice?";

/// What the tutor wrote in the lesson `id`, with a task in it.
fn gives(id: &str, task: &str) -> String {
    format!(
        "Try it yourself.\n\n```openui lifecycle=resumable id={id}\nroot = LearningSurface([task], \"Homework\")\ntask = {task}\n```\n"
    )
}

fn harbour(due: i64) -> String {
    let brief = "**Look** at a harbour, or at a tide table, twice in one day. Then explain the difference with \\\\(a \\\\approx \\\\frac{2GMr}{d^3}\\\\).";
    let criteria = "\"Both heights have a time\", \"The reason names the Moon\"";
    let steps = "{id: \"noon\", title: \"Go at noon\", detail: \"Note the height and the time.\"}, \
                 {id: \"six\", title: \"Go again six hours later\"}";
    let due = time::format(due).unwrap();
    let task = format!(
        "Assignment(\"watch\", \"Watch the water\", \"{brief}\", [{criteria}], \"workspace\", 20, [{steps}], \"{due}\")"
    );
    gives("harbour", &task)
}

pub fn said(role: &str, text: &str, at: i64) -> Value {
    json!({ "role": role, "content": [{ "type": "text", "text": text }], "timestamp": at })
}

/// Puts a lesson into the store, with the records that it leaves of its tasks.
pub fn put_lesson(theatre: &mut Theatre, id: &str, title: &str, messages: &[Value]) -> Vec<Value> {
    let at = |message: &Value| message["timestamp"].as_i64().unwrap();
    let mut records = Vec::new();
    for (index, message) in messages.iter().enumerate().filter(|(_, message)| message["role"] == "assistant") {
        let mut reply =
            Reply::new(Scope::reply(id, index, Some(at(message))), time::format(at(message)).unwrap(), |wall| wall);
        reply.push(message["content"][0]["text"].as_str().unwrap());
        reply.finish();
        for record in reply.documents().flat_map(|document| presentations(document, id, at(message))) {
            theatre.memory.set("keating-db/openui-presentations", record["id"].as_str().unwrap(), record.clone());
            records.push(record);
        }
    }
    let session = json!({
        "id": id, "title": title, "titleSource": "user", "messages": messages, "model": null, "thinkingLevel": "off",
        "createdAt": time::format(at(&messages[0])).unwrap(), "lastModified": time::format(at(messages.last().unwrap())).unwrap(),
    });
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let saving = store.sessions().save(serde_json::from_value::<Session>(session).unwrap());
    theatre.runtime.block_on(saving).unwrap();
    records
}

/// The tutor hears of every step. This is what it says to each of them.
pub fn answer(step: &Step) -> Line {
    let heard: String = step.messages.last().into_iter().flat_map(Message::texts).collect();
    Line::Say(if heard.contains("submit-task") {
        "You saw it: **high at noon, low at six**. What would you expect at midnight?"
    } else if heard.contains("My answer: ") {
        "Right, and the far side is what most people forget."
    } else {
        "Good. Go on."
    })
}

fn homework() -> Theatre {
    let mut theatre = Theatre::new(Play((0..12).map(|_| Line::Then(answer)).collect()), &SCREENS);
    theatre.memory.set_time(NOW);
    let question = said("user", "Why are there two tides?", NOW - 3 * HOUR);
    put_lesson(
        &mut theatre,
        "tides",
        "Two tides a day",
        &[question, said("assistant", &harbour(NOW + 29 * HOUR), NOW - 2 * HOUR)],
    );
    let draft = gives(
        "essay",
        "Draft(\"essay\", \"A letter from the coast\", \"Write to somebody who has never seen the sea.\", [\"It says what \
         moves\"], \"workspace\", 200, 2)",
    );
    let first = draft.replace(", 200, 2)", ", 200, 1)");
    let messages = [
        said("user", "Can I write something?", NOW - 9 * DAY),
        said("assistant", &first, NOW - 9 * DAY + 1),
        said("user", "My first draft", NOW - 8 * DAY),
        said("assistant", &draft.replace("Try it yourself.", SECOND), NOW - 8 * DAY + 1),
    ];
    let records = put_lesson(&mut theatre, "letters", "Letters from the coast", &messages);
    // The first round lies beside the activity, as the web app keeps it.
    let work = TaskWork {
        submission: "Dear Ana,\n\nthe sea breathes twice a day.".into(),
        attachments: None,
        round: Some(1.0),
    };
    let copy = keep::handed_in("essay", &work, &time::format(NOW - 8 * DAY).unwrap());
    let name = keep::task_key(records[0]["documentId"].as_str().unwrap(), "essay", Some(1.0));
    theatre.memory.set(
        "keating-submissions/tasks",
        &name,
        json!({ "id": name, "value": copy, "changedAt": NOW - 8 * DAY }),
    );
    theatre
}

#[test]
fn a_task_is_done_step_by_step_handed_in_and_answered() {
    let mut theatre = homework();
    theatre.connect();
    let stage = theatre.open(Place::at("review"), size(px(1180.0), px(860.0)));
    sees(&mut theatre, &stage, "Assignment. Watch the water. Look at a harbour, or at a tide table, twice in one day.");
    let item = label_on(&mut theatre, &stage, "Assignment. Watch the water.");
    assert!(
        item.contains("Due tomorrow at")
            && item.contains("0 of 2 steps done")
            && item.contains("From “Two tides a day”")
    );
    assert!(label_on(&mut theatre, &stage, "Learning items").ends_with("2 assignments"));
    tab_to(&mut theatre, &stage, "Start");
    theatre.studio.photograph_both(&stage, "review-30-assignments");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Steps: 0 of 2 done");

    // A step counts at once, and again after the learner thought better of it.
    theatre.until(&stage, "the lesson behind the page", |window, _| is_enabled(window, "Go at noon"));
    theatre.studio.click(&stage, "Go at noon");
    sees(&mut theatre, &stage, "Steps: 1 of 2 done");
    theatre.studio.click(&stage, "Go again six hours later");
    sees(&mut theatre, &stage, "Steps: 2 of 2 done");
    theatre.studio.click(&stage, "Go again six hours later");
    sees(&mut theatre, &stage, "Steps: 1 of 2 done");
    theatre.studio.click(&stage, "Add a note");
    theatre.studio.write(&stage, "The gate was shut");

    theatre.studio.click(&stage, "Your submission");
    theatre.studio.write(&stage, "At noon the water stood at 3.1 m, at six at 0.4 m.");
    theatre.studio.wait(&stage, Duration::from_secs(1));
    sees(&mut theatre, &stage, "Draft saved");

    // A file goes with the work, and one that was chosen by mistake is taken out again.
    let files = tempfile::tempdir().unwrap();
    let [photo, wrong] = ["harbour.png", "wrong.txt"].map(|name| files.path().join(name));
    std::fs::write(&photo, vec![7; 40_000]).unwrap();
    std::fs::write(&wrong, "Nothing").unwrap();
    theatre.studio.cx.update(|cx| cx.set_global(Chosen([Some(photo), Some(wrong)].into())));
    theatre.studio.click(&stage, "Attach files");
    sees(&mut theatre, &stage, "harbour.png, 40 KB");
    theatre.until(&stage, "the first file", |window, _| is_enabled(window, "Attach files"));
    theatre.studio.click(&stage, "Attach files");
    sees(&mut theatre, &stage, "Attached files: 2 files");
    theatre.until(&stage, "the second file", |window, _| is_enabled(window, "Remove wrong.txt"));
    theatre.studio.click(&stage, "Remove wrong.txt");
    sees(&mut theatre, &stage, "Attached files: 1 file");
    theatre.studio.photograph_both(&stage, "review-31-assignment");

    // What is written stays when the learner looks at something else, also in the moment before it is saved.
    theatre.studio.click(&stage, "Your submission");
    theatre.studio.write(&stage, " The Moon had moved on.");
    theatre.studio.click(&stage, "Back to what is coming up");
    sees(&mut theatre, &stage, "Assignment. Watch the water.");
    theatre.until(&stage, "the draft on the list", |window, _| {
        window
            .elements()
            .iter()
            .filter_map(|element| element.label())
            .any(|label| label.contains("Draft saved on this device"))
    });
    theatre.studio.click(&stage, "Continue");
    theatre.until(&stage, "the button that hands it in", |window, _| is_enabled(window, "Submit assignment"));
    assert!(has_value(&mut theatre, &stage, "The Moon had moved on."));
    assert!(has_value(&mut theatre, &stage, "The gate was shut"));

    theatre.studio.click(&stage, "Submit assignment");
    sees(&mut theatre, &stage, "Tutor's reply");
    theatre.until(&stage, "the whole reply", |window, _| {
        window.elements().iter().filter_map(|element| element.label()).any(|label| label.contains("midnight"))
    });
    theatre.studio.photograph_both(&stage, "review-32-answered");
    let copy = files.path().join("copy.png");
    theatre.studio.cx.update(|cx| cx.set_global(Chosen([Some(copy.clone())].into())));
    theatre.studio.click(&stage, "Save a copy of harbour.png");
    sees(&mut theatre, &stage, "harbour.png is saved as");
    assert_eq!(std::fs::read(copy).unwrap().len(), 40_000);
    theatre.studio.click(&stage, "Dismiss");
    let lesson = theatre.memory.get("sessions", "tides").unwrap();
    let told = lesson["messages"].to_string();
    assert!(told.contains("Submit assignment: Watch the water") && told.contains("The Moon had moved on."), "{told}");
    theatre.studio.click(&stage, "Back to what is coming up");
    sees(&mut theatre, &stage, "Handed-in assignments");
    theatre.studio.click(&stage, "Read feedback");
    sees(&mut theatre, &stage, "Tutor's reply");
    theatre.studio.click(&stage, "Open in session");
}

#[test]
fn a_draft_shows_its_earlier_rounds() {
    let mut theatre = homework();
    let place = Place::new("review", "assignment/letters:draft:essay");
    let stage = theatre.open(place, size(px(1180.0), px(860.0)));
    sees(&mut theatre, &stage, "Round 1: your work and the tutor's feedback");
    theatre.studio.click(&stage, "Round 1: your work and the tutor's feedback");
    sees(&mut theatre, &stage, "Dear Ana,");
    theatre.studio.photograph_both(&stage, "review-33-second-round");
    assert!(starts_on(&mut theatre, &stage, "0 of about 200 words"));
}

#[test]
fn an_open_check_is_answered_in_the_lesson_it_came_from() {
    let mut theatre = homework();
    theatre.connect();
    let check = json!({ "id": "why", "topic": "Two bulges", "createdAt": NOW - 2 * DAY, "completed": false, "sessionId": "tides",
        "checklist": "- Say why there is a bulge on the side **away** from the Moon\n- Name the force" });
    theatre.memory.set("keating-db/verifications", "why", check);
    let stage = theatre.open(Place::at("review"), size(px(1180.0), px(860.0)));
    sees(&mut theatre, &stage, "Two bulges");
    theatre.studio.click(&stage, "Answer it");
    sees(&mut theatre, &stage, "Your answer, in your own words");
    theatre.studio.click(&stage, "Your answer, in your own words");
    theatre.studio.write(&stage, "The water there is pulled less than the Earth.");
    theatre.studio.photograph_both(&stage, "review-34-check");
    theatre.studio.click(&stage, "Back to what is coming up");
    sees(&mut theatre, &stage, "Two bulges");
    theatre.studio.click(&stage, "Answer it");
    assert!(has_value(&mut theatre, &stage, "The water there is pulled less than the Earth."));
    theatre.studio.click(&stage, "Answer in the lesson");
    theatre
        .until(&stage, "the answer of the tutor", |_, cx| last_answer(cx).contains("the far side is what most people"));
    let told = theatre.memory.get("sessions", "tides").unwrap()["messages"].to_string();
    assert!(told.contains("My answer: The water there is pulled less than the Earth."), "{told}");
    // Its lesson was told. Whether it is done is for the learner to say.
    assert_eq!(theatre.memory.get("keating-db/verifications", "why").unwrap()["completed"], false);
}

#[test]
fn an_assignment_fits_a_narrow_window_and_large_letters() {
    let mut theatre = homework();
    let stage = theatre.open(Place::at("review"), size(px(760.0), px(900.0)));
    sees(&mut theatre, &stage, "Assignment. Watch the water.");
    theatre.studio.photograph(&stage, "review-narrow-assignments");
    theatre.studio.choose(&stage, Choices { text_scale: TextScale::Larger, ..Choices::default() });
    tab_to(&mut theatre, &stage, "Start");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Steps: 0 of 2 done");
    theatre.studio.photograph(&stage, "review-large-assignment");
}
