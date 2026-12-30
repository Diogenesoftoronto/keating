//! A quiz: one question at a time, a look back over all of them, and the result.
//! How it goes is decided by [`QuizRun`]; this draws it.

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use gpui::{
    AnyElement, App, AppContext as _, Context, ElementId, Entity, EventEmitter, FocusHandle, IntoElement, KeyDownEvent,
    Render, Role, Task, Window, div, prelude::*,
};
use keating_contracts::{
    activity::{Deed, QuizRun},
    document::Quiz,
};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, button, dress, hint, icon, icon_button, meter, named, rem, words,
};

use crate::{
    Act, Known, Working, frame,
    parts::question_row,
    question::{QuestionEvent, QuestionView},
    result::{HandedIn, all_button, title},
    spans::with_code,
};

pub struct QuizView {
    /// The document that the quiz is a part of.
    document: String,
    run: QuizRun,
    /// The clock of the run counts from here.
    began: Instant,
    questions: Vec<Entity<QuestionView>>,
    /// Once it is handed in and saved.
    done: Option<HandedIn>,
    /// Handed in and not kept yet. A second try hands in the same, not a later one.
    handed_in: Option<Deed>,
    shows_all: bool,
    focus: FocusHandle,
    _tick: Option<Task<()>>,
}

impl EventEmitter<Act> for QuizView {}

impl Working for QuizView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.done = HandedIn::read(self.run.quiz(), known);
        if self.done.is_some() {
            (self.handed_in, self._tick) = (None, None);
        }
        cx.notify();
    }
}

impl QuizView {
    pub(crate) fn new(quiz: Quiz, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let done = HandedIn::read(&quiz, known);
        let quiz = Arc::new(quiz);
        let is_done = done.is_some();
        let questions = quiz.questions.iter().map(|question| {
            let answer = done.as_ref().and_then(|done| done.answer(question));
            let view = cx.new(|cx| {
                let mut view = QuestionView::new(question.clone(), answer, window, cx);
                view.set_locked(is_done, cx);
                view
            });
            cx.subscribe_in(&view, window, Self::hear).detach();
            view
        });
        let mut view = Self {
            document: known.work.document.id.clone(),
            questions: questions.collect(),
            run: QuizRun::new(quiz, 0),
            began: Instant::now(),
            done,
            handed_in: None,
            shows_all: false,
            focus: cx.focus_handle(),
            _tick: None,
        };
        if !is_done {
            view.watch_time(window, cx);
        }
        view
    }

    /// Milliseconds since the learner began.
    fn now(&self) -> u64 {
        self.began.elapsed().as_millis() as u64
    }

    /// Whether the learner is at one of the questions, and not at the look back or the result.
    fn is_answering(&self) -> bool {
        self.done.is_none() && !self.run.is_reviewing()
    }

