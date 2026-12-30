//! An exam: one time limit for all questions, in any order, and nothing is graded before it is handed in. The clock on
//! the wall goes on while the app is closed, and so does the exam: every answer is kept as it stands.

use std::{sync::Arc, time::Duration};

use gpui::{
    AnyElement, App, AppContext as _, Context, ElementId, Entity, EventEmitter, FocusHandle, IntoElement, KeyDownEvent,
    Render, Role, SharedString, Task, Window, base, div, prelude::*, relative,
};
use keating_contracts::{
    activity::{
        Deed,
        quiz::{ExamRun, exam_key},
    },
    document::Quiz,
    json,
};
use keating_frame::{ActiveKeating as _, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, alarm, button, dress, hint, icon, icon_button, meter, named, note, rem, words,
};
use keating_store::writer::Saving;
use serde_json::Value;

use crate::{
    Act, Known, Working, frame,
    parts::{fact, part_title, question_row, state},
    question::{QuestionEvent, QuestionView},
    result::{HandedIn, all, all_button, duration, title},
};

pub struct ExamView {
    /// The document that the exam is a part of.
    document: String,
    /// The exam as it stands there. What is kept counts for exactly the same exam only.
    node: Value,
    quiz: Arc<Quiz>,
    /// Whether it is known if the learner began before.
    is_read: bool,
    /// Once the learner began.
    run: Option<ExamRun>,
    questions: Vec<Entity<QuestionView>>,
    /// Once it is handed in and saved.
    done: Option<HandedIn>,
    /// Handed in and not kept yet. A second try hands in the same, not a later one.
    handed_in: Option<Deed>,
    shows_all: bool,
    shows_places: bool,
    /// Why the answers could not be kept.
    trouble: Option<SharedString>,
    focus: FocusHandle,
    /// There are answers that are not on their way to the disk yet.
    is_changed: bool,
    _tick: Option<Task<()>>,
    _keeping: Option<Task<()>>,
}

impl EventEmitter<Act> for ExamView {}

/// So long after the last change the answers are kept. Going to another question keeps them at once.
const PAUSE: Duration = Duration::from_millis(700);

fn now() -> u64 {
    keating_frame::now().max(0) as u64
}

impl Working for ExamView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        let was_done = self.done.is_some();
        self.done = HandedIn::read(&self.quiz, known);
        if self.done.is_some() && !was_done {
            // The result is saved now, and the answers are a part of it.
            (self.handed_in, self.is_changed, self._tick, self._keeping) = (None, false, None, None);
            let removing = cx.keating().store.activities().remove(&self.key());
            work(removing, cx).detach();
        }
        cx.notify();
    }
}

impl ExamView {
    pub(crate) fn new(quiz: Quiz, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let document = &known.work.document;
        let nodes = document.json()["nodes"].as_array();
        let node = nodes.and_then(|nodes| nodes.iter().find(|node| node["id"] == quiz.id.as_str()));
        let mut view = Self {
            document: document.id.clone(),
            node: node.cloned().unwrap_or_default(),
            done: HandedIn::read(&quiz, known),
            quiz: Arc::new(quiz),
            is_read: false,
            run: None,
            questions: Vec::new(),
            handed_in: None,
            shows_all: false,
            shows_places: false,
            trouble: None,
            focus: cx.focus_handle(),
            is_changed: false,
            _tick: None,
            _keeping: None,
        };
        // A learner who leaves in the middle of an answer keeps it.
        cx.on_release(|exam, cx| {
            if exam.is_changed {
                drop(exam.save(cx));
            }
        })
        .detach();
        view.lay_out(window, cx);
        if view.done.is_none() && known.is_open() {
            view.read(window, cx);
        }
        view
    }

    fn key(&self) -> String {
        exam_key(&self.document, &self.quiz.id)
    }

