//! Draws what a lesson can hold besides text: questions, quizzes, flashcards, plans, goals, notes.
//!
//! An [`Activity`] is a view of one document with what the learner did in it. It
//! saves nothing and tells nobody: when the learner does something, it emits an
//! [`Act`]. The lesson saves that, tells the tutor, and gives the view what is
//! saved now. Only then a part says that it is done, so that no learner believes
//! in an answer that is not kept. Words that the learner may want to send next
//! come as an [`Ask`].
//!
//! ## A new kind
//!
//! Each kind of node has a module of its own with a GPUI view. To add one, write
//! the module, implement [`Working`] for the view, and give its node an arm in
//! [`Part::new`]. What can be done, what is saved of it and what the tutor hears
//! is decided in `keating_contracts::activity`, not here. Everything inside the
//! frame lies on wells and soft lines: no box inside a box.

mod aloud;
mod attached;
mod callout;
mod deck;
mod exam;
mod fitted;
mod frame;
mod goal;
mod group;
mod handoff;
mod interactive;
mod manipulative;
mod map;
mod memory;
mod notes;
mod outline;
mod page;
mod parts;
mod pen;
mod plan;
mod plot;
mod question;
mod quiz;
mod resource;
mod result;
mod ruler;
mod share;
mod simulation;
mod slide;
mod spans;
mod table;
mod task;

use gpui::{
    AnyElement, AnyView, App, AppContext as _, Context, Entity, EventEmitter, IntoElement, Render, SharedString,
    Window, div, prelude::*, relative,
};
use keating_contracts::{
    activity::{Deed, Work},
    document::{Lifecycle, Node, Surface},
    question::Grade,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, heading, hint, rem, still_prose, words};

/// A pen that draws in the pixels of the web app's pictures, for screens that draw as well.
pub mod drawing {
    pub use crate::{outline::*, pen::*};
}

pub use attached::{Attached, FilesChanged};
use deck::DeckView;
use exam::ExamView;
pub use frame::{Frame, frame};
use goal::GoalView;
use group::GroupView;
use handoff::HandoffView;
use manipulative::ManipulativeView;
use map::MapView;
use notes::NotesView;
pub use page::{PageCard, page_card};
use plan::PlanView;
pub use question::{QuestionEvent, QuestionView};
pub use quiz::QuizView;
use resource::ResourceView;
use simulation::SimulationView;
pub use spans::with_code;
use task::TaskView;
pub use task::{Names, names};

/// What the learner did with a part of an activity.
#[derive(Clone, Debug, PartialEq)]
pub struct Act {
    /// The part.
    pub node: String,
    pub deed: Deed,
    /// The same in a short sentence, for the tutor.
    pub sentence: String,
}

/// Words for the learner's next message. The learner reads them first, and sends them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask(pub String);

/// What is known of an activity: what the learner did in it, and what the tutor said about it.
#[derive(Clone, Debug)]
pub struct Known {
    pub work: Work,
    /// The tutor's grades, each with the name of the quiz that it belongs to.
    pub grades: Vec<(String, Grade)>,
    /// The lesson that it stands in.
    pub session: String,
}

impl Known {
    /// Whether the learner can work in it. A document that failed or was cancelled can only be read.
    pub(crate) fn is_open(&self) -> bool {
        let document = &self.work.document;
        document.is_open() && [Surface::Desktop, Surface::Web].iter().any(|on| document.supported_surfaces.contains(on))
    }

