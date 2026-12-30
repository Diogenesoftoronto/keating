//! One open paper, and what the learner does with it. All its views share this.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use gpui::{App, Context, EventEmitter, SharedString, Task};
use keating_contracts::{
    help::HelpLog,
    paper::{PaperQuestion, Progress, SavedPassage, source_of},
    passage_quote::Quote,
};
use keating_core::{host::Refusal, reader::Reader};
use keating_frame::{ActiveKeating as _, now, work};
use keating_store::learning::PAPERS;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{paper::Paper, read::Picked, reader};

/// Scrolling changes the place many times a second. It is written down this long after it settles.
const SETTLES: Duration = Duration::from_millis(500);
/// What the reader says about a paper that it has put away. It keeps only the last few open.
const PUT_AWAY: &str = "This paper is not open.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum View {
    About,
    Read,
    Check,
}

/// A place in the paper, with the words to mark there.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Target {
    pub page: usize,
    pub block: Option<usize>,
    pub quote: Option<String>,
}

/// Something to put to the tutor.
#[derive(Debug, Clone, Default)]
pub(crate) struct Request {
    /// Sent at once. Without it the quote waits beside an empty question.
    pub text: Option<String>,
    pub quote: Option<Quote>,
    /// The section whose explanation the tutor is asked to check.
    pub check: Option<String>,
}

/// Questions to answer now, one after the other.
#[derive(Debug, Clone)]
pub(crate) struct Round {
    pub title: SharedString,
    pub questions: Vec<PaperQuestion>,
    /// Where they go when it is over.
    pub back: SharedString,
}

/// What a view asks of the page around it.
#[derive(Debug, Clone)]
pub(crate) enum Wish {
    /// Show a place in the text. `returns` offers the way back to where they were.
    GoTo {
        target: Target,
        returns: bool,
    },
    Section(usize),
    Show(View),
    Ask(Request),
    /// Put a passage in the learner's own words.
    Explain(Picked),
    /// A passage was marked.
    Saved,
    CloseAside,
    Practise(Round),
    /// The questions are over, or were left.
    EndRound,
}

pub(crate) struct Desk {
    pub paper: Arc<Paper>,
    progress: Progress,
    /// The record as it was when the paper opened.
    pub opened: Progress,
    questions: Arc<Vec<PaperQuestion>>,
    /// When the paper opened. What is due does not change under the learner.
    pub now: i64,
    /// What was in view while each question waited.
    pub help: HelpLog,
    /// When the paper opened, or a section was last read to its end.
    pub since: Instant,
    is_changed: bool,
    is_saving: bool,
    /// The learner had its record removed.
    is_forgotten: bool,
    _settling: Option<Task<()>>,
}

impl EventEmitter<Wish> for Desk {}

impl Desk {
    pub fn new(paper: Paper, progress: Progress, cx: &mut Context<Self>) -> Self {
        // Whatever still waits to settle is written when the paper closes.
        cx.on_release(|desk, cx| {
            if desk.is_changed && !desk.is_forgotten {
                let (store, record) = (cx.keating().store.clone(), desk.progress.value().clone());
                work(async move { store.learning().put(PAPERS, record).await }, cx).detach();
            }
        })
        .detach();
        let mut desk = Self {
            paper: Arc::new(paper),
            opened: progress.clone(),
            progress,
            questions: Arc::default(),
            now: now(),
            help: HelpLog::default(),
            since: cx.background_executor().now(),
            is_changed: false,
            is_saving: false,
            is_forgotten: false,
            _settling: None,
        };
        desk.gather();
        desk
    }

    pub fn progress(&self) -> &Progress {
        &self.progress
    }

    /// Everything there is to ask, the tutor's own questions included.
    pub fn questions(&self) -> &Arc<Vec<PaperQuestion>> {
        &self.questions
    }

    fn gather(&mut self) {
        self.questions = Arc::new(self.paper.questions.iter().cloned().chain(self.progress.made()).collect());
    }

    /// Records something at once.
    pub fn change(&mut self, change: impl FnOnce(&mut Progress), cx: &mut Context<Self>) {
        change(&mut self.progress);
        self.gather();
        self._settling = None;
        self.is_changed = true;
        self.save(cx);
        cx.notify();
    }

