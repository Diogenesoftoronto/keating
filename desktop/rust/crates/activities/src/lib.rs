//! Draws what a lesson can hold besides text: questions, quizzes, callouts.
//!
//! An [`Activity`] is a view of one document. It asks for nothing and saves
//! nothing: when the learner has finished something, it emits a [`Done`], and the
//! lesson passes that on to the tutor and to the store.
//!
//! ## A new kind
//!
//! Each kind of node has a module of its own with a GPUI view. To add one, write
//! the module and give its node an arm in [`Part::new`]. Everything inside the
//! frame lies on wells and soft lines: no box inside a box.

mod callout;
mod frame;
mod question;
mod quiz;
mod spans;

use std::sync::Arc;

use gpui::{
    AnyView, App, AppContext as _, Context, Entity, EventEmitter, IntoElement, Render, Window, div, prelude::*,
};
use keating_contracts::{
    document::{Document, Node},
    question::{Answer, Grade},
};
use keating_kit::{rem, still_prose, words};

pub use frame::{Frame, frame};
pub use question::QuestionView;
pub use quiz::QuizView;
pub use spans::with_code;

/// What the learner did with a part of an activity.
#[derive(Clone, Debug, PartialEq)]
pub enum Done {
    /// Answered a question that stands alone.
    Answered { node: String, answer: Answer },
    /// Handed in a quiz.
    Quiz(quiz::Result),
}

impl Done {
    /// What the tutor reads about it, as a message of the learner.
    pub fn words(&self, document: &Document) -> String {
        let question = |id: &str| {
            document.nodes.iter().find_map(|node| match node {
                Node::Question(question) if question.id == id => Some(question),
                Node::Quiz(quiz) => quiz.questions.iter().find(|question| question.id == id),
                _ => None,
            })
        };
        let line = |id: &str, answer: &Answer| {
            let Some(question) = question(id) else { return String::new() };
            let labels = |ids: &[String]| {
                let choices = question.choices.iter().flatten().filter(|choice| ids.contains(&choice.id));
                choices.map(|choice| choice.label.as_str()).collect::<Vec<_>>().join(", ")
            };
            let said = match answer {
                Answer::Choice { option_ids, text } => [labels(option_ids), text.clone().unwrap_or_default()]
                    .into_iter()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join("; "),
                answer => answer.saved(),
            };
            format!("{}\n> {said}", question.prompt)
        };
        match self {
            Self::Answered { node, answer } => line(node, answer),
            Self::Quiz(result) => {
                let lines = result.answers.iter().map(|(id, answer)| line(id, answer));
                format!("I finished the quiz ({}).\n\n{}", result.result_id, lines.collect::<Vec<_>>().join("\n\n"))
            }
        }
    }
}

/// What is known of an activity from before: answers that were given, grades that came back.
#[derive(Clone, Debug, Default)]
pub struct Known {
    pub done: Vec<Done>,
    /// The tutor's grades, with the name of the quiz they belong to.
    pub grades: Vec<(String, Vec<Grade>)>,
}

/// One document of a lesson.
pub struct Activity {
    document: Arc<Document>,
    parts: Vec<Part>,
}

impl EventEmitter<Done> for Activity {}

impl Activity {
    pub fn new(document: Arc<Document>, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let parts = document.nodes.iter().map(|node| Part::new(node, &document.id, known, window, cx)).collect();
        Self { document, parts }
    }

    pub fn document(&self) -> &Arc<Document> {
        &self.document
    }

    /// Shows the tutor's grades for a quiz that was handed in.
    pub fn take_grades(&mut self, quiz: &str, grades: &[Grade], cx: &mut Context<Self>) {
        for part in &self.parts {
            if let Part::Quiz(view) = part {
                view.update(cx, |view, cx| view.take_grades(quiz, grades, cx));
            }
        }
    }
}

enum Part {
    /// It never changes, so it is drawn from the document.
    Still,
    Question(Entity<QuestionView>),
    Quiz(Entity<QuizView>),
}

impl Part {
    fn new(node: &Node, document: &str, known: &Known, window: &mut Window, cx: &mut Context<Activity>) -> Self {
        match node {
            Node::Question(question) => {
                let answer = known.done.iter().rev().find_map(|done| match done {
                    Done::Answered { node, answer } if *node == question.id => Some(answer.clone()),
                    _ => None,
                });
                let view = cx.new(|cx| QuestionView::alone(question.clone(), answer, window, cx));
                cx.subscribe(&view, |_, _, done: &Done, cx| cx.emit(done.clone())).detach();
                Self::Question(view)
            }
            Node::Quiz(quiz) => {
                let view = cx.new(|cx| QuizView::new(quiz.clone(), document, known, window, cx));
                cx.subscribe(&view, |_, _, done: &Done, cx| cx.emit(done.clone())).detach();
                Self::Quiz(view)
            }
            _ => Self::Still,
        }
    }

    fn view(&self, node: &Node, cx: &App) -> gpui::AnyElement {
        match (self, node) {
            (Self::Question(view), _) => AnyView::from(view.clone()).into_any_element(),
            (Self::Quiz(view), _) => AnyView::from(view.clone()).into_any_element(),
            (Self::Still, Node::Markdown(text)) => {
                still_prose(gpui::ElementId::Name(text.id.clone().into()), text.markdown.clone(), cx).into_any_element()
            }
            (Self::Still, Node::Callout(callout)) => callout::callout(callout, cx).into_any_element(),
            (Self::Still, _) => words(NOT_YET).into_any_element(),
        }
    }
}

const NOT_YET: &str =
    "This app cannot show this kind of activity yet. Ask Keating to try it as a question or in words.";

impl Render for Activity {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let parts = self.parts.iter().zip(&self.document.nodes).map(|(part, node)| part.view(node, cx));
        div().flex().flex_col().gap(rem(0.48)).children(parts.collect::<Vec<_>>())
    }
}
