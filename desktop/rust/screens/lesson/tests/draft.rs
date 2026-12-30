//! A learner begins to write a first message and goes away.

use gpui::{px, size, test::TestQueryExt as _};
use keating_frame::{
    Place, Screen,
    stage::{Script, Theatre},
};
use keating_screen_lesson::SCREEN;

static SCREENS: [Screen; 1] = [SCREEN];

#[test]
fn what_was_not_sent_is_there_again() {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    theatre.connect();
    let window = size(px(1200.0), px(860.0));
    let stage = theatre.open(Place::new("lesson", "new"), window);
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Why does the sea");
    theatre.studio.close(stage);

    let stage = theatre.open(Place::new("lesson", "new"), window);
    theatre.until(&stage, "the words", |window, _| {
        let fields = window.find_all_by_label("Message Keating");
        fields.iter().any(|field| field.value().is_some_and(|words| words == "Why does the sea"))
    });
}
