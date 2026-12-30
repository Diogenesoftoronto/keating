//! What a learner does in a plan and in notes: it is kept, the tutor hears of it, and it is there the next day.

use gpui::{App, Role, Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    Place, Screen,
    stage::{Script, Theatre},
};
use keating_screen_lesson::SCREEN;

const LESSON: &str = "Here is a plan for two evenings.\n\n\
```openui lifecycle=resumable id=evenings\n\
root = LearningSurface([plan, notes])\n\
plan = StudyPlan(\"plan\", \"Tides in two evenings\", [\
{id: \"pull\", title: \"What pulls the water\", detail: \"Read the first page and draw it.\", estimatedMinutes: 15}, \
{id: \"far\", title: \"The bulge on the far side\", estimatedMinutes: 20}], \"resumable\", \
\"From the pull of the Moon to both tides.\")\n\
notes = SharedNotes(\"notes\", \"What I still wonder\", \"resumable\", \"\", \"Write down one question\")\n\
```";

fn has(label: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| !window.find_all_by_label(label).is_empty()
}

#[test]
fn a_plan_and_notes_are_there_the_next_day() {
    static SCREENS: [Screen; 1] = [SCREEN];
    let answers = [LESSON, "Good. Then the far side comes next.", "A good question. The Sun pulls as well."];
    let mut theatre = Theatre::new(Script(answers.map(str::to_owned).to_vec()), &SCREENS);
    theatre.connect();
    let window = size(px(1100.0), px(900.0));
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Plan two evenings about the tides.");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the plan", has("Tides in two evenings"));

    // The next step as a question, which the learner reads and sends.
    theatre.studio.click(&stage, "Start");
    let asked = "Help me start this study plan step: What pulls the water";
    theatre.until(&stage, "the words in the field", move |window, _| {
        window.find_by_label("Message Keating").value().is_some_and(|value| value == asked)
    });
    theatre.studio.press(&stage, "secondary-a");
    theatre.studio.press(&stage, "backspace");

    theatre.studio.click(&stage, "What pulls the water");
    theatre.until(&stage, "the step to be done", has("1 of 2"));
    theatre.studio.click(&stage, "Your notes: What I still wonder");
    theatre.studio.write(&stage, "Does the Sun pull as well?");
    theatre.studio.click(&stage, "Save notes");
    // The question, the two deeds, and what the tutor said to each.
    theatre.until(&stage, "the tutor's word on both", |window, _| {
        window.elements().iter().filter_map(|element| element.label()).any(|name| name.ends_with("6 messages"))
    });
    // The learner reads what they did in words, not in the names that the app gives to things.
    theatre.until(&stage, "what the learner noted", has("Does the Sun pull as well?"));
    assert!(!theatre.studio.has(&stage, "Node Id") && !theatre.studio.has(&stage, "Type"));
    theatre.studio.scroll(&stage, "Keating", px(-900.0));
    theatre.until(&stage, "the notes to be kept", has("Edit"));
    theatre.studio.photograph_both(&stage, "activities-in-a-lesson");

    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.until(&stage, "the lesson from yesterday", |window, _| !window.find_all_by_role(Role::Article).is_empty());
    theatre.studio.scroll(&stage, "Keating", px(-900.0));
    theatre.until(&stage, "the step that was done", has("1 of 2"));
    theatre.until(&stage, "the notes", has("Does the Sun pull as well?"));
}
