//! The codebase that is open. Every view shares this one state: what the reader answers about it, what the learner has
//! done with it, and where in it they are.

use std::sync::Arc;

use gpui::{App, AppContext as _, Context, Entity, EventEmitter, SharedString, Task, TaskExt as _, Window};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, browse, sentence, work};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::{
    Address,
    data::{About, Outcome, Stage, Trouble, Updated},
    reader::Reader,
};

/// What a view hears of the others. Where the learner is and what they did can be read when the study says that it
/// changed (`cx.observe`).
pub enum StudyEvent {
    /// A question for the tutor beside the code.
    Ask(String),
    /// Lines to take into a question.
    Quote(crate::data::Spot),
    /// The tutor begins a round of practice: what it is `about`, and `only` these questions. It has the tool for it
    /// when there is a view with the path `practice`.
    Practise(Value),
    /// The code is another one now. What was asked about it must be asked again.
    Moved,
    /// More is known of how it came to be.
    Told,
}

/// So many places the learner can go back.
const MOST_BEFORE: usize = 64;

pub struct Study {
    reader: Reader,
    about: Arc<About>,
    /// The learner's record in the web app's own JSON.
    progress: Value,
    here: Address,
    before: Vec<Address>,
    /// How far reading it again is.
    updating: Option<Stage>,
    /// What came of it, or went wrong.
    remark: Option<Remark>,
    is_reading_story: bool,
    /// The conversation stands beside the page.
    is_asking: bool,
    /// What the learner looks at, in the words of the tutor's prompt.
    sight: Value,
    _updating: Option<Task<()>>,
    _story: Option<Task<()>>,
}

/// A sentence above the page that the learner can put away.
#[derive(Clone)]
pub struct Remark {
    pub words: SharedString,
    pub is_trouble: bool,
}

impl EventEmitter<StudyEvent> for Study {}

/// What a page does with the address of a link.
pub type Go = Arc<dyn Fn(&str, &mut Window, &mut App) + Send + Sync>;

impl Study {
    pub fn new(reader: Reader, about: About, progress: Option<Value>, cx: &mut Context<Self>) -> Self {
        let progress = progress.unwrap_or_else(|| about.empty_progress.clone());
        let here = match &about.at {
            Some(spot) => Address::Code(spot.clone()),
            None => Address::View(crate::views()[0].path.to_owned()),
        };
        let mut study = Self {
            reader,
            about: Arc::new(about),
            progress,
            here,
            before: Vec::new(),
            updating: None,
            remark: None,
            is_reading_story: false,
            is_asking: false,
            sight: json!({ "view": crate::views()[0].path }),
            _updating: None,
            _story: None,
        };
        study.look_up_story(false, cx);
        study
    }

    pub fn about(&self) -> &Arc<About> {
        &self.about
    }

    /// What the learner has done here, as the web app keeps it. Change it with [`Study::did`].
    pub fn progress(&self) -> &Value {
        &self.progress
    }

    /// Where the learner is. The view that is shown goes there.
    pub fn here(&self) -> &Address {
        &self.here
    }

    pub fn updating(&self) -> Option<&Stage> {
        self.updating.as_ref()
    }

    pub fn remark(&self) -> Option<&Remark> {
        self.remark.as_ref()
    }

    pub fn put_away_remark(&mut self, cx: &mut Context<Self>) {
        self.remark = None;
        cx.notify();
    }

    pub fn is_reading_story(&self) -> bool {
        self.is_reading_story
    }

    /// Whether the conversation takes the place of the margin.
    pub fn is_asking(&self) -> bool {
        self.is_asking
    }

    pub(crate) fn set_asking(&mut self, is_asking: bool, cx: &mut Context<Self>) {
        self.is_asking = is_asking;
        cx.notify();
    }

    pub(crate) fn reader(&self) -> &Reader {
        &self.reader
    }

    /// What the tutor is told of the view in front of the learner, as `TutorSight` in the web app's
    /// `keating/codebase/tutor.ts`. A view says it whenever it changes.
    pub fn see(&mut self, sight: Value) {
        self.sight = sight;
    }

    pub fn sight(&self) -> &Value {
        &self.sight
    }

