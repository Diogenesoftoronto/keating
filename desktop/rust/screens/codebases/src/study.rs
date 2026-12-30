//! The codebase that is open. Every view shares this one state: what the reader answers about it, what the learner has
//! done with it, and where in it they are.

use std::{sync::Arc, time::Duration};

use gpui::{App, AppContext as _, Context, Entity, EventEmitter, SharedString, Task, TaskExt as _, Window};
use keating_contracts::code_help::{Help, HelpLog};
use keating_core::failure::{Failure, Result};
use keating_frame::{ActiveKeating as _, browse, sentence, work, work_to_the_end};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    Address,
    data::{About, Outcome, Spot, Stage, Trouble, Updated},
    reader::Reader,
    workspace::view_of,
};

/// What a view hears of the others. Where the learner is and what they did can be read when the study says that it
/// changed (`cx.observe`).
pub enum StudyEvent {
    /// A question for the tutor beside the code.
    Ask(String),
    /// Lines to take into a question.
    Quote(Spot),
    /// The code is another one now. What was asked about it must be asked again.
    Moved,
    /// More is known of how it came to be.
    Told,
}

/// So many places the learner can go back.
const MOST_BEFORE: usize = 64;

/// The views that ask questions. They show code beside what they ask instead of leaving it, and nothing of their own
/// gives an answer away. Every other view explains the code.
const ASKING: [&str; 2] = ["course", "practice"];
/// What the learner has shown and what is due is counted again after so long, because time alone changes it.
const COUNT_AGAIN: Duration = Duration::from_secs(60);

/// What stands behind the names in the row: how much is due, and how much of the course was shown.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Standing {
    pub due: usize,
    pub shown: usize,
    pub units: usize,
}

