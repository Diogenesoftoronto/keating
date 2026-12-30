//! The tutor changes a study plan that is on the page: at once, or with the learner's word when they want to be asked.

use gpui::{App, Role, Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    ActiveKeating as _, Place, Screen,
    stage::{Line, Play, Script, Theatre, last_answer},
};
use keating_screen_lesson::SCREEN;
use serde_json::json;

static SCREENS: [Screen; 1] = [SCREEN];

const PLAN: &str = "Here is a plan.\n\n\
```openui lifecycle=resumable id=evenings\n\
root = LearningSurface([plan])\n\
plan = StudyPlan(\"plan\", \"Tides in two evenings\", [\
{id: \"pull\", title: \"What pulls the water\"}, {id: \"far\", title: \"The bulge on the far side\"}], \"resumable\")\n\
```";

fn has(label: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| !window.find_all_by_label(label).is_empty()
}

/// A tutor that writes a plan and then splits its second step.
fn tutor(at_last: &'static str) -> Theatre {
    let split = json!({
        "plan_document_id": "evenings", "change": "expand-item", "item_id": "far",
        "items": [
            { "id": "fall", "title": "Falling together" },
            { "id": "late", "title": "Why the tides come later each day", "detail": "Draw the Moon on two days." },
        ],
    });
    let lines = vec![Line::Say(PLAN), Line::Use("revise_study_plan", split), Line::Say(at_last)];
    let mut theatre = Theatre::new(Play(lines), &SCREENS);
    theatre.connect();
    theatre
}

#[test]
fn a_plan_on_the_page_changes_with_the_tutor() {
    let mut theatre = tutor("Your second evening has two steps now.");
    let stage = theatre.open(Place::at("lesson"), size(px(1100.0), px(1000.0)));
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Plan two evenings about the tides.");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the plan", has("The bulge on the far side"));
    // What the learner did in it stays when the tutor changes it.
    theatre.studio.click(&stage, "What pulls the water");
    theatre.until(&stage, "the new steps in the plan", has("Falling together"));
    // The step that was split is done when its own steps are, and is not counted.
    theatre.until(&stage, "the step that was done", has("1 of 3"));
}

#[test]
fn a_learner_who_wants_to_be_asked_decides() {
    let mut theatre = tutor("Accept it, or tell me what you would like to change.");
    let store = theatre.studio.cx.update(|cx| cx.keating().store.clone());
    theatre.run(store.settings().set("keating_ui_settings", &json!({ "planChanges": "approval" }))).unwrap();
    let window = size(px(1100.0), px(1000.0));
    let stage = theatre.open(Place::at("lesson"), window);
    let ask = |theatre: &mut Theatre, words: &str| {
        theatre.studio.click(&stage, "Message Keating");
        theatre.studio.write(&stage, words);
        theatre.studio.press(&stage, "enter");
    };
    ask(&mut theatre, "Plan two evenings about the tides.");
    theatre.until(&stage, "the plan", has("The bulge on the far side"));
    theatre.until(&stage, "the end of the answer", |_, cx| last_answer(cx).starts_with("Here is a plan."));
    ask(&mut theatre, "The second evening is too much for me.");
    theatre.until(&stage, "the question", has("Split “The bulge on the far side” into 2 steps"));
    theatre.until(&stage, "the tutor's words", |_, cx| last_answer(cx).starts_with("Accept it"));
    assert!(!theatre.studio.has(&stage, "Falling together"), "the plan is not changed yet");
    theatre.studio.photograph_both(&stage, "plan-change");
    theatre.studio.click(&stage, "Accept");
    theatre.until(&stage, "what came of it", has("Accepted. The plan is updated."));
    theatre.until(&stage, "the new steps in the plan", has("Falling together"));
    assert!(!theatre.studio.has(&stage, "Decline"));

    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.until(&stage, "the lesson from yesterday", |window, _| !window.find_all_by_role(Role::Article).is_empty());
    theatre.until(&stage, "what came of it", has("Accepted. The plan is updated."));
    theatre.until(&stage, "the new steps in the plan", has("Falling together"));
}
