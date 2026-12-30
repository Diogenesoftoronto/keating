//! A learner's first hour: a key, a question, an answer that arrives, a quiz, and the lesson again the next day.

use gpui::{Role, Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    Place, Shell,
    stage::{Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_lesson::SCREEN;

const LESSON: &str = "Water piles up on the side of the Earth that faces the **Moon**, and on the far side as well.\n\n\
- The near bulge is pulled.\n- The far bulge is left behind.\n\n\
```openui id=tides\n\
root = LearningSurface([check], \"Tides\")\n\
check = Quiz(\"tides\", \"Two bulges\", [\
{id: \"count\", type: \"multiple_choice\", level: \"recall\", \
question: \"How many high tides does a day have?\", options: [\"One\", \"Two\"], correctAnswer: \"Two\", \
explanation: \"The Earth turns through both bulges.\"}, \
{id: \"why\", type: \"short_answer\", level: \"comprehension\", \
question: \"Why is there a bulge on the far side?\", correctAnswer: \"The Earth is pulled more than that water.\", \
explanation: \"The pull gets weaker with distance.\"}])\n\
```\n\nAnswer in your own words. I read it before I go on.";

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn picture(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    theatre.studio.photograph_both(stage, name);
}

/// Whether the list has a lesson with so many messages. It shows what is saved.
fn has_saved(count: usize) -> impl FnMut(&mut Window, &mut gpui::App) -> bool {
    let words = format!("{count} messages");
    move |window, _| window.elements().iter().filter_map(|element| element.label()).any(|name| name.ends_with(&words))
}

#[test]
fn from_the_key_to_the_grade_and_back_the_next_day() {
    static SCREENS: [keating_frame::Screen; 1] = [SCREEN];
    let answers = vec![LESSON.into(), "Right on the first. Let me look at the second.".into()];
    let mut theatre = Theatre::new(Script(answers), &SCREENS);
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::at("lesson"), window);

    // Nobody can answer yet, so the learner is asked for a key.
    theatre.until(&stage, "the card for a key", |window, _| has(window, "API key"));
    picture(&mut theatre, &stage, "lesson-1-key");
    theatre.studio.click(&stage, "API key");
    theatre.studio.write(&stage, "sk-not-a-real-key");
    theatre.studio.click(&stage, "Connect");
    theatre.until(&stage, "the key to be saved", |window, _| !has(window, "API key"));

    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Why are there two tides a day?");
    picture(&mut theatre, &stage, "lesson-2-question");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the quiz", |window, _| has(window, "How many high tides does a day have?"));
    picture(&mut theatre, &stage, "lesson-3-quiz");

    theatre.studio.click(&stage, "Two");
    theatre.studio.click(&stage, "Check");
    theatre.until(&stage, "the verdict", |window, _| has(window, "Correct."));
    picture(&mut theatre, &stage, "lesson-4-checked");
    theatre.studio.click(&stage, "Next");
    theatre.studio.click(&stage, "Your answer");
    theatre.studio.write(&stage, "The Earth is pulled away from it.");
    theatre.studio.click(&stage, "Review");
    picture(&mut theatre, &stage, "lesson-5-review");
    theatre.studio.click(&stage, "Submit quiz");
    theatre.until(&stage, "the tutor's word on it", has_saved(4));
    picture(&mut theatre, &stage, "lesson-6-result");

    // The next day: the same folder, a new app.
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.until(&stage, "the lesson from yesterday", has_saved(4));
    theatre.until(&stage, "what was said in it", |window, _| !window.find_all_by_role(Role::Article).is_empty());
    picture(&mut theatre, &stage, "lesson-7-again");
}