pub struct Study {
    reader: Reader,
    about: Arc<About>,
    /// The learner's record in the web app's own JSON.
    progress: Arc<Value>,
    here: Address,
    before: Vec<Address>,
    /// Lines that the learner looks up beside a question or a lesson.
    detour: Option<Spot>,
    standing: Standing,
    help: HelpLog,
    is_finding: bool,
    /// The course shows code to read, and it stands at a lesson.
    is_reading: bool,
    is_in_lesson: bool,
    /// A round of practice that somebody asked for, until the view of practice begins it.
    round: Option<Value>,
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
    _standing: Option<Task<()>>,
    _hearing: Task<()>,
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
        let mut news = cx.keating().store.codebases().news();
        let key = about.progress_key.clone();
        // Another window, or a deed that is being written, changes the record too.
        let hearing = cx.spawn(async move |this, cx| {
            while news.changed().await.is_ok() {
                let record = news.borrow_and_update().get(&key).cloned();
                if let Some(record) = record
                    && this.update(cx, |study: &mut Self, cx| study.take(record, cx)).is_err()
                {
                    return;
                }
            }
        });
        let mut study = Self {
            reader,
            about: Arc::new(about),
            progress: Arc::new(progress),
            here,
            before: Vec::new(),
            detour: None,
            standing: Standing::default(),
            help: HelpLog::default(),
            is_finding: false,
            is_reading: false,
            is_in_lesson: false,
            round: None,
            updating: None,
            remark: None,
            is_reading_story: false,
            is_asking: false,
            sight: json!({ "view": crate::views()[0].path }),
            _updating: None,
            _story: None,
            _standing: None,
            _hearing: hearing,
        };
        study.look_up_story(false, cx);
        study.count(cx);
        study.look(cx);
        study
    }

    pub fn about(&self) -> &Arc<About> {
        &self.about
    }

    /// What the learner has done here, as the web app keeps it. Change it with [`Study::did`].
    pub fn progress(&self) -> &Value {
        &self.progress
    }

    /// The same, to hold on to: it is another one once something in it has changed.
    pub fn record(&self) -> &Arc<Value> {
        &self.progress
    }

    /// Where the learner is. The view that is shown goes there.
    pub fn here(&self) -> &Address {
        &self.here
    }

    /// The lines beside a question or a lesson, that the learner went to from there.
    pub fn detour(&self) -> Option<&Spot> {
        self.detour.as_ref()
    }

    pub fn close_detour(&mut self, cx: &mut Context<Self>) {
        self.detour = None;
        self.look(cx);
        cx.notify();
    }

    /// How much is due, and how much of the course the learner has shown.
    pub fn standing(&self) -> Standing {
        self.standing
    }

    /// What was in view while a question waited.
    pub fn help(&mut self) -> &mut HelpLog {
        &mut self.help
    }

    pub fn help_since(&self, id: &str) -> Help {
        self.help.since(id)
    }

    /// The course says whether there is code to read on its page, and whether it stands at a lesson.
    pub fn stands_at(&mut self, is_reading: bool, is_in_lesson: bool, cx: &mut Context<Self>) {
        if (self.is_reading, self.is_in_lesson) != (is_reading, is_in_lesson) {
            (self.is_reading, self.is_in_lesson) = (is_reading, is_in_lesson);
            self.look(cx);
        }
    }

    /// Begins a round of practice: `about` in the words of the reader, and `only`, the questions it already chose.
    pub fn practise(&mut self, round: Value, cx: &mut Context<Self>) {
        self.round = Some(round);
        self.go(Address::View("practice".to_owned()), cx);
    }

    /// The round that waits to be begun.
    pub fn take_round(&mut self) -> Option<Value> {
        self.round.take()
    }

    /// Whether something is on screen that explains the code, so that a question that waits is answered with help.
    fn is_explained(&self) -> bool {
        let view = view_of(&self.here).path;
        self.is_asking
            || self.is_finding
            || self.detour.is_some()
            || !ASKING.contains(&view)
            || (view == "course" && self.is_reading)
    }

    /// Looks at what is on screen now. When it helps while a checkpoint is open, that one is practice from then on.
    fn look(&mut self, cx: &mut Context<Self>) {
        let is_explained = self.is_explained();
        self.help.see(is_explained);
        let view = view_of(&self.here).path;
        let has_looked_up = is_explained || view == "practice" || (view == "course" && self.is_in_lesson);
        if has_looked_up && self.has_open_checkpoint() {
            self.did(json!({ "lookedUp": true }), cx);
        }
    }

    /// Whether a checkpoint was begun that could still show something.
    fn has_open_checkpoint(&self) -> bool {
        let sittings = self.progress["course"]["sittings"].as_object();
        let all = sittings.into_iter().flat_map(|units| units.values()).filter_map(Value::as_array).flatten();
        all.into_iter().any(|sitting| sitting.get("endedAt").is_none() && sitting["helped"] != true)
    }

    /// Counts what is due and what was shown, now and every minute.
    fn count(&mut self, cx: &mut Context<Self>) {
        self._standing = Some(cx.spawn(async move |this, cx| {
            loop {
                let asked = this.update(cx, |study, cx| {
                    study.ask::<Standing>("code.standing", json!({ "progress": &*study.progress }), cx)
                });
                let Ok(asked) = asked else { return };
                if let Ok(standing) = asked.await {
                    let show = this.update(cx, |study, cx| {
                        if study.standing != standing {
                            study.standing = standing;
                            cx.notify();
                        }
                    });
                    if show.is_err() {
                        return;
                    }
                }
                cx.background_executor().timer(COUNT_AGAIN).await;
            }
        }));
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
        self.look(cx);
        cx.notify();
    }

    pub(crate) fn set_finding(&mut self, is_finding: bool, cx: &mut Context<Self>) {
        self.is_finding = is_finding;
        self.look(cx);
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
            Address::Code(spot) if ASKING.contains(&view_of(&self.here).path) => {
                self.detour = Some(spot);
                self.look(cx);
                cx.notify();
            }
            address => {
                self.detour = None;
                if address != self.here {
                    self.before.push(std::mem::replace(&mut self.here, address));
                    if self.before.len() > MOST_BEFORE {
                        self.before.remove(0);
                    }
                }
                self.look(cx);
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
        if self.detour.is_some() {
            self.close_detour(cx);
            return true;
        }
        let Some(before) = self.before.pop() else { return false };
        self.here = before;
        self.look(cx);
        cx.notify();
        true
    }

    /// Says more exactly where the learner is. It is no place of its own to go back from.
    pub fn settle_at(&mut self, address: Address, cx: &mut Context<Self>) {
        if self.here != address {
            if self.before.last() == Some(&address) {
                self.before.pop();
            }
            self.here = address;
            self.look(cx);
            cx.notify();
        }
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
    pub fn did(&mut self, deed: Value, cx: &mut Context<Self>) {
        let done = self.learn::<Value>(deed, cx);
        cx.spawn(async move |this, cx| {
            let Err(failure) = done.await else { return Ok(()) };
            this.update(cx, |study, cx| {
                study.say(sentence(failure, "What you did here could not be counted."), true, cx);
            })
        })
        .detach_and_log_err(cx);
    }

    /// The same, for a deed whose outcome a view waits for. The change is made and kept whether or not anybody still
    /// waits: the record is read, the reader applies its rules, and what comes back is written, all in one turn.
    pub fn learn<T: DeserializeOwned + Send + 'static>(&self, deed: Value, cx: &App) -> Task<Result<T>> {
        let (store, reader) = (cx.keating().store.codebases().clone(), self.reader.clone());
        let (key, params, empty) =
            (self.about.progress_key.clone(), self.about_this(deed), self.about.empty_progress.clone());
        let work = async move {
            let change = async |stored: Option<Value>| {
                let mut params = params;
                params["progress"] = stored.unwrap_or(empty);
                let mut answer: Value = reader.now("code.did", params).await?;
                // The reader leaves it out when nothing changes.
                Ok((answer.get_mut("progress").map(Value::take), answer))
            };
            serde_json::from_value(store.change(&key, change).await?).map_err(Failure::hidden)
        };
        work_to_the_end(work, cx)
    }

    /// The record is another one now.
    fn take(&mut self, progress: Arc<Value>, cx: &mut Context<Self>) {
        if self.progress != progress {
            self.progress = progress;
            self.count(cx);
            self.look(cx);
            cx.notify();
        }
    }

    /// Says something above the page, until the learner puts it away.
    pub fn say(&mut self, words: SharedString, is_trouble: bool, cx: &mut Context<Self>) {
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
                // There can be questions about the reasons now.
                study.count(cx);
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
        let params = self.about_this(json!({}));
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
        // What the code of an answer looks like now decides whether it is asked again.
        self.did(json!({ "moved": true }), cx);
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
