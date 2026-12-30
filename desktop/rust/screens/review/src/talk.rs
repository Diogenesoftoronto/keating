//! The way from this screen into a lesson, with something to say.

use gpui::{App, Task, Window};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, Draft, Lessons, Place, go, models};

/// The place of a lesson that begins.
const NEW: &str = "new";

/// Begins a lesson about a topic that needs another look.
pub fn practice(topic: &str, window: &mut Window, cx: &mut App) {
    let words = format!("Can we practice {topic} again? Ask me something about it before you explain.");
    begin(&words, window, cx);
}

/// Begins a lesson with these words. While there is nobody to ask, they wait in the field for a new lesson.
pub fn begin(words: &str, window: &mut Window, cx: &mut App) {
    let Some((model, thinking)) = models::chosen(cx) else { return propose(words, window, cx) };
    let lesson = Lessons::begin(model, thinking, None, cx);
    lesson.update(cx, |lesson, cx| lesson.ask(words, cx));
    let id = lesson.read(cx).id().to_owned();
    go(Place::new("lesson", id), window, cx);
}

/// Puts words into the field for a new lesson, for the learner to finish and send.
pub fn propose(words: &str, window: &mut Window, cx: &mut App) {
    let draft = Draft { words: words.to_owned(), ..Draft::default() };
    // A lesson that has not begun has no name yet.
    cx.keating().lessons.clone().update(cx, |lessons, _| lessons.keep_draft("", draft));
    go(Place::new("lesson", NEW), window, cx);
}

/// Goes on in a lesson with these words. When it is not there any more, a new one begins. A failure means that the
/// words were not sent.
pub fn go_on(session: Option<&str>, words: String, window: &mut Window, cx: &mut App) -> Task<Result<()>> {
    let Some(session) = session else {
        begin(&words, window, cx);
        return Task::ready(Ok(()));
    };
    let opening = Lessons::open(session, None, cx);
    window.spawn(cx, async move |cx| {
        let lesson = opening.await?;
        let going = cx.update(|window, cx| match lesson {
            Some(lesson) => {
                lesson.update(cx, |lesson, cx| lesson.ask(&words, cx));
                let id = lesson.read(cx).id().to_owned();
                go(Place::new("lesson", id), window, cx);
            }
            None => begin(&words, window, cx),
        });
        // The window can have been closed in the meantime.
        going.ok();
        Ok(())
    })
}
