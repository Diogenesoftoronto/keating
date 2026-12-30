//! A quiz: one question at a time, a look back over all of them, and the result.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use gpui::{
    AnyElement, App, AppContext as _, Context, ElementId, Entity, EventEmitter, IntoElement, KeyDownEvent, Render,
    Role, SharedString, Task, Window, base, div, prelude::*, relative,
};
use keating_contracts::{
    document,
    question::{Answer, Grade, Outcome, Question, Summary, Verdict, result_id},
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, hint, icon, icon_button, meter, rem, words};

use crate::{
    Done, Known, frame,
    question::{QuestionEvent, QuestionView},
    spans::with_code,
};

/// A check of what is remembered needs a little haste. A quiz or a question can say otherwise.
const USUAL_SECONDS: f64 = 120.0;

/// A quiz as it was handed in.
#[derive(Clone, Debug, PartialEq)]
pub struct Result {
    pub node: String,
    /// The name under which the tutor grades it.
    pub result_id: String,
    /// The answers in the order of the questions, each with the name of its question.
    pub answers: Vec<(String, Answer)>,
    pub skipped: Vec<String>,
    pub flagged: Vec<String>,
    pub timed_out: Vec<String>,
    pub time: Duration,
    /// How long each question was looked at.
    pub times: Vec<(String, Duration)>,
}

enum Phase {
    Answering,
    LookingBack,
    HandedIn,
}

pub struct QuizView {
    quiz: document::Quiz,
    result_id: String,
    questions: Vec<Entity<QuestionView>>,
    phase: Phase,
    at: usize,
    skipped: Vec<String>,
    flagged: Vec<String>,
    timed_out: Vec<String>,
    grades: Vec<Grade>,
    clock: Clock,
    shows_all: bool,
    _tick: Option<Task<()>>,
}

impl EventEmitter<Done> for QuizView {}

/// How long the learner looked at each question. The look back counts for the whole only.
struct Clock {
    began: Instant,
    spent: Vec<Duration>,
    /// The question that is looked at now, and since when.
    now: Option<(usize, Instant)>,
    whole: Option<Duration>,
}

impl Clock {
    fn visit(&mut self, question: Option<usize>) {
        if let Some((before, since)) = self.now.take() {
            self.spent[before] += since.elapsed();
        }
        self.now = question.map(|question| (question, Instant::now()));
    }

    fn spent_on(&self, question: usize) -> Duration {
        let running = self.now.filter(|(now, _)| *now == question).map_or(Duration::ZERO, |(_, since)| since.elapsed());
        self.spent[question] + running
    }
}

impl QuizView {
    pub(crate) fn new(
        quiz: document::Quiz,
        document: &str,
        known: &Known,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let result_id = result_id(document, &quiz.id);
        let before = known.done.iter().rev().find_map(|done| match done {
            Done::Quiz(result) if result.node == quiz.id => Some(result),
            _ => None,
        });
        let given: HashMap<&str, &Answer> =
            before.into_iter().flat_map(|result| &result.answers).map(|(id, answer)| (id.as_str(), answer)).collect();
        let questions: Vec<_> = quiz
            .questions
            .iter()
            .map(|question| {
                let answer = given.get(question.id.as_str()).map(|answer| (*answer).clone());
                let view = cx.new(|cx| QuestionView::new(question.clone(), answer, window, cx));
                cx.subscribe(&view, |quiz, _, event: &QuestionEvent, cx| quiz.hear(event, cx)).detach();
                view
            })
            .collect();
        let grades =
            known.grades.iter().filter(|(id, _)| *id == result_id).flat_map(|(_, grades)| grades.clone()).collect();
        let is_done = before.is_some();
        for question in questions.iter().filter(|_| is_done) {
            question.update(cx, |question, cx| question.set_locked(true, cx));
        }
        let clock = Clock {
            began: Instant::now(),
            spent: before.map_or_else(
                || vec![Duration::ZERO; questions.len()],
                |result| {
                    quiz.questions
                        .iter()
                        .map(|question| {
                            result
                                .times
                                .iter()
                                .find(|(id, _)| *id == question.id)
                                .map_or(Duration::ZERO, |(_, time)| *time)
                        })
                        .collect()
                },
            ),
            now: None,
            whole: before.map(|result| result.time),
        };
        let mut view = Self {
            result_id,
            questions,
            phase: if is_done { Phase::HandedIn } else { Phase::Answering },
            at: 0,
            skipped: before.map(|result| result.skipped.clone()).unwrap_or_default(),
            flagged: before.map(|result| result.flagged.clone()).unwrap_or_default(),
            timed_out: before.map(|result| result.timed_out.clone()).unwrap_or_default(),
            grades,
            clock,
            shows_all: false,
            quiz,
            _tick: None,
        };
        if !is_done {
            view.clock.visit(Some(0));
            view.watch_time(cx);
        }
        view
    }

