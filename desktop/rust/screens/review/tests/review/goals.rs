//! What the learner works towards: a goal moved step by step, and a plan that the tutor and the learner both change.

use gpui::{px, size};
use keating_frame::{
    ActiveKeating as _, Place,
    stage::{Line, Play, Theatre},
};
use keating_kit::{Choices, TextScale};
use keating_tutor::plans::{self, Change};
use serde_json::{Value, json};

use crate::{
    homework::{answer, put_lesson, said},
    *,
};

const HOUR: i64 = 3_600_000;
const PLAN: &str = r#"Here is a way there.

```openui lifecycle=resumable id=way
root = LearningSurface([way], "Study plan: tides")
way = StudyPlan("way", "Tides, from the shore to the sky", [{id: "see", title: "See it", detail: "Two heights at one harbour."}, {id: "why", title: "Why the Moon pulls", estimatedMinutes: 25}, {id: "far", title: "The bulge on the far side"}], "resumable", "By the end you can say **why** there are two tides a day.")
```
"#;

fn step(id: &str, title: &str, kind: &str, status: &str) -> Value {
    json!({ "id": id, "order": 0, "title": title, "kind": kind, "status": status, "successCriteria": ["You can say it without looking", "A friend understands it"],
        "description": "Work through two examples, then one of your own." })
}

fn learner() -> Theatre {
    let mut theatre = Theatre::new(Play((0..12).map(|_| Line::Then(answer)).collect()), &SCREENS);
    theatre.memory.set_time(NOW);
    put_lesson(
        &mut theatre,
        "tides",
        "Two tides a day",
        &[said("user", "Plan it with me", NOW - 30 * HOUR), said("assistant", PLAN, NOW - 29 * HOUR)],
    );
    let goal = json!({ "id": "tide", "title": "Read a tide table and explain it", "status": "active", "createdAt": NOW - 9 * DAY, "updatedAt": NOW - DAY,
        "description": "From the numbers on the page to the reason in the sky.", "motivation": "I want to sail in spring.", "targetDate": "2027-03-01",
        "steps": [step("read", "Read the four numbers of a day", "concept", "done"), step("springs", "Predict a spring tide", "practice", "not_started"),
                  step("trip", "Plan a morning at the harbour", "project", "not_started")] });
    let reached = json!({ "id": "knots", "title": "Tie three knots", "status": "completed", "createdAt": NOW - 40 * DAY, "updatedAt": NOW - 20 * DAY,
        "description": "", "steps": [step("bowline", "A bowline", "practice", "done")] });
    theatre.memory.set("keating-db/goals", "tide", goal);
    theatre.memory.set("keating-db/goals", "knots", reached);
    theatre
}

/// What waits in the field of a lesson.
fn draft(theatre: &mut Theatre, lesson: &str) -> String {
    theatre.studio.cx.update(|cx| cx.keating().lessons.read(cx).draft(lesson).words)
}

#[test]
fn a_goal_is_moved_step_by_step() {
    let mut theatre = learner();
    let stage = theatre.open(Place::at("review"), size(px(1180.0), px(860.0)));
    sees(&mut theatre, &stage, "What is due");
    theatre.studio.click(&stage, "Goals and plans");
    sees(&mut theatre, &stage, "Goal: Read a tide table and explain it. 1 of 3 steps done.");
    sees(&mut theatre, &stage, "By Monday 1 March 2027");
    sees(&mut theatre, &stage, "Predict a spring tide. Next. Practice. not started");
    sees(&mut theatre, &stage, "Tides, from the shore to the sky. 0 of 3 done. Next: See it.");
    theatre.studio.photograph_both(&stage, "review-40-goals");

    // By keyboard, and a second time.
    tab_to(&mut theatre, &stage, "Mark step “Predict a spring tide”, currently not started");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Predict a spring tide. Next. Practice. in progress");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Goal: Read a tide table and explain it. 2 of 3 steps done.");
    sees(&mut theatre, &stage, "Plan a morning at the harbour. Next. Project. not started");
    let kept = theatre.memory.get("keating-db/goals", "tide").unwrap();
    assert_eq!((&kept["steps"][1]["status"], &kept["status"]), (&json!("done"), &json!("active")));
    assert!(kept["steps"][1]["completedAt"].is_string());
    theatre.studio.click(&stage, "Mark step “Plan a morning at the harbour”, currently not started");
    sees(&mut theatre, &stage, "Mark step “Plan a morning at the harbour”, currently in progress");
    theatre.studio.click(&stage, "Mark step “Plan a morning at the harbour”, currently in progress");
    sees(&mut theatre, &stage, "Goal: Read a tide table and explain it. 3 of 3 steps done.");
    assert_eq!(theatre.memory.get("keating-db/goals", "tide").unwrap()["status"], "completed");

    // Words for a new goal wait in the field of a new lesson.
    theatre.studio.click(&stage, "Set another goal");
    assert!(draft(&mut theatre, "").starts_with("I want to set a goal."));
}

