//! A quiz: one question at a time, a look back over all of them, and the result.
//! How it goes is decided by [`QuizRun`]; this draws it.

use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

use gpui::{
    AnyElement, App, AppContext as _, Context, ElementId, Entity, EventEmitter, FocusHandle, IntoElement, KeyDownEvent,
    Render, Role, SharedString, Task, Window, base, div, prelude::*, relative,
};
use keating_contracts::{
    activity::{Deed, QuizResult, QuizRun},
    document::Quiz,
    question::{Grade, Outcome, Question, Summary, Verdict},
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, hint, icon, icon_button, meter, named, rem, words,
};

use crate::{
    Act, Known, Working, frame,
    question::{QuestionEvent, QuestionView},
    spans::with_code,
};

pub struct QuizView {
    /// The document that the quiz is a part of.
    document: String,
    run: QuizRun,
    /// The clock of the run counts from here.
    began: Instant,
    questions: Vec<Entity<QuestionView>>,
    /// The quiz as it is saved, once it is.
    result: Option<QuizResult>,
    /// Handed in and not kept yet. A second try hands in the same, not a later one.
    handed_in: Option<Deed>,
    grades: Vec<Grade>,
    shows_all: bool,
    focus: FocusHandle,
    _tick: Option<Task<()>>,
}

impl EventEmitter<Act> for QuizView {}

impl Working for QuizView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.result = saved_result(self.run.quiz(), known);
        self.grades = grades(self.result.as_ref(), known);
        if self.result.is_some() {
            (self.handed_in, self._tick) = (None, None);
        }
        cx.notify();
    }
}

fn saved_result(quiz: &Quiz, known: &Known) -> Option<QuizResult> {
    let handed_in = known.work.done(&quiz.id, |deed| matches!(deed, Deed::CompleteQuiz(_)))?;
    match &handed_in.action.deed {
        Deed::CompleteQuiz(result) => Some(result.clone()),
        _ => None,
    }
}

/// The tutor's grades for this quiz. Its last word on a question counts.
fn grades(result: Option<&QuizResult>, known: &Known) -> Vec<Grade> {
    let mut grades: Vec<Grade> = Vec::new();
    let of_quiz = |name: &String| result.is_some_and(|result| result.result_id == *name);
    for (_, grade) in known.grades.iter().filter(|(name, _)| of_quiz(name)) {
        grades.retain(|known| known.question_id != grade.question_id);
        grades.push(grade.clone());
    }
    grades
}

