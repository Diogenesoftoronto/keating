//! What a part of an activity remembers from one visit to the next. The tutor does not hear of it.

use std::time::Duration;

use gpui::{App, Context, SharedString, Task};
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_store::writer::Saving;

/// So long after the last change it is written down.
const PAUSE: Duration = Duration::from_millis(600);
const NOT_READ: &str = "Keating could not read what you did here before.";
const NOT_KEPT: &str = "What you do here cannot be kept at the moment. It will be gone when you close this lesson.";

pub(crate) struct Memory {
    /// Under which name it is kept.
    key: String,
    /// The learner did something since this part is open.
    is_used: bool,
    /// Something is not on its way to the disk yet.
    is_changed: bool,
    pub trouble: Option<SharedString>,
    _keeping: Option<Task<()>>,
}

impl Memory {
    pub fn new(key: String) -> Self {
        Self { key, is_used: false, is_changed: false, trouble: None, _keeping: None }
    }
}

pub(crate) trait Remembers: Sized + 'static {
    fn memory(&mut self) -> &mut Memory;
    /// What there is to keep.
    fn written(&self) -> String;
    /// Goes on where the learner left it.
    fn resume(&mut self, saved: &str);

    /// Brings back what is kept. A new part calls this once.
    fn recall(&mut self, cx: &mut Context<Self>) {
        // A learner who leaves right after a change keeps it.
        cx.on_release(|part, cx| {
            if part.memory().is_changed {
                drop(part.save(cx));
            }
        })
        .detach();
        let (activities, key) = (cx.keating().store.activities().clone(), self.memory().key.clone());
        let reading = work(async move { activities.texts([key]).await }, cx);
        cx.spawn(async move |part, cx| {
            let found = reading.await;
            part.update(cx, |part, cx| {
                match found.map(|texts| texts.into_values().next()) {
                    Ok(Some(saved)) if !part.memory().is_used => part.resume(&saved),
                    Ok(_) => {}
                    Err(failure) => part.memory().trouble = Some(sentence(failure, NOT_READ)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Writes a change down, unless there is another one soon.
    fn remember(&mut self, cx: &mut Context<Self>) {
        let memory = self.memory();
        (memory.is_used, memory.is_changed) = (true, true);
        memory._keeping = Some(cx.spawn(async move |part, cx| {
            cx.background_executor().timer(PAUSE).await;
            let Ok(saving) = part.update(cx, |part, cx| work(part.save(cx), cx)) else { return };
            let kept = saving.await;
            part.update(cx, |part, cx| {
                part.memory().trouble = kept.err().map(|failure| sentence(failure, NOT_KEPT));
                cx.notify();
            })
            .ok();
        }));
    }

    fn save(&mut self, cx: &App) -> Saving {
        let text = self.written();
        let memory = self.memory();
        memory.is_changed = false;
        cx.keating().store.activities().set(&memory.key, &text)
    }
}
