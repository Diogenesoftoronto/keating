//! Draws what a lesson can hold besides text: questions, quizzes, callouts.
//!
//! An [`Activity`] is a view of one document with what the learner did in it. It
//! saves nothing and tells nobody: when the learner does something, it emits an
//! [`Act`]. The lesson saves that, tells the tutor, and gives the view what is
//! saved now. Only then a part says that it is done, so that no learner believes
//! in an answer that is not kept.
//!
//! ## A new kind
//!
//! Each kind of node has a module of its own with a GPUI view. To add one, write
//! the module, implement [`Working`] for the view, and give its node an arm in
//! [`Part::new`]. What can be done, what is saved of it and what the tutor hears
//! is decided in `keating_contracts::activity`, not here. Everything inside the
//! frame lies on wells and soft lines: no box inside a box.

mod callout;
mod frame;
mod question;
mod quiz;
mod spans;

use gpui::{
    AnyElement, AnyView, App, AppContext as _, Context, Entity, EventEmitter, IntoElement, Render, SharedString,
    Window, div, prelude::*,
};
use keating_contracts::{
    activity::{Deed, Work},
    document::Node,
    question::Grade,
};
use keating_kit::{rem, still_prose, warning, words};

pub use frame::{Frame, frame};
pub use question::{QuestionEvent, QuestionView};
pub use quiz::QuizView;
pub use spans::with_code;

/// What the learner did with a part of an activity.
#[derive(Clone, Debug, PartialEq)]
pub struct Act {
    /// The part.
    pub node: String,
    pub deed: Deed,
    /// The same in a short sentence, for the tutor.
    pub sentence: String,
}

/// What is known of an activity: what the learner did in it, and what the tutor said about it.
#[derive(Clone, Debug)]
pub struct Known {
    pub work: Work,
    /// The tutor's grades, each with the name of the quiz that it belongs to.
    pub grades: Vec<(String, Grade)>,
}

/// A part in which the learner does something.
trait Working: Render + EventEmitter<Act> {
    /// Brings the part up to date with what is saved. This is called after every
    /// deed: one that is not in `known` could not be kept, and the part is open again.
    fn show(&mut self, known: &Known, cx: &mut Context<Self>)
    where
        Self: Sized;
}

/// One document of a lesson.
pub struct Activity {
    known: Known,
    parts: Vec<Part>,
    /// What the learner did and nobody has kept yet. A button that is pressed twice does nothing twice.
    waiting: Vec<Act>,
    /// Why the last deed was not kept.
    trouble: Option<SharedString>,
}

impl EventEmitter<Act> for Activity {}

impl Activity {
    pub fn new(known: Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let document = known.work.document.clone();
        let parts = document.nodes.iter().map(|node| Part::new(node, &known, window, cx)).collect();
        Self { known, parts, waiting: Vec::new(), trouble: None }
    }

    /// Shows what is saved now.
    pub fn take(&mut self, known: Known, cx: &mut Context<Self>) {
        (self.known, self.trouble) = (known, None);
        self.show_all(cx);
    }

    /// Says why the last deed was not kept. The learner's work is still there, and can be sent again.
    pub fn refuse(&mut self, reason: SharedString, cx: &mut Context<Self>) {
        self.trouble = Some(reason);
        self.show_all(cx);
    }

    fn show_all(&mut self, cx: &mut Context<Self>) {
        self.waiting.clear();
        for part in &self.parts {
            if let Part::Live { show, .. } = part {
                show(&self.known, cx);
            }
        }
        cx.notify();
    }
}

enum Part {
    /// Nothing can be done with it, so it is drawn from the document.
    Still,
    Live {
        view: AnyView,
        show: Show,
    },
}

/// [`Working::show`] of a view, whatever kind it is.
type Show = Box<dyn Fn(&Known, &mut App)>;

impl Part {
    fn new(node: &Node, known: &Known, window: &mut Window, cx: &mut Context<Activity>) -> Self {
        match node {
            Node::Question(question) => {
                Self::live(cx.new(|cx| QuestionView::alone(question.clone(), known, window, cx)), cx)
            }
            Node::Quiz(quiz) => Self::live(cx.new(|cx| QuizView::new(quiz.clone(), known, window, cx)), cx),
            _ => Self::Still,
        }
    }

    fn live<V: Working>(view: Entity<V>, cx: &mut Context<Activity>) -> Self {
        cx.subscribe(&view, |activity, _, act: &Act, cx| {
            if !activity.waiting.contains(act) {
                activity.waiting.push(act.clone());
                activity.trouble = None;
                cx.emit(act.clone());
                cx.notify();
            }
        })
        .detach();
        let shown = view.clone();
        let show = move |known: &Known, cx: &mut App| shown.update(cx, |view, cx| view.show(known, cx));
        Self::Live { view: view.into(), show: Box::new(show) }
    }

    fn draw(&self, node: &Node, cx: &App) -> AnyElement {
        match (self, node) {
            (Self::Live { view, .. }, _) => view.clone().into_any_element(),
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
        let parts = self.parts.iter().zip(&self.known.work.document.nodes).map(|(part, node)| part.draw(node, cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .children(parts.collect::<Vec<_>>())
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)))
    }
}
