//! The course as a view of the open codebase. It asks the reader what stands where the learner is, and does what they
//! do there.

use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
    sync::Arc,
    time::Duration,
};

use gpui::{
    AnyElement, Context, Entity, FocusHandle, IntoElement, Render, ScrollHandle, SharedString, Subscription, Task,
    Window, div, point, prelude::*, px,
};
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Glyph, button, empty, loading_block};
use keating_screen_codebases::{
    Address, Go, Study, StudyEvent,
    data::Spot,
    panes::{is_wide, page, panes},
};
use serde_json::{Value, json};

use crate::{
    beside::{Beside, Lead},
    board::{Board, BoardEvent},
    data::{Answered, Asked, Page, Step, Task as Todo},
    learn::learn,
    step::{Around, Work},
};

/// What was shown fades with time alone, so the page is looked at again.
const LOOK_AGAIN: Duration = Duration::from_secs(60);

/// What is worked on, for as long as its page is there.
pub(crate) enum Doing {
    Nothing,
    Step {
        id: String,
        /// Nothing for what is only read.
        work: Option<Work>,
        _hearing: Option<Subscription>,
    },
    Check {
        id: String,
        board: Option<Board>,
        _hearing: Option<Subscription>,
    },
}

pub(crate) struct Trouble {
    title: SharedString,
    words: SharedString,
    can_retry: bool,
}

pub(crate) struct CourseView {
    pub(crate) study: Entity<Study>,
    pub(crate) go: Go,
    /// Where the learner is in the course, in the reader's words.
    at: Option<String>,
    /// What the learner had done when the page was made.
    record: Option<Arc<Value>>,
    pub(crate) answered: Option<Rc<Answered>>,
    trouble: Option<Trouble>,
    pub(crate) doing: Doing,
    code: Option<Entity<Beside>>,
    /// What the learner said to the questions of a checkpoint, for its results.
    pub(crate) words: HashMap<String, String>,
    /// Answers in the results that were opened, or closed.
    pub(crate) folds: HashSet<String>,
    is_side_open: bool,
    pub(crate) is_working: bool,
    pub(crate) work_trouble: Option<SharedString>,
    scroll: ScrollHandle,
    pub(crate) note_scroll: ScrollHandle,
    pub(crate) side_scroll: ScrollHandle,
    pub(crate) keyboard: FocusHandle,
    _asking: Option<Task<()>>,
    _working: Option<Task<()>>,
    _minutes: Task<()>,
}