#[test]
fn a_plan_is_followed_changed_and_agreed_to() {
    let mut theatre = learner();
    theatre.connect();
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let revise = |change: Value| {
        let change = Change::read(&change).unwrap();
        theatre.runtime.block_on(plans::revise(&store, "tides", "way", change)).unwrap();
    };
    revise(
        json!({ "change": "insert-prerequisite", "item_id": "why", "items": [{ "id": "fall", "title": "What falling together means" }] }),
    );
    theatre
        .runtime
        .block_on(store.settings().set("keating_ui_settings", &json!({ "planChanges": "approval" })))
        .unwrap();
    revise(
        json!({ "change": "expand-item", "item_id": "far", "items": [{ "id": "near", "title": "The near side" }, { "id": "both", "title": "Both sides at once" }] }),
    );

    let stage = theatre.open(Place::new("review", "goals"), size(px(1180.0), px(860.0)));
    sees(&mut theatre, &stage, "1 proposed change waits for you");
    theatre.studio.click(&stage, "Open plan");
    sees(&mut theatre, &stage, "Proposed plan change: Split “The bulge on the far side” into 2 steps");
    sees(&mut theatre, &stage, "Added \"What falling together means\" before \"Why the Moon pulls\"");
    theatre.studio.photograph_both(&stage, "review-41-plan");
    theatre.studio.click(&stage, "Accept");
    sees(&mut theatre, &stage, "Accepted. The plan is updated.");
    sees(&mut theatre, &stage, "Both sides at once");
    sees(&mut theatre, &stage, "Split \"The bulge on the far side\" into 2 steps. Accepted by you.");

    // What the learner ticks off comes after the change that they agreed to, and the tutor hears of it.
    theatre.until(&stage, "the step kept by the lesson", |window, _| is_enabled(window, "See it"));
    // The tutor changes it once more in the moment before, and nothing on the page knows of that yet.
    let change = json!({ "change": "insert-prerequisite", "item_id": "far", "items": [{ "id": "pause", "title": "Draw both forces" }] });
    let change = Change::read(&change).unwrap();
    theatre.runtime.block_on(store.settings().set("keating_ui_settings", &json!({}))).unwrap();
    theatre.runtime.block_on(plans::revise(&store, "tides", "way", change)).unwrap();
    theatre.studio.click(&stage, "See it");
    let is_done = |theatre: &Theatre| {
        let session = theatre.memory.get("sessions", "tides").unwrap()["messages"].to_string();
        session.contains("Completed: See it")
    };
    for _ in 0..50 {
        if is_done(&theatre) {
            break;
        }
        theatre.studio.wait(&stage, std::time::Duration::from_millis(100));
    }
    assert!(is_done(&theatre), "the lesson has the deed");
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    let plans = theatre.runtime.block_on(store.plans(keating_frame::local)).unwrap();
    assert_eq!((plans[0].progress(), plans[0].changes.len()), ((1, 6), 3));
    theatre.studio.click(&stage, "Show the plan as it was before");
    sees(&mut theatre, &stage, "The plan before the last change, revision");
    theatre.studio.photograph(&stage, "review-42-plan-changes");

    // The next step waits in the field of its lesson.
    theatre.studio.click(&stage, "Start");
    assert_eq!(draft(&mut theatre, "tides"), "Help me start this study plan step: What falling together means");
}

#[test]
fn goals_and_plans_fit_a_narrow_window_and_large_letters() {
    let mut theatre = learner();
    let stage = theatre.open(Place::new("review", "goals"), size(px(760.0), px(900.0)));
    sees(&mut theatre, &stage, "Tides, from the shore to the sky.");
    theatre.studio.photograph(&stage, "review-narrow-goals");
    theatre.studio.click(&stage, "Open plan");
    sees(&mut theatre, &stage, "What changed");
    theatre.studio.photograph(&stage, "review-narrow-plan");
    theatre.studio.click(&stage, "Back to your goals");
    let choices = Choices { text_scale: TextScale::Larger, high_contrast: true, ..Choices::default() };
    theatre.studio.choose(&stage, choices);
    sees(&mut theatre, &stage, "Tides, from the shore to the sky.");
    theatre.studio.photograph(&stage, "review-large-goals");
}