impl QuizView {
    pub(crate) fn new(quiz: Quiz, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let result = saved_result(&quiz, known);
        let quiz = Arc::new(quiz);
        let is_done = result.is_some();
        let questions = quiz.questions.iter().map(|question| {
            let saved = result.iter().flat_map(|result| &result.answers).find(|saved| saved.question_id == question.id);
            let answer = saved.map(|saved| question.read_answer(&saved.answer));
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
            grades: grades(result.as_ref(), known),
            result,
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
        self.result.is_none() && !self.run.is_reviewing()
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
        if self.credit(cx).is_some() && !view.read(cx).is_checked() {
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
            _ if self.result.is_some() || self.handed_in.is_some() => return,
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
            let title = title(question);
            base::Button::new(("question", index))
                .accessibility_label(format!("Question {}, {state}: {title}", index + 1))
                .disabled(is_sent)
                .justify_start()
                .gap(rem(0.34))
                .py(rem(0.3))
                .px(rem(0.1))
                .border_t_1()
                .border_color(of.line_soft)
                .ui(0.6, cx)
                .line_height(relative(1.45))
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(cx.listener(move |quiz, _, window, cx| {
                    quiz.go(window, cx, |run, now| run.go_to(index, now));
                }))
                .child(div().flex_none().mono(0.5, cx).text_color(of.ink_soft).child(format!("{}.", index + 1)))
                .child(div().flex_1().min_w_0().truncate().child(title))
                .children(
                    marks
                        .into_iter()
                        .flatten()
                        .map(|(word, colour)| div().flex_none().mono(0.5, cx).text_color(colour).child(word)),
                )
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

    fn result(&self, result: &QuizResult, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let questions = &self.run.quiz().questions;
        let answers = result.answers.iter().map(|saved| (saved.question_id.clone(), saved.answer.clone()));
        let answers: HashMap<_, _> = answers.collect();
        let summary = Summary::of(questions, &answers, &result.skipped_question_ids, &self.grades);
        let score = if summary.decided > 0 {
            format!("{} of {} scored · {}%", points(summary.earned), summary.decided, summary.percentage)
        } else {
            "Awaiting your teacher's review".to_owned()
        };
        let rows = questions.iter().enumerate().filter_map(|(index, question)| {
            let outcome = result.outcome(question, &self.grades);
            let is_waiting = outcome == Outcome::Pending;
            let is_shown = self.shows_all || is_waiting || result.is_worth_a_look(question, &self.grades);
            is_shown.then(|| result_row(index, question, &outcome, cx))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_baseline()
                    .gap(rem(0.85))
                    .child(
                        words(score)
                            .font_family(cx.look().fonts.display.clone())
                            .text_size(rem(0.8))
                            .font_weight(dress::BOLD),
                    )
                    .child(hint(duration(result.timing.total_ms), cx)),
            )
            .when(summary.pending > 0, |this| this.child(hint(format!("{} awaiting grading", summary.pending), cx)))
            .child(div().flex().flex_col().children(rows.collect::<Vec<_>>()))
            .children(self.shows_all.then(|| {
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.6))
                    .pt(rem(0.34))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .children(self.questions.clone())
            }))
            .into_any_element()
    }
}

fn title(question: &Question) -> SharedString {
    question.header.clone().unwrap_or_else(|| question.prompt.clone()).into()
}

fn result_row(index: usize, question: &Question, outcome: &Outcome, cx: &App) -> AnyElement {
    let of = cx.colours();
    let (glyph, word, colour) = match outcome {
        Outcome::Checked { is_correct: true } | Outcome::Graded { verdict: Verdict::Correct, .. } => {
            (Glyph::Check, "Correct", of.green_deep)
        }
        Outcome::Graded { verdict: Verdict::Partial, .. } => (Glyph::Minus, "Partly", of.amber),
        Outcome::Checked { .. } | Outcome::Graded { .. } => (Glyph::X, "Not quite", of.red),
        Outcome::Skipped => (Glyph::Minus, "skipped", of.ink_soft),
        Outcome::Pending => (Glyph::Ring, "grading…", of.ink_soft),
        Outcome::Unanswered => (Glyph::Ring, "no answer", of.ink_soft),
    };
    let note = match outcome {
        Outcome::Graded { note, .. } => note.clone(),
        _ => None,
    };
    let title = title(question);
    let id = ElementId::Name(format!("result {}", question.id).into());
    named(id, Role::ListItem, format!("Question {}: {word}. {title}", index + 1))
        .flex()
        .gap(rem(0.5))
        .py(rem(0.34))
        .border_t_1()
        .border_color(of.line_soft)
        .child(div().flex_none().mt(rem(0.1)).text_color(colour).child(icon(glyph).size(13.0)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(div().ui(0.6, cx).child(format!("{}. {title}", index + 1)))
                .child(div().mono(0.5, cx).text_color(colour).child(word))
                .children(note.map(|note| div().ui(0.57, cx).text_color(of.ink_soft).child(note))),
        )
        .into_any_element()
}

fn points(points: f64) -> String {
    if points.fract() == 0.0 { format!("{points}") } else { format!("{points:.1}") }
}

fn duration(millis: u64) -> String {
    let seconds = millis / 1000;
    if seconds < 60 { format!("{seconds}s") } else { format!("{}m {:02}s", seconds / 60, seconds % 60) }
}

impl Render for QuizView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_done = self.result.is_some();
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
        let content = match &self.result {
            Some(result) => self.result(result, cx),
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
            let shows_all = self.shows_all;
            card = card.footer(
                button("all", "All answers")
                    .ghost()
                    .after(if shows_all { Glyph::Chevu } else { Glyph::Chev })
                    .on_click(cx.listener(|quiz, _, _, cx| {
                        quiz.shows_all = !quiz.shows_all;
                        cx.notify();
                    })),
            );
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