    /// Records where the learner is, once they rest there. Nobody is told, because nothing on the page depends on it.
    pub fn change_later(&mut self, change: impl FnOnce(&mut Progress), cx: &mut Context<Self>) {
        change(&mut self.progress);
        self.is_changed = true;
        if self._settling.is_none() {
            self._settling = Some(cx.spawn(async move |this, cx| {
                cx.background_executor().timer(SETTLES).await;
                this.update(cx, |desk, cx| {
                    desk._settling = None;
                    desk.save(cx);
                })
                .ok();
            }));
        }
    }

    /// Writes nothing down from now on.
    pub fn forget(&mut self) {
        self.is_forgotten = true;
    }

    /// Writes the record as it is now, one time after the other, so that the newest is the last.
    fn save(&mut self, cx: &mut Context<Self>) {
        if self.is_saving || !self.is_changed || self.is_forgotten {
            return;
        }
        (self.is_saving, self.is_changed) = (true, false);
        let (store, record) = (cx.keating().store.clone(), self.progress.value().clone());
        let saving = work(async move { store.learning().put(PAPERS, record).await }, cx);
        cx.spawn(async move |this, cx| {
            // The app itself says when something is not on the disk, and tries again.
            if let Err(cause) = saving.await {
                eprintln!("keating: a record of a paper is not saved: {cause}");
            }
            this.update(cx, |desk, cx| {
                desk.is_saving = false;
                desk.save(cx);
            })
            .ok();
        })
        .detach();
    }

    /// Keeps an answer in the records that the rest of Keating reads as well. All work on one paper is one topic: its title.
    pub fn record_answer(&self, question: &str, answer: &str, credit: Option<f64>, helped: bool, cx: &App) {
        let mut check = json!({
            "topic": self.paper.title, "question": question, "answer": answer,
            "grading": if credit.is_some() { "auto" } else { "pending" },
        });
        if let Some(credit) = credit {
            check["score"] = credit.into();
        }
        if helped {
            check["assisted"] = true.into();
        }
        let store = cx.keating().store.clone();
        let saving = work(async move { store.learning().save_check(check, None).await }, cx);
        cx.background_executor()
            .spawn(async move {
                // The answer is kept with the paper as well, so nothing is lost here.
                if let Err(cause) = saving.await {
                    eprintln!("keating: an answer is not in the learner's records: {cause}");
                }
            })
            .detach();
    }

    /// Asks the reader something about this paper.
    pub fn ask<T: DeserializeOwned + Send + 'static>(
        &self,
        method: &'static str,
        params: Value,
        cx: &App,
    ) -> Task<Result<T, Refusal>> {
        work(ask(reader(cx), self.paper.clone(), method, params), cx)
    }

    /// A quote of words that are in the paper.
    pub fn quote(&self, page: usize, section: usize, words: &str) -> Option<Quote> {
        let name = self.paper.sections.get(section).map_or("", |section| &section.name);
        Quote::new(source_of(&self.paper.key, page, name), words).within_limits().map(|passage| passage.quote)
    }

    /// The passages that the learner marked, each with its place in the record.
    pub fn passages(&self) -> Vec<(usize, SavedPassage)> {
        self.progress.passages()
    }
}

/// Asks the reader, and has it open the paper again when it has put it away. The file is on this computer.
pub(crate) async fn ask<T: DeserializeOwned>(
    reader: Reader,
    paper: Arc<Paper>,
    method: &str,
    mut params: Value,
) -> Result<T, Refusal> {
    params["key"] = paper.key.as_str().into();
    match reader.ask(method, &params).await {
        Err(Refusal::Said(words)) if words == PUT_AWAY => {
            open(&reader, &json!({ "paper": paper.path })).await?;
            reader.ask(method, &params).await
        }
        Err(Refusal::Ended) => {
            open(&reader, &json!({ "paper": paper.path })).await?;
            reader.ask(method, &params).await
        }
        answer => answer,
    }
}

async fn open(reader: &Reader, params: &impl Serialize) -> Result<Value, Refusal> {
    reader.ask("paper.open", params).await
}
