//! Homework over two rounds: the learner hands in, the tutor answers with the next round, and the first one is still
//! there to read, also on another day.

use gpui::{App, Role, Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    Place, Screen,
    stage::{Script, Theatre},
};
use keating_screen_lesson::SCREEN;

const FIRST: &str = "Go and look for yourself.\n\n\
```openui lifecycle=resumable id=watch-1\n\
root = LearningSurface([letter])\n\
letter = Draft(\"letter\", \"A letter from the coast\", \"Write to somebody who has never seen the sea.\", \
[\"It says what moves\"], \"resumable\", 60, 1)\n\
```";
const SECOND: &str = "**The sea does not breathe.** Say what pulls it, and send it to me once more.\n\n\
```openui lifecycle=resumable id=watch-2\n\
root = LearningSurface([letter])\n\
letter = Draft(\"letter\", \"A letter from the coast\", \"The same letter, with the Moon in it.\", \
[\"It says what moves\", \"It says why\"], \"resumable\", 60, 2)\n\
```";

fn has(label: &'static str) -> impl FnMut(&mut Window, &mut App) -> bool {
    move |window, _| !window.find_all_by_label(label).is_empty()
}

#[test]
fn a_second_round_shows_the_first_one() {
    static SCREENS: [Screen; 1] = [SCREEN];
    let mut theatre = Theatre::new(Script(vec![FIRST.to_owned(), SECOND.to_owned()]), &SCREENS);
    theatre.connect();
    let window = size(px(1100.0), px(1100.0));
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Give me something to write about the tides.");
    theatre.studio.press(&stage, "enter");
    theatre.until(&stage, "the task", has("Submit draft"));
    theatre.studio.click(&stage, "Your draft");
    theatre.studio.write(&stage, "Dear Ana, the sea breathes twice a day.");
    theatre.studio.click(&stage, "Submit draft");

    const BEFORE: &str = "Round 1: your work and the tutor’s feedback";
    theatre.until(&stage, "the next round, with the one before it", has(BEFORE));
    theatre.studio.click(&stage, BEFORE);
    theatre.until(&stage, "the learner's own words", has("Dear Ana, the sea breathes twice a day."));
    theatre.studio.click(&stage, "Your draft");
    theatre.studio.write(&stage, "Dear Ana, the Moon pulls at the sea");
    theatre.studio.photograph_both(&stage, "homework-second-round");

    // The learner closes Keating in the middle of the sentence, and goes on the next day.
    theatre.studio.close(stage);
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::at("lesson"), window);
    theatre.until(&stage, "the lesson from yesterday", |window, _| !window.find_all_by_role(Role::Article).is_empty());
    theatre.until(&stage, "the draft", |window, _| {
        let fields = window.find_all_by_label("Your draft");
        fields.iter().any(|field| field.value().is_some_and(|text| text == "Dear Ana, the Moon pulls at the sea"))
    });
    theatre.until(&stage, "the first round", has(BEFORE));
}