    /// Makes the questions, with the answers that there are.
    fn lay_out(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let questions = self.quiz.questions.iter().enumerate().map(|(place, question)| {
            let answer = match (&self.done, &self.run) {
                (Some(done), _) => done.answer(question),
                (None, Some(run)) => run.is_begun(place).then(|| run.draft(place).answer(question)),
                (None, None) => None,
            };
            let is_locked = self.done.is_some();
            let view = cx.new(|cx| {
                let mut view = QuestionView::new(question.clone(), answer, window, cx);
                view.set_locked(is_locked, cx);
                view
            });
            cx.subscribe_in(&view, window, Self::hear).detach();
            view
        });
        self.questions = questions.collect();
    }

    /// Goes on with an exam that the learner began before.
    fn read(&mut self, window: &Window, cx: &mut Context<Self>) {
        let (activities, key) = (cx.keating().store.activities().clone(), self.key());
        let reading = work(async move { activities.texts([key]).await }, cx);
        cx.spawn_in(window, async move |this, cx| {
            let found = reading.await;
            this.update_in(cx, |exam, window, cx| {
                match found {
                    Ok(texts) => {
                        let saved = texts.into_values().next();
                        exam.run = saved.and_then(|saved| ExamRun::read(exam.quiz.clone(), &exam.node, &saved));
                        exam.is_read = true;
                    }
                    Err(failure) => {
                        exam.trouble = Some(sentence(failure, "Keating could not read what you did in this exam."));
                    }
                }
                if exam.run.is_some() {
                    exam.lay_out(window, cx);
                    exam.watch_time(window, cx);
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.run = Some(ExamRun::new(self.quiz.clone(), now()));
        self.keep(Duration::ZERO, cx);
        self.watch_time(window, cx);
        self.show_place(window, cx);
    }

    /// Sends the answers to the disk as they stand.
    fn save(&mut self, cx: &App) -> Option<Saving> {
        self.is_changed = false;
        let text = json::text(&self.run.as_ref()?.json(&self.node));
        Some(cx.keating().store.activities().set(&self.key(), &text))
    }

    /// Keeps the answers as they stand after this time, unless something else is to be kept until then.
    fn keep(&mut self, pause: Duration, cx: &mut Context<Self>) {
        self.is_changed = true;
        self._keeping = Some(cx.spawn(async move |this, cx| {
            if !pause.is_zero() {
                cx.background_executor().timer(pause).await;
            }
            let keeping = this.update(cx, |exam, cx| Some(work(exam.save(cx)?, cx)));
            let Ok(Some(keeping)) = keeping else { return };
            let kept = keeping.await;
            this.update(cx, |exam, cx| {
                let general = "Your answers are not kept at the moment. Do not close Keating before you hand them in.";
                exam.trouble = kept.err().map(|failure| sentence(failure, general));
                cx.notify();
            })
            .ok();
        }));
    }

    /// Moves the clock on the page, and ends the exam when its time is over.
    fn watch_time(&mut self, window: &Window, cx: &mut Context<Self>) {
        self._tick = Some(cx.spawn_in(window, async move |this, cx| {
            loop {
                let goes_on = this.update_in(cx, |exam, window, cx| {
                    let Some(run) = &mut exam.run else { return false };
                    let is_over = run.millis_left(now()) == 0;
                    if is_over {
                        let is_here = exam.focus.contains_focused(window, cx);
                        run.go_to(None, now());
                        for question in &exam.questions {
                            question.update(cx, |question, cx| question.set_locked(true, cx));
                        }
                        exam.keep(Duration::ZERO, cx);
                        if is_here {
                            window.focus(&exam.focus, cx);
                        }
                    }
                    cx.notify();
                    !is_over
                });
                if !goes_on.unwrap_or(false) {
                    return;
                }
                cx.background_executor().timer(Duration::from_millis(250)).await;
            }
        }));
    }

    fn hear(
        &mut self,
        view: &Entity<QuestionView>,
        event: &QuestionEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            QuestionEvent::Changed => {
                let changed = view.read(cx).draft().clone();
                if let Some(run) = &mut self.run {
                    run.edit(now(), |_, draft| *draft = changed);
                    self.keep(PAUSE, cx);
                }
                cx.notify();
            }
            QuestionEvent::Confirmed => self.next(window, cx),
            QuestionEvent::HintOpened => {}
        }
    }

    fn next(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(run) = &self.run {
            self.go((run.place + 1 < self.questions.len()).then_some(run.place + 1), window, cx);
        }
    }

    /// Goes to a question, or to the look back.
    fn go(&mut self, place: Option<usize>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(run) = self.run.as_mut().filter(|_| self.handed_in.is_none()) else { return };
        run.go_to(place, now());
        self.shows_places = false;
        self.keep(Duration::ZERO, cx);
        self.show_place(window, cx);
    }

    /// What is on the page now takes the keyboard.
    fn show_place(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match &self.run {
            Some(run) if !run.is_reviewing => {
                self.questions[run.place].update(cx, |question, cx| question.focus(window, cx));
            }
            _ => window.focus(&self.focus, cx),
        }
        cx.notify();
    }

    fn hand_in(&mut self, cx: &mut Context<Self>) {
        let Some(run) = &self.run else { return };
        let deed = self.handed_in.clone().unwrap_or_else(|| run.result(&self.document, now()));
        let Deed::CompleteQuiz(result) = &deed else { return };
        let (given, all) = (result.answers.len(), self.quiz.questions.len());
        let time = duration(result.timing.total_ms);
        let end = if result.exam_timed_out == Some(true) { " Time limit reached." } else { "" };
        let sentence = format!("Submitted exam: {}. {given}/{all} answered in {time}.{end}", self.quiz.title);
        self.handed_in = Some(deed.clone());
        for question in &self.questions {
            question.update(cx, |question, cx| question.set_locked(true, cx));
        }
        keating_sound::play("quiz.complete");
        cx.emit(Act { node: self.quiz.id.clone(), deed, sentence });
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(run) = self.run.as_ref().filter(|_| !event.keystroke.modifiers.modified()) else { return };
        let last = self.questions.len().saturating_sub(1);
        match event.keystroke.key.as_str() {
            _ if self.done.is_some() || run.millis_left(now()) == 0 => return,
            "right" if !run.is_reviewing => self.next(window, cx),
            "left" if run.is_reviewing => self.go(Some(last), window, cx),
            "left" if run.place > 0 => self.go(Some(run.place - 1), window, cx),
            _ => return,
        }
        cx.stop_propagation();
    }

    /// Before the learner begins: what waits for them.
    fn before(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let fact = |glyph, said: String| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.34))
                .py(rem(0.24))
                .border_t_1()
                .border_color(of.line_soft)
                .child(div().flex_none().text_color(of.ink_soft).child(icon(glyph).size(13.0)))
                .child(words(said).ui(0.6, cx).line_height(relative(1.45)))
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(part_title(Glyph::Info, "Before you start", None, cx))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .child(fact(Glyph::Quiz, format!("{} questions", self.quiz.questions.len())))
                    .child(fact(
                        Glyph::Clock,
                        format!("{}. The time starts when you begin, and goes on if you close Keating.", self.limit()),
                    ))
                    .child(fact(Glyph::Flag, "Flag a question and come back to it".to_owned())),
            )
            .into_any_element()
    }

    /// The time limit in words.
    fn limit(&self) -> String {
        match self.quiz.exam_seconds() {
            seconds @ ..60 => format!("{seconds} seconds"),
            60 => "1 minute".to_owned(),
            seconds if seconds % 60 == 0 => format!("{} minutes", seconds / 60),
            seconds => format!("{:.1} minutes", seconds as f64 / 60.0),
        }
    }

    fn progress(&self, run: &ExamRun, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (answered, count) = (run.answered(), self.questions.len());
        let place =
            if run.is_reviewing { format!("{answered} answered") } else { format!("{} of {count}", run.place + 1) };
        let is_over = run.millis_left(now()) == 0;
        let places = self.shows_places.then(|| {
            let places = (0..count).map(|place| {
                let is_here = !run.is_reviewing && run.place == place;
                let (is_ready, is_flagged) = (run.is_ready(place), run.is_flagged(place));
                let said = if is_ready { "answered" } else { "unanswered" };
                let flagged = if is_flagged { ", flagged" } else { "" };
                let ground = match () {
                    () if is_here => of.ink,
                    () if is_ready => of.wash,
                    () => of.card,
                };
                base::Button::new(("place", place))
                    .accessibility_label(format!("Go to question {}, {said}{flagged}", place + 1))
                    .disabled(is_over)
                    .relative()
                    .flex()
                    .items_center()
                    .justify_center()
                    .size(rem(1.15))
                    .framed(if is_flagged { of.amber } else { of.line })
                    .bg(ground)
                    .text_color(if is_here { of.paper } else { of.ink })
                    .mono(0.5, cx)
                    .cursor_pointer()
                    .hover(|style| style.border_color(of.ink))
                    .focus_visible(|style| style.focus_line(cx))
                    .on_click(cx.listener(move |exam, _, window, cx| exam.go(Some(place), window, cx)))
                    .child(format!("{}", place + 1))
            });
            div().flex().flex_wrap().gap(rem(0.2)).children(places.collect::<Vec<_>>())
        });
        let toggle = button("places", "Questions")
            .ghost()
            .small()
            .glyph(Glyph::Hash)
            .after(if self.shows_places { Glyph::Chevu } else { Glyph::Chev })
            .on_click(cx.listener(|exam, _, _, cx| {
                exam.shows_places = !exam.shows_places;
                cx.notify();
            }));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.5))
                    .child(meter("Answered questions", answered as f32, count as f32, of.green_deep, cx))
                    .child(fact(place, cx)),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.5))
                    .child(toggle)
                    .child(state(format!("{answered} answered"), of.green_deep, cx))
                    .child(state(format!("{} flagged", run.flagged()), of.amber, cx))
                    .child(state(format!("{} left", count - answered), of.ink_soft, cx)),
            )
            .children(places)
            .into_any_element()
    }

    fn looking_back(&self, run: &ExamRun, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let is_over = run.millis_left(now()) == 0;
        let is_locked = is_over || self.handed_in.is_some();
        let missing = self.questions.len() - run.answered();
        let rows = self.quiz.questions.iter().enumerate().map(|(place, question)| {
            let state = match () {
                () if run.is_ready(place) => ("answered", of.green_deep),
                () if run.is_begun(place) => ("incomplete", of.amber),
                () => ("unanswered", of.red),
            };
            let marks = [run.is_flagged(place).then_some(("flagged", of.amber)), Some(state)];
            question_row(place, title(question), marks.into_iter().flatten(), cx)
                .disabled(is_locked)
                .on_click(cx.listener(move |exam, _, window, cx| exam.go(Some(place), window, cx)))
        });
        let (glyph, heading, remark) = match missing {
            _ if is_over => {
                (Glyph::Clock, "Time is up", Some("Your answers are locked. You can still read them.".to_owned()))
            }
            0 => (Glyph::Eye, "Ready to submit?", None),
            1 => (Glyph::Eye, "Ready to submit?", Some("1 answer is incomplete.".to_owned())),
            missing => (Glyph::Eye, "Ready to submit?", Some(format!("{missing} answers are incomplete."))),
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.4))
            .child(part_title(glyph, heading, None, cx))
            .children(remark.map(|remark| note(remark, cx)))
            .child(div().flex().flex_col().children(rows.collect::<Vec<_>>()))
            .children(self.shows_all.then(|| all(&self.questions, cx)))
            .into_any_element()
    }

    fn time_left(&self, run: &ExamRun, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (left, whole) = (run.millis_left(now()).div_ceil(1000), self.quiz.exam_seconds());
        let is_urgent = left <= (whole / 10).min(60);
        let clock = format!("{}:{:02}", left / 60, left % 60);
        named("time", Role::Timer, format!("{clock} left"))
            .flex()
            .items_center()
            .gap(rem(0.24))
            .w(rem(4.2))
            .mono(0.5, cx)
            .text_color(if is_urgent { of.red } else { of.ink_soft })
            .child(div().flex_none().child(icon(if is_urgent { Glyph::Alert } else { Glyph::Clock }).size(13.0)))
            .child(div().flex_none().font_weight(dress::SEMIBOLD).child(clock))
            .child(meter("Time left", left as f32, whole as f32, if is_urgent { of.red } else { of.ink_soft }, cx))
    }

    fn toggle_all(&self, cx: &mut Context<Self>) -> keating_kit::button::Button {
        let view = cx.weak_entity();
        all_button(self.shows_all, move |_, cx| {
            view.update(cx, |exam, cx| {
                exam.shows_all = !exam.shows_all;
                cx.notify();
            })
            .ok();
        })
    }
}