    /// Goes on when the time for a question is over. The answer is kept, and can still be changed later.
    fn watch_time(&mut self, window: &Window, cx: &mut Context<Self>) {
        self._tick = Some(cx.spawn_in(window, async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(200)).await;
                let goes_on = this.update_in(cx, |quiz, window, cx| {
                    if quiz.is_answering() && quiz.run.seconds_left(quiz.now()) == Some(0) {
                        // Whoever writes elsewhere at that moment goes on writing.
                        let is_here = quiz.questions[quiz.run.place()].read(cx).has_focus(window, cx);
                        quiz.run.next(quiz.now());
                        quiz.show_place(is_here, window, cx);
                    }
                    cx.notify();
                });
                if goes_on.is_err() {
                    return;
                }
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
                self.run.edit(|_, draft| *draft = changed);
                cx.notify();
            }
            QuestionEvent::Confirmed => self.check_or_advance(window, cx),
            QuestionEvent::HintOpened => {}
        }
    }

    /// Whether the key can settle this question now, for one with choices.
    fn credit(&self, cx: &App) -> Option<f64> {
        let view = self.questions[self.run.place()].read(cx);
        (view.question().choices.is_some() && view.is_ready()).then(|| view.question().credit(&view.answer())).flatten()
    }

    fn check_or_advance(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let view = self.questions[self.run.place()].clone();
        if let Some(credit) = self.credit(cx).filter(|_| !view.read(cx).is_checked()) {
            keating_sound::play(keating_sound::answer(credit));
            view.update(cx, |question, cx| question.set_checked(true, cx));
            cx.notify();
        } else {
            self.go(window, cx, |run, now| run.next(now));
        }
    }

    fn go(&mut self, window: &mut Window, cx: &mut Context<Self>, step: impl FnOnce(&mut QuizRun, u64)) {
        let before = (self.run.place(), self.run.is_reviewing());
        step(&mut self.run, self.began.elapsed().as_millis() as u64);
        self.show_place(before != (self.run.place(), self.run.is_reviewing()), window, cx);
    }

    /// The part that had the keyboard may not be there any more. The question that is there now takes it.
    fn show_place(&mut self, takes_keyboard: bool, window: &mut Window, cx: &mut Context<Self>) {
        if takes_keyboard && self.is_answering() {
            self.questions[self.run.place()].update(cx, |question, cx| question.focus(window, cx));
        } else if takes_keyboard {
            window.focus(&self.focus, cx);
        }
        cx.notify();
    }

    fn hand_in(&mut self, cx: &mut Context<Self>) {
        let deed = self.handed_in.clone().unwrap_or_else(|| self.run.result(&self.document, self.now()));
        self.handed_in = Some(deed.clone());
        for question in &self.questions {
            question.update(cx, |question, cx| question.set_locked(true, cx));
        }
        keating_sound::play("quiz.complete");
        let quiz = self.run.quiz();
        cx.emit(Act { node: quiz.id.clone(), deed, sentence: format!("Completed {}", quiz.title) });
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        let (place, last) = (self.run.place(), self.questions.len().saturating_sub(1));
        match event.keystroke.key.as_str() {
            _ if self.done.is_some() || self.handed_in.is_some() => return,
            "right" if !self.run.is_reviewing() => self.go(window, cx, |run, now| run.next(now)),
            "left" if self.run.is_reviewing() => self.go(window, cx, |run, now| run.go_to(last, now)),
            "left" if place > 0 => self.go(window, cx, |run, now| run.go_to(place - 1, now)),
            _ => return,
        }
        cx.stop_propagation();
    }

    fn progress(&self, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let settled = self.run.settled();
        let place = if self.run.is_reviewing() { self.questions.len() } else { self.run.place() + 1 };
        div()
            .flex()
            .items_center()
            .gap(rem(0.5))
            .child(meter("Quiz progress", settled as f32, self.questions.len() as f32, of.green_deep, cx))
            .child(div().mono(0.5, cx).text_color(of.ink_soft).child(format!("{place} of {}", self.questions.len())))
    }

    fn answering(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let place = self.run.place();
        let view = &self.questions[place];
        let question = &self.run.quiz().questions[place];
        let is_flagged = self.run.is_flagged(place);
        let is_checked = view.read(cx).is_checked();
        let credit = self.credit(cx);
        let is_last = place + 1 == self.questions.len();
        let verdict = credit.filter(|_| is_checked).map(|credit| {
            let (glyph, word, colour) = if credit == 1.0 {
                (Glyph::Check, "Correct.", of.green_deep)
            } else {
                (Glyph::X, "Not quite.", of.red)
            };
            let why = question.explanation.as_ref().map(|why| with_code(why, dress::MEDIUM, window, cx));
            named("verdict", Role::Status, word)
                .flex()
                .items_start()
                .gap(rem(0.24))
                .py(rem(0.28))
                .px(rem(0.45))
                .border_l_2()
                .border_color(of.line)
                .child(div().flex_none().mt(rem(0.1)).text_color(colour).child(icon(glyph).size(14.0)))
                .child(div().flex_none().font_weight(dress::BOLD).text_color(colour).child(word))
                .child(div().flex_1().min_w_0().children(why))
                .aloud()
        });
        let remark = |said: &'static str, colour| hint(said, cx).text_color(colour);
        let next = match () {
            () if credit.is_some() && !is_checked => "Check",
            () if is_last => "Review",
            () => "Next",
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .when(self.run.has_run_out(place), |this| {
                this.child(remark("Time ran out here. You can still answer it.", of.red))
            })
            .when(is_flagged, |this| this.child(remark("Flagged for review.", of.amber)))
            .child(view.clone())
            .children(verdict)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.34))
                    .pt(rem(0.34))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .child(icon_button("before", Glyph::Left, "Previous question").disabled(place == 0).on_click(
                        cx.listener(move |quiz, _, window, cx| {
                            quiz.go(window, cx, |run, now| run.go_to(place.saturating_sub(1), now));
                        }),
                    ))
                    .child(
                        icon_button("flag", Glyph::Flag, if is_flagged { "Unflag" } else { "Flag for review" })
                            .pressed(is_flagged)
                            .on_click(cx.listener(|quiz, _, window, cx| quiz.go(window, cx, |run, _| run.flag()))),
                    )
                    .child(
                        button("skip", "Skip")
                            .ghost()
                            .on_click(cx.listener(|quiz, _, window, cx| quiz.go(window, cx, |run, now| run.skip(now)))),
                    )
                    .child(div().flex_1())
                    .child(
                        button("next", next)
                            .primary()
                            .after(Glyph::Right)
                            .on_click(cx.listener(|quiz, _, window, cx| quiz.check_or_advance(window, cx))),
                    ),
            )
            .into_any_element()
    }

    fn looking_back(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (is_ready, is_sent) = (self.run.can_be_handed_in(), self.handed_in.is_some());
        let rows = self.run.quiz().questions.iter().enumerate().map(|(index, question)| {
            let (state, colour) = match () {
                () if self.run.is_skipped(index) => ("skipped", of.ink_soft),
                () if self.run.is_ready(index) => ("answered", of.green_deep),
                () => ("unanswered", of.red),
            };
            let marks = [
                self.run.has_run_out(index).then_some(("timed out", of.red)),
                self.run.is_flagged(index).then_some(("flagged", of.amber)),
                Some((state, colour)),
            ];
            question_row(index, title(question), marks.into_iter().flatten(), cx)
                .disabled(is_sent)
                .on_click(cx.listener(move |quiz, _, window, cx| quiz.go(window, cx, |run, now| run.go_to(index, now))))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .child(hint("Look over your answers", cx))
            .child(div().flex().flex_col().children(rows.collect::<Vec<_>>()))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.34))
                    .child(button("back", "Back to questions").ghost().disabled(is_sent).on_click(cx.listener(
                        |quiz, _, window, cx| {
                            let last = quiz.questions.len().saturating_sub(1);
                            quiz.go(window, cx, |run, now| run.go_to(last, now));
                        },
                    )))
                    .child(div().flex_1())
                    .child(
                        button("hand-in", "Submit quiz")
                            .primary()
                            .disabled(!is_ready)
                            .on_click(cx.listener(|quiz, _, _, cx| quiz.hand_in(cx))),
                    ),
            )
            .when(!is_ready, |this| this.child(hint("Answer or skip every question to submit.", cx)))
            .into_any_element()
    }
}