    pub(crate) fn take_grades(&mut self, quiz: &str, grades: &[Grade], cx: &mut Context<Self>) {
        if quiz == self.result_id {
            for grade in grades {
                self.grades.retain(|known| known.question_id != grade.question_id);
                self.grades.push(grade.clone());
            }
            cx.notify();
        }
    }

    /// Seconds for a question. Nothing when it may take as long as it takes.
    fn limit(&self, index: usize) -> Option<Duration> {
        let own = self.quiz.questions[index].time_limit.map(|seconds| seconds as f64);
        let seconds = own.or(self.quiz.time_limit).unwrap_or(USUAL_SECONDS);
        (seconds > 0.0).then(|| Duration::from_secs_f64(seconds))
    }

    /// The time that is left for the question on the page. Nothing without a limit, or once it has run out before.
    fn left(&self) -> Option<Duration> {
        let question = &self.quiz.questions[self.at];
        let limit = self.limit(self.at).filter(|_| !self.timed_out.contains(&question.id))?;
        Some(limit.saturating_sub(self.clock.spent_on(self.at)))
    }

    /// Goes on when the time for a question is over. The answer is kept, and can still be changed later.
    fn watch_time(&mut self, cx: &mut Context<Self>) {
        self._tick = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(200)).await;
                let goes_on = this.update(cx, |quiz, cx| {
                    if matches!(quiz.phase, Phase::Answering) && quiz.left() == Some(Duration::ZERO) {
                        quiz.timed_out.push(quiz.quiz.questions[quiz.at].id.clone());
                        quiz.advance(cx);
                    }
                    cx.notify();
                    !matches!(quiz.phase, Phase::HandedIn)
                });
                if !goes_on.unwrap_or(false) {
                    return;
                }
            }
        }));
    }

    fn hear(&mut self, event: &QuestionEvent, cx: &mut Context<Self>) {
        match event {
            QuestionEvent::Changed => {
                let question = &self.quiz.questions[self.at];
                if self.questions[self.at].read(cx).is_ready() {
                    self.skipped.retain(|id| *id != question.id);
                }
                cx.notify();
            }
            QuestionEvent::Confirmed => self.check_or_advance(cx),
            QuestionEvent::HintOpened => {}
        }
    }

    /// Whether the key can settle this question now, for one with choices.
    fn credit(&self, cx: &App) -> Option<f64> {
        let view = self.questions[self.at].read(cx);
        (view.question().choices.is_some() && view.is_ready()).then(|| view.question().credit(&view.answer())).flatten()
    }

    fn check_or_advance(&mut self, cx: &mut Context<Self>) {
        let is_checked = self.questions[self.at].read(cx).is_checked();
        if self.credit(cx).is_some() && !is_checked {
            self.questions[self.at].update(cx, |question, cx| question.set_checked(true, cx));
            cx.notify();
        } else {
            self.advance(cx);
        }
    }

    fn advance(&mut self, cx: &mut Context<Self>) {
        if self.at + 1 < self.questions.len() {
            self.go_to(self.at + 1, cx);
        } else {
            self.clock.visit(None);
            self.phase = Phase::LookingBack;
            cx.notify();
        }
    }

    fn go_to(&mut self, index: usize, cx: &mut Context<Self>) {
        self.at = index;
        self.phase = Phase::Answering;
        self.clock.visit(Some(index));
        cx.notify();
    }

    fn skip(&mut self, cx: &mut Context<Self>) {
        let id = self.quiz.questions[self.at].id.clone();
        if !self.skipped.contains(&id) {
            self.skipped.push(id);
        }
        self.advance(cx);
    }

    fn flag(&mut self, cx: &mut Context<Self>) {
        let id = self.quiz.questions[self.at].id.clone();
        match self.flagged.iter().position(|flagged| *flagged == id) {
            Some(place) => drop(self.flagged.remove(place)),
            None => self.flagged.push(id),
        }
        cx.notify();
    }

    fn is_settled(&self, index: usize, cx: &App) -> bool {
        self.skipped.contains(&self.quiz.questions[index].id) || self.questions[index].read(cx).is_ready()
    }

    fn hand_in(&mut self, cx: &mut Context<Self>) {
        self.clock.visit(None);
        let whole = self.clock.began.elapsed();
        self.clock.whole = Some(whole);
        self.phase = Phase::HandedIn;
        self._tick = None;
        for question in &self.questions {
            question.update(cx, |question, cx| question.set_locked(true, cx));
        }
        let ids = || self.quiz.questions.iter().map(|question| question.id.clone());
        let result = Result {
            node: self.quiz.id.clone(),
            result_id: self.result_id.clone(),
            answers: ids().zip(self.questions.iter().map(|question| question.read(cx).answer())).collect(),
            skipped: self.skipped.clone(),
            flagged: self.flagged.clone(),
            timed_out: self.timed_out.clone(),
            time: whole,
            times: ids().zip(self.clock.spent.iter().copied()).collect(),
        };
        cx.emit(Done::Quiz(result));
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        match (event.keystroke.key.as_str(), &self.phase) {
            ("right", Phase::Answering) => self.advance(cx),
            ("left", Phase::LookingBack) => self.go_to(self.questions.len() - 1, cx),
            ("left", Phase::Answering) if self.at > 0 => self.go_to(self.at - 1, cx),
            _ => return,
        }
        cx.stop_propagation();
    }

    fn progress(&self, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let settled = (0..self.questions.len()).filter(|index| self.is_settled(*index, cx)).count();
        let place = if matches!(self.phase, Phase::LookingBack) { self.questions.len() } else { self.at + 1 };
        div()
            .flex()
            .items_center()
            .gap(rem(0.5))
            .child(meter("Quiz progress", settled as f32, self.questions.len() as f32, of.green_deep, cx))
            .child(div().mono(0.5, cx).text_color(of.ink_soft).child(format!("{place} of {}", self.questions.len())))
    }

    fn answering(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let view = &self.questions[self.at];
        let question = &self.quiz.questions[self.at];
        let is_flagged = self.flagged.contains(&question.id);
        let is_checked = view.read(cx).is_checked();
        let credit = self.credit(cx);
        let is_last = self.at + 1 == self.questions.len();
        let verdict = credit.filter(|_| is_checked).map(|credit| {
            let (glyph, word, colour) = if credit == 1.0 {
                (Glyph::Check, "Correct.", of.green_deep)
            } else {
                (Glyph::X, "Not quite.", of.red)
            };
            let why = question.explanation.as_ref().map(|why| with_code(why, dress::MEDIUM, window, cx));
            div()
                .id("verdict")
                .role(Role::Status)
                .aria_label(word)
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
            .when(self.timed_out.contains(&question.id), |this| {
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
                    .child(
                        icon_button("before", Glyph::Left, "Previous question")
                            .disabled(self.at == 0)
                            .on_click(cx.listener(|quiz, _, _, cx| quiz.go_to(quiz.at.saturating_sub(1), cx))),
                    )
                    .child(
                        icon_button("flag", Glyph::Flag, if is_flagged { "Unflag" } else { "Flag for review" })
                            .pressed(is_flagged)
                            .on_click(cx.listener(|quiz, _, _, cx| quiz.flag(cx))),
                    )
                    .child(button("skip", "Skip").ghost().on_click(cx.listener(|quiz, _, _, cx| quiz.skip(cx))))
                    .child(div().flex_1())
                    .child(
                        button("next", next)
                            .primary()
                            .after(Glyph::Right)
                            .on_click(cx.listener(|quiz, _, _, cx| quiz.check_or_advance(cx))),
                    ),
            )
            .into_any_element()
    }

    fn looking_back(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let is_ready = (0..self.questions.len()).all(|index| self.is_settled(index, cx));
        let rows = self.quiz.questions.iter().enumerate().map(|(index, question)| {
            let (state, colour) = match () {
                () if self.skipped.contains(&question.id) => ("skipped", of.ink_soft),
                () if self.questions[index].read(cx).is_ready() => ("answered", of.green_deep),
                () => ("unanswered", of.red),
            };
            let marks = [
                self.timed_out.contains(&question.id).then_some(("timed out", of.red)),
                self.flagged.contains(&question.id).then_some(("flagged", of.amber)),
                Some((state, colour)),
            ];
            let title = title(question);
            base::Button::new(("question", index))
                .accessibility_label(format!("Question {}, {state}: {title}", index + 1))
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
                .on_click(cx.listener(move |quiz, _, _, cx| quiz.go_to(index, cx)))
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
                    .child(button("back", "Back to questions").ghost().on_click(cx.listener(|quiz, _, _, cx| {
                        quiz.go_to(quiz.questions.len() - 1, cx);
                    })))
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

    fn result(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let saved: HashMap<String, String> = self
            .questions
            .iter()
            .map(|view| view.read(cx))
            .map(|view| (view.question().id.clone(), view.answer().saved()))
            .collect();
        let summary = Summary::of(&self.quiz.questions, &saved, &self.skipped, &self.grades);
        let score = if summary.decided > 0 {
            format!("{} of {} scored · {}%", points(summary.earned), summary.decided, summary.percentage)
        } else {
            "Awaiting your teacher's review".to_owned()
        };
        let rows = self.quiz.questions.iter().enumerate().filter_map(|(index, question)| {
            let answer = saved.get(&question.id).map(String::as_str);
            let outcome = Outcome::of(question, answer, self.skipped.contains(&question.id), &self.grades);
            let is_right = matches!(
                outcome,
                Outcome::Checked { is_correct: true } | Outcome::Graded { verdict: Verdict::Correct, .. }
            );
            let is_marked = self.flagged.contains(&question.id) || self.timed_out.contains(&question.id);
            (self.shows_all || is_marked || !is_right).then(|| result_row(index, question, &outcome, cx))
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
                    .children(self.clock.whole.map(|time| hint(duration(time), cx))),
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
    div()
        .id(ElementId::Name(format!("result {}", question.id).into()))
        .role(Role::ListItem)
        .aria_label(format!("Question {}: {word}. {title}", index + 1))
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

fn duration(time: Duration) -> String {
    let seconds = time.as_secs();
    if seconds < 60 { format!("{seconds}s") } else { format!("{}m {:02}s", seconds / 60, seconds % 60) }
}

impl Render for QuizView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_done = matches!(self.phase, Phase::HandedIn);
        let clock = self.left().filter(|_| matches!(self.phase, Phase::Answering)).map(|left| {
            let of = cx.colours();
            let is_short = left < Duration::from_secs(15);
            let whole = left.as_secs() + u64::from(left.subsec_nanos() > 0);
            div()
                .flex()
                .items_center()
                .gap(rem(0.2))
                .mono(0.5, cx)
                .text_color(if is_short { of.red } else { of.ink_soft })
                .child(icon(Glyph::Clock).size(13.0))
                .child(format!("{}:{:02}", whole / 60, whole % 60))
        });
        let content = match self.phase {
            Phase::Answering => self.answering(window, cx),
            Phase::LookingBack => self.looking_back(cx),
            Phase::HandedIn => self.result(cx),
        };
        let mut card = frame(Glyph::Quiz, if is_done { "Quiz result" } else { "Quiz" }).title(self.quiz.title.clone());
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
            .id(ElementId::Name(format!("quiz {}", self.quiz.id).into()))
            .on_key_down(cx.listener(Self::press))
            .child(card.child(content))
    }
}