    /// Asks the reader about this codebase. The methods are in `desktop/contract/README.md`.
    pub fn ask<T: DeserializeOwned + Send + 'static>(
        &self,
        method: &'static str,
        params: Value,
        cx: &App,
    ) -> Task<Result<T>> {
        self.reader.ask(method, self.about_this(params), cx)
    }

    /// The same for what takes a while. It ends when the task is dropped.
    pub fn job<T: DeserializeOwned + Send + 'static>(
        &self,
        method: &'static str,
        params: Value,
        cx: &App,
    ) -> Task<Result<Outcome<T>>> {
        self.reader.job(method, self.about_this(params), |_, _| (), cx)
    }

    fn about_this(&self, mut params: Value) -> Value {
        params["key"] = self.about.key.as_str().into();
        params
    }

    /// Goes to a place in the code, to a view, or to what stands beside them.
    pub fn go(&mut self, address: Address, cx: &mut Context<Self>) {
        match address {
            Address::Ask(question) => cx.emit(StudyEvent::Ask(question)),
            Address::Lines(spot) => cx.emit(StudyEvent::Quote(spot)),
            Address::Story => self.look_up_story(true, cx),
            Address::Web(url) => browse(&url, cx),
            // Only the page on which it stands can do something with it.
            Address::Why(_) => {}
            Address::Missing => {
                let says = "Keating pointed at lines that are not in this commit. Check this claim yourself.";
                self.say(says.into(), true, cx);
            }
            Address::Past(commit) => {
                let commit = commit.get(..7).unwrap_or(&commit);
                let says = format!("This was written about commit {commit}. The code has moved on since.");
                self.say(says.into(), false, cx);
            }
            address => {
                if address != self.here {
                    self.before.push(std::mem::replace(&mut self.here, address));
                    if self.before.len() > MOST_BEFORE {
                        self.before.remove(0);
                    }
                }
                // Also when the learner is there already: they may have scrolled away.
                cx.notify();
            }
        }
    }

    /// The place has a better name: what was asked for as a part is a file. It is no step of its own on the way back.
    pub fn settle(&mut self, address: Address, cx: &mut Context<Self>) {
        self.here = address;
        cx.notify();
    }

    /// Goes back to where the learner was before. False when this was the first place.
    pub fn go_back(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(before) = self.before.pop() else { return false };
        self.here = before;
        cx.notify();
        true
    }

    /// Follows the links of a page.
    pub fn goes(study: &Entity<Self>) -> Go {
        let study = study.downgrade();
        Arc::new(move |address, _, cx| {
            if let Some(address) = Address::read(address) {
                study.update(cx, |study, cx| study.go(address, cx)).ok();
            }
        })
    }

    /// The learner did something: `{"stop": id}`, `{"film": id}` or `{"question": id, "credit": 0..1, "helped": bool}`.
    /// The rules of the web app make a new record of it, and that is kept.
    pub fn did(&mut self, mut deed: Value, cx: &mut Context<Self>) {
        deed["progress"] = self.progress.clone();
        let answer = self.ask::<Value>("code.did", deed, cx);
        cx.spawn(async move |this, cx| {
            let answer = answer.await;
            this.update(cx, |study, cx| match answer {
                Ok(progress) => study.keep(progress, cx),
                Err(failure) => study.say(sentence(failure, "What you did here could not be counted."), true, cx),
            })
        })
        .detach_and_log_err(cx);
    }

    fn keep(&mut self, progress: Value, cx: &mut Context<Self>) {
        self.progress = progress;
        // When it cannot be saved the window says so, on every screen.
        drop(cx.keating().store.codebases().keep(&self.progress));
        cx.notify();
    }

    pub(crate) fn say(&mut self, words: SharedString, is_trouble: bool, cx: &mut Context<Self>) {
        self.remark = Some(Remark { words, is_trouble });
        cx.notify();
    }

    /// Finds how it came to be. It is read when nothing is known yet, or when the learner wants it `again`.
    fn look_up_story(&mut self, again: bool, cx: &mut Context<Self>) {
        self.is_reading_story = true;
        let reading = self.ask::<Value>("code.story", json!({ "again": again }), cx);
        self._story = Some(cx.spawn(async move |this, cx| {
            // What went wrong is in the overview, in the reader's words.
            let _ = reading.await;
            this.update(cx, |study, cx| {
                study.is_reading_story = false;
                cx.emit(StudyEvent::Told);
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// Looks whether the code has moved on, and reads what is new.
    pub fn update(&mut self, cx: &mut Context<Self>) {
        let this = cx.weak_entity();
        let params = self.about_this(json!({ "progress": self.progress }));
        let on_stage = move |stage: Stage, cx: &mut gpui::AsyncApp| {
            this.update(cx, |study, cx| {
                study.updating = Some(stage);
                cx.notify();
            })
            .ok();
        };
        let updating = self.reader.job::<Updated>("code.update", params, on_stage, cx);
        (self.updating, self.remark) = (Some(Stage::default()), None);
        self._updating = Some(cx.spawn(async move |this, cx| {
            let updated = updating.await;
            this.update(cx, |study, cx| {
                study.updating = None;
                match updated {
                    Ok(Outcome::Done(updated)) => study.moved(updated, cx),
                    Ok(Outcome::Failed(Trouble { title, message, .. })) => {
                        study.say(format!("{title}. {message}").into(), true, cx);
                    }
                    Ok(Outcome::Stopped) => {}
                    Err(failure) => {
                        study.say(sentence(failure, "It could not be read again. Try it once more."), true, cx);
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    pub fn stop_updating(&mut self, cx: &mut Context<Self>) {
        (self.updating, self._updating) = (None, None);
        cx.notify();
    }

    fn moved(&mut self, updated: Updated, cx: &mut Context<Self>) {
        let commit = updated.about.commit.clone();
        if !updated.has_moved {
            return self.say(format!("Nothing has changed. This is still commit {commit}.").into(), false, cx);
        }
        self.about = Arc::new(updated.about);
        if let Some(progress) = updated.progress {
            self.keep(progress, cx);
        }
        self.say(format!("This is commit {commit} now.").into(), false, cx);
        self.look_up_story(false, cx);
        cx.emit(StudyEvent::Moved);
    }
}

/// What the learner has done with a codebase, from the store.
pub(crate) fn progress_of(key: &str, cx: &App) -> Task<Result<Option<Value>>> {
    let (store, key) = (cx.keating().store.clone(), key.to_owned());
    work(async move { store.codebases().progress(&key).await }, cx)
}

/// Makes the study of a codebase that the reader has opened.
pub(crate) fn study(reader: Reader, about: About, progress: Option<Value>, cx: &mut App) -> Entity<Study> {
    cx.new(|cx| Study::new(reader, about, progress, cx))
}