impl Render for QuizView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_done = self.done.is_some();
        let clock = self.run.seconds_left(self.now()).filter(|_| self.is_answering()).map(|left| {
            let of = cx.colours();
            div()
                .flex()
                .items_center()
                .gap(rem(0.2))
                .mono(0.5, cx)
                .text_color(if left < 15 { of.red } else { of.ink_soft })
                .child(icon(Glyph::Clock).size(13.0))
                .child(format!("{}:{:02}", left / 60, left % 60))
        });
        let content = match &self.done {
            Some(done) => done.draw(self.run.quiz(), &self.questions, self.shows_all, cx),
            None if self.run.is_reviewing() => self.looking_back(cx),
            None if self.questions.is_empty() => words("This quiz has no questions.").into_any_element(),
            None => self.answering(window, cx),
        };
        let quiz = self.run.quiz();
        let mut card = frame(Glyph::Quiz, if is_done { "Quiz result" } else { "Quiz" }).title(quiz.title.clone());
        if let Some(clock) = clock {
            card = card.tool(clock);
        }
        if is_done {
            let view = cx.weak_entity();
            card = card.footer(all_button(self.shows_all, move |_, cx| {
                view.update(cx, |quiz, cx| {
                    quiz.shows_all = !quiz.shows_all;
                    cx.notify();
                })
                .ok();
            }));
        } else {
            card = card.child(self.progress(cx));
        }
        div()
            .id(ElementId::Name(format!("quiz {}", quiz.id).into()))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::press))
            .child(card.child(content))
    }
}
