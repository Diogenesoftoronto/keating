//! The way from this screen into a lesson, with something to say.

use gpui::{App, Task, Window};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, Lessons, Place, go, models};

/// The place of a lesson that begins.
const NEW: &str = "new";

/// Begins a lesson about a topic that needs another look.
pub fn practice(topic: &str, window: &mut Window, cx: &mut App) {
    let words = format!("Can we practice {topic} again? Ask me something about it before you explain.");
    begin(&words, window, cx);
}

/// Begins a lesson with these words. While there is nobody to ask, they wait in the field for a new lesson.
pub fn begin(words: &str, window: &mut Window, cx: &mut App) {
    let Some((model, thinking)) = models::chosen(cx) else { return suggest(None, words, window, cx) };
    let lesson = Lessons::begin(model, thinking, None, cx);
    lesson.update(cx, |lesson, cx| lesson.ask(words, cx));
    let id = lesson.read(cx).id().to_owned();
    go(Place::new("lesson", id), window, cx);
}

/// Puts words into the field of a lesson, or of a new one, for the learner to finish and send. What they had written
/// there stays above them.
pub fn suggest(session: Option<&str>, words: &str, window: &mut Window, cx: &mut App) {
    let list = cx.keating().store.sessions().list();
    let session = session.filter(|id| list.borrow().iter().any(|session| session.id() == *id));
    // A lesson that has not begun has no name yet.
    let name = session.unwrap_or_default();
    cx.keating().lessons.clone().update(cx, |lessons, _| {
        let mut draft = lessons.draft(name);
        if !draft.words.contains(words) {
            let before = draft.words.trim_end();
            draft.words = if before.is_empty() { words.to_owned() } else { format!("{before}\n\n{words}") };
        }
        lessons.keep_draft(name, draft);
    });
    go(Place::new("lesson", session.unwrap_or(NEW).to_owned()), window, cx);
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