    /// Whether the learner put this part among their materials.
    pub(crate) fn is_saved(&self, node: &str) -> bool {
        self.work.done(node, |deed| *deed == Deed::SaveArtifact).is_some()
    }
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
impl EventEmitter<Ask> for Activity {}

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
            Node::Quiz(quiz) if quiz.is_exam => {
                Self::live(cx.new(|cx| ExamView::new(quiz.clone(), known, window, cx)), cx)
            }
            Node::Quiz(quiz) => Self::live(cx.new(|cx| QuizView::new(quiz.clone(), known, window, cx)), cx),
            Node::QuestionGroup(group) => Self::live(cx.new(|cx| GroupView::new(group.clone(), known, window, cx)), cx),
            Node::Goal(goal) => Self::live(cx.new(|_| GoalView::new(goal.clone(), known)), cx),
            Node::Deck(deck) => Self::live(cx.new(|cx| DeckView::new(deck.clone(), known, cx)), cx),
            Node::StudyPlan(plan) if !plan.items.is_empty() => {
                let view = cx.new(|_| PlanView::new(plan.clone(), known));
                cx.subscribe(&view, |_, _, ask: &Ask, cx| cx.emit(ask.clone())).detach();
                Self::live(view, cx)
            }
            Node::Notes(notes) => Self::live(cx.new(|cx| NotesView::new(notes.clone(), known, window, cx)), cx),
            Node::Handoff(handoff) => Self::live(cx.new(|_| HandoffView::new(handoff.clone(), known)), cx),
            Node::Task(task) if task.diagram.is_none() => {
                Self::live(cx.new(|cx| TaskView::new(task.clone(), known, window, cx)), cx)
            }
            Node::ConceptMap(map) => Self::looked_at(cx.new(|cx| MapView::new(map.clone(), cx))),
            Node::Interactive(activity) => interactive::part(activity, known, cx),
            Node::Manipulative(model) => Self::live(cx.new(|cx| ManipulativeView::new(model.clone(), known, cx)), cx),
            Node::Simulation(model) => Self::live(cx.new(|cx| SimulationView::new(model.clone(), known, cx)), cx),
            _ => ResourceView::new(node, known).map_or(Self::Still, |view| Self::live(cx.new(|_| view), cx)),
        }
    }

    /// A view that has buttons of its own, in which the learner leaves nothing that is kept.
    fn looked_at(view: impl Into<AnyView>) -> Self {
        Self::Live { view: view.into(), show: Box::new(|_, _| {}) }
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

/// Why nothing can be done in a document, for one that can only be read.
fn standing(known: &Known) -> Option<&'static str> {
    let why = match known.work.document.lifecycle {
        Lifecycle::Ready if known.is_open() => return None,
        Lifecycle::Ready => "This activity is made for another of Keating's apps. You can read it here.",
        Lifecycle::Draft | Lifecycle::Streaming => "This activity is still being prepared. You can read it already.",
        Lifecycle::Submitted => "This activity is handed in. You can still read it.",
        Lifecycle::Completed => "This activity is complete. You can still read it.",
        Lifecycle::Failed => "This activity could not finish. What you did in it is still here to read.",
        Lifecycle::Cancelled => "This activity was cancelled. What you did in it is still here to read.",
    };
    Some(why)
}

impl Render for Activity {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let document = &self.known.work.document;
        let parts = self.parts.iter().zip(&document.nodes).map(|(part, node)| part.draw(node, cx));
        let parts: Vec<_> = parts.collect();
        let (repeats_title, repeats_description) = plan::repeats(document);
        let said = |words: &Option<String>, is_repeated: bool| {
            words.clone().filter(|words| !is_repeated && !words.trim().is_empty())
        };
        let title = said(&document.title, repeats_title);
        let title = title.map(|title| heading(3, title, cx).text_size(rem(0.673)).line_height(relative(1.4)));
        let description = said(&document.description, repeats_description).map(|description| {
            words(description).ui(0.6, cx).line_height(relative(1.5)).text_color(cx.colours().ink_soft)
        });
        let can_be_retried = matches!(document.lifecycle, Lifecycle::Failed | Lifecycle::Cancelled);
        let retry = can_be_retried.then(|| {
            let act = Act { node: String::new(), deed: Deed::Retry, sentence: "Retry this interaction".to_owned() };
            button("retry", "Retry interaction")
                .small()
                .glyph(Glyph::Refresh)
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(act.clone())))
        });
        let standing = standing(&self.known)
            .map(|why| div().flex().flex_wrap().items_center().gap(rem(0.4)).child(hint(why, cx)).children(retry));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .children(title)
            .children(description)
            .children(standing)
            .children(parts)
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx)))
    }
}