impl Render for ExamView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let card = |kind| frame(Glyph::Quiz, kind).title(self.quiz.title.clone());
        let trouble = self.trouble.clone().map(|trouble| alarm(trouble, cx));
        let card =
            match (&self.done, &self.run) {
                (Some(done), _) => {
                    let answered = format!("{} of {} answered", done.result.answers.len(), self.questions.len());
                    let is_late = done.result.exam_timed_out == Some(true);
                    card("Exam submitted")
                        .child(done.draw(&self.quiz, &self.questions, self.shows_all, cx))
                        .footer(fact(answered, cx))
                        .children(is_late.then(|| hint("Time limit reached.", cx)))
                        .footer(div().flex_1())
                        .footer(self.toggle_all(cx))
                }
                (None, None) => {
                    let start = button("start", "Start exam")
                        .primary()
                        .glyph(Glyph::Play)
                        .disabled(!self.is_read)
                        .on_click(cx.listener(|exam, _, window, cx| exam.start(window, cx)));
                    card("Exam")
                        .child(self.before(cx))
                        .children(trouble)
                        .footer(fact("Answers are kept as you go", cx))
                        .footer(div().flex_1())
                        .footer(start)
                }
                (None, Some(run)) if run.is_reviewing => {
                    let is_over = run.millis_left(now()) == 0;
                    let last = self.questions.len().saturating_sub(1);
                    let back = if is_over {
                        self.toggle_all(cx).into_any_element()
                    } else {
                        button("back", "Back to questions")
                            .ghost()
                            .glyph(Glyph::Left)
                            .disabled(self.handed_in.is_some())
                            .on_click(cx.listener(move |exam, _, window, cx| exam.go(Some(last), window, cx)))
                            .into_any_element()
                    };
                    card("Exam")
                        .tool(self.time_left(run, cx))
                        .child(self.progress(run, cx))
                        .child(self.looking_back(run, cx))
                        .children(trouble)
                        .footer(back)
                        .footer(div().flex_1())
                        .footer(
                            button("hand-in", "Submit exam")
                                .primary()
                                .glyph(Glyph::Send)
                                .on_click(cx.listener(|exam, _, _, cx| exam.hand_in(cx))),
                        )
                }
                (None, Some(run)) => {
                    let (place, is_flagged) = (run.place, run.is_flagged(run.place));
                    let is_last = place + 1 == self.questions.len();
                    let review = button("review", "Review all answers")
                        .ghost()
                        .glyph(Glyph::Eye)
                        .on_click(cx.listener(|exam, _, window, cx| exam.go(None, window, cx)));
                    card("Exam")
                        .tool(self.time_left(run, cx))
                        .child(self.progress(run, cx))
                        .child(self.questions[place].clone())
                        .children(trouble)
                        .footer(icon_button("before", Glyph::Left, "Previous question").disabled(place == 0).on_click(
                            cx.listener(move |exam, _, window, cx| exam.go(place.checked_sub(1), window, cx)),
                        ))
                        .footer(
                            icon_button("flag", Glyph::Flag, if is_flagged { "Unflag" } else { "Flag for review" })
                                .pressed(is_flagged)
                                .on_click(cx.listener(|exam, _, _, cx| {
                                    if let Some(run) = &mut exam.run {
                                        run.flag();
                                    }
                                    exam.keep(Duration::ZERO, cx);
                                    cx.notify();
                                })),
                        )
                        .when(!is_last, |card| card.footer(review))
                        .footer(div().flex_1())
                        .footer(
                            button("next", if is_last { "Review exam" } else { "Next" })
                                .primary()
                                .after(Glyph::Right)
                                .on_click(cx.listener(|exam, _, window, cx| exam.next(window, cx))),
                        )
                }
            };
        div()
            .id(ElementId::Name(format!("exam {}", self.quiz.id).into()))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::press))
            .child(card)
    }
}
