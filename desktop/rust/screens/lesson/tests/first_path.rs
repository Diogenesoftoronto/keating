//! A learner's first hour: a key, a question, an answer that arrives, a quiz, its grade, and the lesson again the
//! next day.

use gpui::{App, Role, Window, px, size, test::TestQueryExt as _};
use keating_contracts::message::Message;
use keating_frame::{
    Place, Shell,
    stage::{Line, Play, Script, Theatre},
};
use keating_kit::studio::Stage;
use keating_screen_lesson::SCREEN;
use keating_tutor::answers::{Answers, Boxed, Live, Step};
use serde_json::json;

const LESSON: &str = "Water piles up on the side of the Earth that faces the **Moon**, and on the far side as well.\n\n\
- The near bulge is pulled.\n- The far bulge is left behind.\n\n\
```openui lifecycle=resumable id=tides\n\
root = LearningSurface([check], \"Tides\")\n\
check = Quiz(\"tides\", \"Two bulges\", [\
{id: \"count\", type: \"multiple_choice\", level: \"recall\", \
question: \"How many high tides does a day have?\", options: [\"One\", \"Two\"], correctAnswer: \"Two\", \
explanation: \"The Earth turns through both bulges.\"}, \
{id: \"why\", type: \"short_answer\", level: \"comprehension\", \
question: \"Why is there a bulge on the far side?\", correctAnswer: \"The Earth is pulled more than that water.\", \
explanation: \"The pull gets weaker with distance.\"}])\n\
```\n\nAnswer in your own words. I read it before I go on.";

/// Grades the open answer, by the names that the tutor was told.
fn grade(step: &Step) -> Line {
    let told: String = step.messages.last().into_iter().flat_map(Message::texts).collect();
    let (_, told) = told.split_once("grade_quiz with result_id ").expect("the tutor hears that a grade is missing");
    let mut names = told.split([' ', '"', '\\']);
    let (result, question) = (names.next().unwrap(), names.nth(1).unwrap());
    let grade = json!({ "question_id": question, "verdict": "partial", "note": "Pulled away, yes. By what?" });
    Line::Use("grade_quiz", json!({ "result_id": result, "grades": [grade] }))
}

/// Teaches, and names the lesson when it is asked to.
struct Tutor {
    lesson: Play,
    title: Play,
}

impl Answers for Tutor {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        if step.session.is_empty() {
            return self.title.answer(Step { session: "title".to_owned(), ..step }, live);
        }
        self.lesson.answer(step, live)
    }
}

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

/// Whether something on the page has a name that ends like this.
fn says(end: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| window.elements().iter().filter_map(|element| element.label()).any(|name| name.ends_with(end))
}

fn picture(theatre: &mut Theatre, stage: &Stage<Shell>, name: &str) {
    theatre.studio.photograph_both(stage, name);
}

#[test]
fn from_the_key_to_the_grade_and_back_the_next_day() {
    static SCREENS: [keating_frame::Screen; 1] = [SCREEN];
    let lesson = Play(vec![
        Line::Say(LESSON),
        Line::Then(grade),
        Line::Say("Right on the first, and close on the second. What pulls the Earth away?"),
    ]);
    let title = Play(vec![Line::Say("\"Two tides a day\"")]);
    let mut theatre = Theatre::new(Tutor { lesson, title }, &SCREENS);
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
    // A learner who presses twice hands in once.
    theatre.studio.click(&stage, "Submit quiz");
    if theatre.studio.has(&stage, "Submit quiz") {
        theatre.studio.click(&stage, "Submit quiz");
    }
    // The learner's question and the quiz, what they did in it, the grade and what the tool said to it, and a word.
    theatre.until(&stage, "the tutor's word on it", says("6 messages"));
    theatre.until(&stage, "a better title", says("Two tides a day"));
    theatre.studio.scroll(&stage, "Keating", px(-420.0));
    theatre.until(&stage, "the grade", |window, _| has(window, GRADED));
    picture(&mut theatre, &stage, "lesson-6-result");

    // The next day: the same folder, a new app.
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.until(&stage, "the lesson from yesterday", says("6 messages"));
    theatre.until(&stage, "what was said in it", |window, _| !window.find_all_by_role(Role::Article).is_empty());
    theatre.studio.scroll(&stage, "Keating", px(-420.0));
    theatre.until(&stage, "the grade from yesterday", |window, _| has(window, GRADED));
    picture(&mut theatre, &stage, "lesson-7-again");
}

const GRADED: &str = "Question 2: Partly. Why is there a bulge on the far side?";
