//! What came of a quiz or an exam that was handed in: the score, the questions, and what the tutor said since.

use std::collections::HashMap;

use gpui::{AnyElement, App, ElementId, Entity, IntoElement, Role, SharedString, Window, div, prelude::*, relative};
use keating_contracts::{
    activity::{Deed, QuizResult},
    document::Quiz,
    question::{Answer, Grade, Outcome, Question, Summary, Verdict},
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, hint, icon, named, rem, words};

use crate::{Known, question::QuestionView};

pub(crate) struct HandedIn {
    pub result: QuizResult,
    grades: Vec<Grade>,
}

impl HandedIn {
    /// The quiz as it is saved, once it is.
    pub fn read(quiz: &Quiz, known: &Known) -> Option<Self> {
        let saved = known.work.done(&quiz.id, |deed| matches!(deed, Deed::CompleteQuiz(_)))?;
        let Deed::CompleteQuiz(result) = &saved.action.deed else { return None };
        // The tutor's last word on a question counts.
        let mut grades: Vec<Grade> = Vec::new();
        for (_, grade) in known.grades.iter().filter(|(name, _)| *name == result.result_id) {
            grades.retain(|known| known.question_id != grade.question_id);
            grades.push(grade.clone());
        }
        Some(Self { result: result.clone(), grades })
    }

    pub fn answer(&self, question: &Question) -> Option<Answer> {
        let saved = self.result.answers.iter().find(|saved| saved.question_id == question.id)?;
        Some(question.read_answer(&saved.answer))
    }

    /// `questions` are the locked ones, with their answers. They stand below when the learner wants to see all.
    pub fn draw(&self, quiz: &Quiz, questions: &[Entity<QuestionView>], shows_all: bool, cx: &App) -> AnyElement {
        let result = &self.result;
        let answers = result.answers.iter().map(|saved| (saved.question_id.clone(), saved.answer.clone()));
        let answers: HashMap<_, _> = answers.collect();
        let summary = Summary::of(&quiz.questions, &answers, &result.skipped_question_ids, &self.grades);
        let score = if summary.decided > 0 {
            format!("{} of {} scored · {}%", points(summary.earned), summary.decided, summary.percentage)
        } else {
            "Awaiting your teacher's review".to_owned()
        };
        let rows = quiz.questions.iter().enumerate().filter_map(|(index, question)| {
            let outcome = result.outcome(question, &self.grades);
            // After an exam a learner wants to see how each question went, and how long it took.
            let is_shown = quiz.is_exam
                || shows_all
                || outcome == Outcome::Pending
                || result.is_worth_a_look(question, &self.grades);
            let time = quiz.is_exam.then(|| {
                let spent = result.timing.per_question_ms.get(&question.id);
                spent.map_or_else(|| "not visited".to_owned(), |millis| duration(*millis))
            });
            is_shown.then(|| row(index, question, &outcome, time, cx))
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
            .children(shows_all.then(|| all(questions, cx)))
            .into_any_element()
    }
}

/// All questions, one below the other.
pub(crate) fn all(questions: &[Entity<QuestionView>], cx: &App) -> impl IntoElement + use<> {
    div()
        .flex()
        .flex_col()
        .gap(rem(0.6))
        .pt(rem(0.34))
        .border_t_1()
        .border_color(cx.colours().line_soft)
        .children(questions.to_vec())
}

/// Opens and closes them.
pub(crate) fn all_button(
    shows_all: bool,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> keating_kit::button::Button {
    button("all", "All answers")
        .ghost()
        .after(if shows_all { Glyph::Chevu } else { Glyph::Chev })
        .on_click(move |_, window, cx| act(window, cx))
}

/// What a question is called where there is no room for all of it.
pub(crate) fn title(question: &Question) -> SharedString {
    question.header.clone().unwrap_or_else(|| question.prompt.clone()).into()
}

fn row(index: usize, question: &Question, outcome: &Outcome, time: Option<String>, cx: &App) -> AnyElement {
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
                .child(div().ui(0.6, cx).line_height(relative(1.45)).child(format!("{}. {title}", index + 1)))
                .child(div().mono(0.5, cx).text_color(colour).child(word))
                .children(note.map(|note| div().ui(0.57, cx).text_color(of.ink_soft).child(note))),
        )
        .children(time.map(|time| div().flex_none().mono(0.5, cx).text_color(of.ink_soft).child(time)))
        .into_any_element()
}

fn points(points: f64) -> String {
    if points.fract() == 0.0 { format!("{points}") } else { format!("{points:.1}") }
}

pub(crate) fn duration(millis: u64) -> String {
    let seconds = millis / 1000;
    if seconds < 60 { format!("{seconds}s") } else { format!("{}m {:02}s", seconds / 60, seconds % 60) }
}