/// As `encodeURIComponent`, which wrote the other addresses of the course.
pub(crate) fn encode(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => encoded.push(byte as char),
            b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => encoded.push(byte as char),
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

impl CourseView {
    pub(crate) fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe_in(study, window, |view, _, window, cx| view.follow(window, cx)).detach();
        cx.subscribe_in(study, window, |view, _, event: &StudyEvent, window, cx| {
            if matches!(event, StudyEvent::Moved | StudyEvent::Told) {
                if matches!(event, StudyEvent::Moved) {
                    // The code is another one: what is asked about it is set up anew.
                    (view.doing, view.code) = (Doing::Nothing, None);
                }
                view.record = None;
                view.follow(window, cx);
            }
        })
        .detach();
        let minutes = cx.spawn_in(window, async move |this, cx| {
            loop {
                cx.background_executor().timer(LOOK_AGAIN).await;
                let look = this.update_in(cx, |view: &mut Self, window, cx| {
                    if view.place(cx).is_some() && !matches!(view.doing, Doing::Check { .. }) {
                        view.record = None;
                        view.follow(window, cx);
                    }
                });
                if look.is_err() {
                    return;
                }
            }
        });
        let mut view = Self {
            study: study.clone(),
            go: Study::goes(study),
            at: None,
            record: None,
            answered: None,
            trouble: None,
            doing: Doing::Nothing,
            code: None,
            words: HashMap::new(),
            folds: HashSet::new(),
            is_side_open: false,
            is_working: false,
            work_trouble: None,
            scroll: ScrollHandle::new(),
            note_scroll: ScrollHandle::new(),
            side_scroll: ScrollHandle::new(),
            keyboard: cx.focus_handle(),
            _asking: None,
            _working: None,
            _minutes: minutes,
        };
        view.follow(window, cx);
        view
    }

    /// Where in the course the learner is. Nothing while they look at another view.
    fn place(&self, cx: &Context<Self>) -> Option<String> {
        match self.study.read(cx).here() {
            Address::Course(at) => Some(at.clone()),
            Address::Stop(id) => Some(format!("stop/{}", encode(id))),
            // Back on the course: it goes on where they were.
            Address::View(path) if path == crate::COURSE.path => Some(self.at.clone().unwrap_or_default()),
            _ => None,
        }
    }

    /// Goes where the study is, and looks again when the learner has done something.
    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(at) = self.place(cx) else { return };
        self.show_code(window, cx);
        let record = self.study.read(cx).record().clone();
        let is_known = self.record.as_ref().is_some_and(|known| Arc::ptr_eq(known, &record));
        if is_known && self.at.as_ref() == Some(&at) {
            // The learner may have come back from another view, which was told of itself.
            self.settle(&at, cx);
            self.tell(cx);
            return cx.notify();
        }
        self.at = Some(at.clone());
        self.record = Some(record.clone());
        let params = json!({ "at": at, "progress": &*record });
        let asking = self.study.read(cx).ask::<Answered>("code.course", params, cx);
        self._asking = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |view, window, cx| {
                match answer {
                    Ok(Answered { failure: Some(trouble), .. }) => {
                        view.trouble = Some(Trouble {
                            title: trouble.title.into(),
                            words: trouble.message.into(),
                            can_retry: trouble.retry,
                        });
                    }
                    Ok(answered) => view.take(answered, window, cx),
                    Err(failure) => {
                        view.trouble = Some(Trouble {
                            title: "The course could not be made".into(),
                            words: sentence(failure, "Something went wrong while Keating made it. Try it again."),
                            can_retry: true,
                        });
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        (self.record, self.trouble) = (None, None);
        self.follow(window, cx);
    }

    fn settle(&self, at: &str, cx: &mut Context<Self>) {
        let address = Address::Course(at.to_owned());
        self.study.update(cx, |study, cx| study.settle_at(address, cx));
    }

    /// The reader has said what stands here.
    fn take(&mut self, answered: Answered, window: &mut Window, cx: &mut Context<Self>) {
        self.trouble = None;
        if let Some(elsewhere) = &answered.elsewhere {
            if let Some(address) = Address::read(elsewhere) {
                // The lines have no lesson, so the files show them.
                self.at = None;
                self.study.update(cx, |study, cx| study.settle_at(address, cx));
            }
            return;
        }
        let at = answered.at.strip_prefix("course:").unwrap_or(&answered.at).to_owned();
        let before = self.answered.as_ref().map(|before| before.at.clone());
        let is_first = before.is_none();
        let is_new = before.as_ref() != Some(&answered.at);
        self.at = Some(at.clone());
        self.settle(&at, cx);
        if let Some(place) = &answered.place {
            let did = json!({ "course": { "did": "place", "lesson": place.lesson, "step": place.step } });
            self.study.update(cx, |study, cx| study.did(did, cx));
        }
        let was = std::mem::discriminant(&self.doing);
        let asked = self.asked().map(str::to_owned);
        let answered = Rc::new(answered);
        self.answered = Some(answered.clone());
        match &answered.page {
            Some(Page::Step(step)) => self.set_up_step(step, window, cx),
            Some(Page::Asked(question)) => self.set_up_check(question, window, cx),
            _ => self.doing = Doing::Nothing,
        }
        // The next question of a checkpoint stands at the same address.
        let is_new = is_new || was != std::mem::discriminant(&self.doing) || asked.as_deref() != self.asked();
        self.tell(cx);
        self.show_code(window, cx);
        if is_new {
            self.work_trouble = None;
            self.is_side_open = false;
            self.scroll.set_offset(point(px(0.0), px(0.0)));
            self.note_scroll.set_offset(point(px(0.0), px(0.0)));
            self.show_in_rail(&answered);
            if !is_first {
                self.arrive(window, cx);
            }
        }
    }

    /// The question or step that is worked on.
    fn asked(&self) -> Option<&str> {
        match &self.doing {
            Doing::Nothing => None,
            Doing::Step { id, .. } | Doing::Check { id, .. } => Some(id),
        }
    }

    /// Gives the keyboard to what can be done here, or else to the page, so that Tab goes on from its top.
    pub(crate) fn arrive(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_side_open {
            self.is_side_open = false;
            cx.notify();
        }
        let has_it = match &self.doing {
            Doing::Step { work: Some(work), .. } => work.focus(window, cx),
            Doing::Check { board: Some(board), .. } => board.focus(window, cx),
            _ => false,
        };
        if !has_it {
            window.focus(&self.keyboard, cx);
        }
    }

    fn set_up_step(&mut self, step: &Step, window: &mut Window, cx: &mut Context<Self>) {
        let around = Around {
            next: step.next.label.clone().into(),
            rested: step.rested.clone(),
            before: step.before.clone().map(Rc::new),
            is_done: step.done,
        };
        if let Doing::Step { id, work, .. } = &self.doing
            && *id == step.id
        {
            if let Some(work) = work {
                work.set_around(around, cx);
            }
            return;
        }
        let work = Work::new(&self.study, &step.task, around, window, cx);
        let hearing = work.as_ref().map(|work| work.hear(Self::go_on, cx));
        self.doing = Doing::Step { id: step.id.clone(), work, _hearing: hearing };
    }

    fn set_up_check(&mut self, question: &Asked, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(&self.doing, Doing::Check { id, .. } if *id == question.id) {
            return;
        }
        let board = Board::new(&question.task, &self.go, window, cx);
        let hear = |view: &mut Self, event: &BoardEvent, window: &mut Window, cx: &mut Context<Self>| match event {
            BoardEvent::Confirmed => view.answer_check(true, window, cx),
            _ => cx.notify(),
        };
        let hearing = board.as_ref().map(|board| board.hear(hear, window, cx));
        self.doing = Doing::Check { id: question.id.clone(), board, _hearing: hearing };
    }

    /// Tells the study what is in front of the learner, for the tutor and for what counts as help.
    fn tell(&self, cx: &mut Context<Self>) {
        let Some(answered) = self.answered.clone() else { return };
        let is_reading = matches!(&answered.page, Some(Page::Step(step)) if matches!(step.task, Todo::Read(_)));
        let is_in_lesson = matches!(&answered.page, Some(Page::Step(_) | Page::End(_)));
        self.study.update(cx, |study, cx| {
            if let Some(sight) = &answered.sight {
                study.see(sight.clone());
            }
            study.stands_at(is_reading, is_in_lesson, cx);
            if let Some(id) = &answered.asks {
                study.help().ask(id);
            }
        });
    }

    /// Opens the lines that the lesson is about, or that the learner went to from here.
    fn show_code(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let lesson = match self.answered.as_ref().and_then(|answered| answered.page.as_ref()) {
            Some(Page::Step(step)) => match &step.task {
                Todo::Read(read) => match Address::read(&read.go) {
                    Some(Address::Code(spot)) => Some(spot),
                    _ => None,
                },
                _ => None,
            },
            _ => None,
        };
        let detour = self.study.read(cx).detour().cloned();
        let shown: Option<(Spot, Lead)> = match (lesson, detour) {
            (Some(_), Some(detour)) => Some((detour, Lead::Back)),
            (Some(lesson), None) => Some((lesson, Lead::None)),
            (None, Some(detour)) => Some((detour, Lead::Close)),
            (None, None) => None,
        };
        match (shown, &self.code) {
            (None, _) => self.code = None,
            (Some((spot, lead)), Some(code)) => code.update(cx, |code, cx| code.show(&spot, lead, window, cx)),
            (Some((spot, lead)), None) => {
                self.code = Some(cx.new(|cx| Beside::new(&self.study, spot, lead, window, cx)));
            }
        }
    }

    /* What the learner does */

    pub(crate) fn go_to(&self, address: &str, cx: &mut Context<Self>) {
        if let Some(address) = Address::read(address) {
            self.study.update(cx, |study, cx| study.go(address, cx));
        }
    }

    /// To the next step, or to the end of the lesson.
    pub(crate) fn go_on(&mut self, cx: &mut Context<Self>) {
        let Some(answered) = self.answered.clone() else { return };
        if let Some(Page::Step(step)) = &answered.page {
            self.go_to(&step.next.go, cx);
        }
    }

    /// Does something whose outcome decides what comes next.
    fn work(
        &mut self,
        deed: Value,
        otherwise: &'static str,
        window: &mut Window,
        cx: &mut Context<Self>,
        then: impl FnOnce(&mut Self, crate::data::Learnt, &mut Context<Self>) + 'static,
    ) {
        if self.is_working {
            return;
        }
        (self.is_working, self.work_trouble) = (true, None);
        let learning = learn(&self.study, json!({ "course": deed }), cx);
        self._working = Some(cx.spawn_in(window, async move |this, cx| {
            let learnt = learning.await;
            this.update(cx, |view, cx| {
                view.is_working = false;
                match learnt {
                    Ok(learnt) => then(view, learnt, cx),
                    Err(failure) => view.work_trouble = Some(sentence(failure, otherwise)),
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// The code was read.
    pub(crate) fn read_it(&mut self, step: &str, window: &mut Window, cx: &mut Context<Self>) {
        let deed = json!({ "did": "read", "step": step });
        self.work(deed, "That you read this could not be saved. Try it again.", window, cx, |view, _, cx| {
            view.go_on(cx);
        });
    }

    pub(crate) fn begin(&mut self, unit: &str, window: &mut Window, cx: &mut Context<Self>) {
        let address = format!("course:check/{}", encode(unit));
        let deed = json!({ "did": "begin", "unit": unit });
        self.words.clear();
        self.work(deed, "The checkpoint could not be begun. Try it again.", window, cx, move |view, _, cx| {
            view.go_to(&address, cx);
        });
    }

    /// Answers the question of a checkpoint. Nothing is said about it until the last one.
    pub(crate) fn answer_check(&mut self, is_known: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(answered) = self.answered.clone() else { return };
        let (Some(Page::Asked(question)), Doing::Check { board: Some(board), .. }) = (&answered.page, &self.doing)
        else {
            return;
        };
        let answer = if is_known { board.answer(cx) } else { None };
        if is_known && answer.is_none() {
            return;
        }
        let (id, unit) = (question.id.clone(), question.unit.clone());
        let mut deed = json!({ "did": "check", "unit": unit, "id": id, "words": self.words });
        if let Some(answer) = answer {
            deed["answer"] = answer;
        }
        self.work(deed, "Your answer could not be saved. Try it again.", window, cx, move |view, learnt, cx| {
            if let Some(words) = learnt.words {
                view.words.insert(id, words);
            }
            if learnt.ended {
                view.folds.clear();
                view.go_to(&format!("course:check/{}/result", encode(&unit)), cx);
            }
        });
    }

    /* What is seen */

    fn failed(&self, trouble: &Trouble, cx: &mut Context<Self>) -> AnyElement {
        let again = trouble.can_retry.then(|| {
            button("again", "Try again")
                .primary()
                .glyph(Glyph::Refresh)
                .on_click(cx.listener(|view, _, window, cx| view.again(window, cx)))
        });
        empty(trouble.title.clone())
            .glyph(Glyph::Book)
            .sentence(trouble.words.clone())
            .children(again)
            .into_any_element()
    }

    fn main(&self, answered: &Answered, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let sheet = match &answered.page {
            None => return loading_block("Making a course from this code", cx).into_any_element(),
            Some(Page::Overview(overview)) => self.overview(overview, cx),
            Some(Page::Unit(unit)) => self.unit(unit, cx),
            Some(Page::Check(check)) => self.check(check, cx),
            Some(Page::Asked(question)) => self.question(question, cx),
            Some(Page::Results(results)) => self.results(results, window, cx),
            Some(Page::Step(step)) => self.step(step, window, cx),
            Some(Page::End(end)) => self.end(end, cx),
        };
        crate::parts::scroller("course-page", &self.scroll).bg(cx.colours().paper).child(sheet).into_any_element()
    }
}

impl Render for CourseView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(trouble) = &self.trouble {
            return page("The course", self.failed(trouble, cx));
        }
        let Some(answered) = self.answered.clone() else {
            return page("The course", loading_block("Making a course from this code", cx));
        };
        let reading = match &answered.page {
            Some(Page::Step(step)) => match &step.task {
                Todo::Read(read) => Some((step, read)),
                _ => None,
            },
            _ => None,
        };
        let code = self.code.clone().map(IntoElement::into_any_element);
        // In a wide window the conversation takes the place of what stands beside the page.
        let has_room = !(self.study.read(cx).is_asking() && is_wide(window));
        let (main, margin) = match reading {
            Some((step, read)) => {
                let note = self.note(step, read, window, cx);
                (code.unwrap_or_else(|| div().into_any_element()), Some(note))
            }
            None => (self.main(&answered, window, cx), code),
        };
        let columns = match &answered.rail {
            Some(rail) => {
                let on_side = cx.listener(|view: &mut Self, is_open: &bool, _, cx| {
                    view.is_side_open = *is_open;
                    cx.notify();
                });
                let rail = self.rail(rail, cx);
                panes("Contents", rail, main, self.is_side_open, move |is_open, window, cx| {
                    on_side(&is_open, window, cx);
                })
            }
            None => page("The course", main),
        };
        let columns = columns.margin(margin.filter(|_| has_room));
        if reading.is_some() { columns } else { columns.even() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_written_as_on_the_web() {
        assert_eq!(encode("src/ä b.ts#1"), "src%2F%C3%A4%20b.ts%231");
        assert_eq!(encode("it's-(a)_~*!."), "it's-(a)_~*!.");
    }
}
