//! One answer of the tutor, as a screen draws it: text, activities, thoughts and
//! the tools it used, also while it is still arriving.

use std::{borrow::Cow, rc::Rc};

use gpui::{AppContext as _, Context, Entity, SharedString, WeakEntity, base::TextViewState};
use keating_contracts::{
    message::{Message, Part as Piece, StopReason},
    openui::{
        self, Activity, Header, Problem, Scope, State,
        shown::Source,
        tags::{self, Tag},
    },
    page::Page,
    review_notice::Notice,
    time,
};
use keating_kit::{prose_state, set_prose};
use keating_tutor::answer::Change;
use serde_json::Value;

use crate::{Citations, Exercise, Lesson};

/// Where an answer stands.
pub(crate) struct Standing {
    pub lesson: WeakEntity<Lesson>,
    /// The name of the lesson.
    pub session: String,
    /// The place of the answer among the messages.
    pub index: usize,
    pub citations: Option<Rc<dyn Citations>>,
}

/// What the learner sees of an answer, from top to bottom.
pub enum Shown {
    Prose(Entity<TextViewState>),
    Activity(Entity<Exercise>),
    /// An activity that is still being written.
    Arriving,
    /// An activity that cannot be shown.
    Failed,
    /// What the tutor thought before it answered. Closed until the learner opens it.
    Thoughts(Entity<TextViewState>),
    Tool(ToolUse),
    /// The tutor wrote it in HTML, for the learner's browser.
    Page(Rc<Page>),
}

/// The tutor uses one of its tools.
#[derive(Clone, Debug)]
pub struct ToolUse {
    pub id: SharedString,
    pub name: SharedString,
    pub arguments: Value,
    /// What came back. Nothing while the tool is at work.
    pub result: Option<Message>,
    /// The page that the tutor made with it.
    pub page: Option<Rc<Page>>,
}

/// These tools bring a page of the tutor. What others bring can come from strangers, who may not speak for the tutor.
const PAGE_TOOLS: [&str; 2] = ["interactive_page", "animate"];

pub struct Reply {
    message: Message,
    /// The lesson that it is a part of.
    lesson: WeakEntity<Lesson>,
    citations: Option<Rc<dyn Citations>>,
    scope: Scope,
    is_arriving: bool,
    /// For each piece of the message what is shown of it.
    pieces: Vec<Vec<Shown>>,
    /// How far the texts were read. One for each piece of the message, empty for one that is not a text.
    readers: Vec<Option<openui::Reply>>,
}

impl Reply {
    /// An answer of a saved lesson, or one that begins.
    pub(crate) fn new(message: Message, stands: Standing, is_arriving: bool, cx: &mut Context<Self>) -> Self {
        let Standing { lesson, session, index, citations } = stands;
        let scope = Scope::reply(session, index, message.timestamp());
        let mut reply =
            Self { message, lesson, citations, scope, is_arriving, pieces: Vec::new(), readers: Vec::new() };
        reply.read_all(cx);
        reply
    }

    pub fn message(&self) -> &Message {
        &self.message
    }

    /// Its name as the source of a quote.
    pub fn name(&self) -> &str {
        self.message.get("id").as_str().filter(|id| !id.is_empty()).unwrap_or(&self.scope.message)
    }

    pub fn is_arriving(&self) -> bool {
        self.is_arriving
    }

    /// The learner stopped the tutor before it was done.
    pub fn was_stopped(&self) -> bool {
        !self.is_arriving && self.message.stop_reason() == Some(StopReason::Aborted)
    }

    pub fn shown(&self) -> impl Iterator<Item = &Shown> {
        self.pieces.iter().flatten()
    }

    pub(crate) fn exercises(&self) -> impl Iterator<Item = &Entity<Exercise>> {
        self.shown().filter_map(|shown| if let Shown::Activity(exercise) = shown { Some(exercise) } else { None })
    }

    /// The activities that could not be shown, with the reason for the tutor.
    pub(crate) fn failed(&self) -> impl Iterator<Item = (&Header, &Problem)> {
        let parts = self.readers.iter().flatten().flat_map(openui::Reply::parts);
        parts.filter_map(|part| match part {
            openui::Part::Activity(Activity { header, state: State::Failed(problem), .. }) => Some((header, problem)),
            _ => None,
        })
    }

    /// Whether there is anything to read yet.
    pub fn is_empty(&self) -> bool {
        self.shown().next().is_none()
    }

    /// Pages that the provider's own search found for this answer.
    pub fn sources(&self) -> impl Iterator<Item = &Source> {
        self.readers.iter().flatten().flat_map(|reader| &reader.shown().sources)
    }

    /// Says that the answer was not fully checked, or that it was held back.
    pub fn notice(&self) -> Option<&Notice> {
        self.readers.iter().flatten().find_map(|reader| reader.shown().notice.as_ref())
    }

    /// The answer as text, without its activities, for the clipboard.
    pub fn text(&self) -> String {
        self.message.texts().map(openui::prose).collect::<Vec<_>>().join("\n\n")
    }

    /// Makes a change that the tutor reports.
    pub fn change(&mut self, change: &Change, cx: &mut Context<Self>) {
        change.apply(&mut self.message);
        match change {
            Change::Text(at, more) => {
                if let Some(Some(reader)) = self.readers.get_mut(*at) {
                    reader.push(more);
                }
                self.show(*at, cx);
            }
            Change::Thinking(at, more) => {
                if let Some(Shown::Thoughts(text)) = self.pieces.get(*at).and_then(|piece| piece.first()) {
                    text.update(cx, |text, cx| text.push_str(more, cx));
                }
            }
            Change::TextStarted(at) | Change::ThinkingStarted(at) | Change::ToolCallStarted(at, ..) => {
                self.begin(*at, cx);
            }
            Change::ToolCallEnded(at, arguments) => {
                if let Some(Shown::Tool(tool)) = self.pieces.get_mut(*at).and_then(|piece| piece.first_mut()) {
                    tool.arguments = arguments.clone();
                }
            }
            Change::TextEnded(_) | Change::ThinkingEnded(_) | Change::ToolCall(..) | Change::Spent(_) => return,
        }
        cx.notify();
    }

    /// From now on its references lead to the screen that has just been opened beside it.
    pub(crate) fn cite_with(&mut self, citations: Option<Rc<dyn Citations>>, cx: &mut Context<Self>) {
        self.citations = citations;
        self.cite_again(cx);
    }

    /// Asks for the links in its texts again, because the screen beside it knows more of them now.
    pub(crate) fn cite_again(&mut self, cx: &mut Context<Self>) {
        for at in 0..self.pieces.len() {
            self.show(at, cx);
        }
        cx.notify();
    }

    /// Takes the whole answer in the place of what arrived.
    pub fn finish(&mut self, message: Message, cx: &mut Context<Self>) {
        self.is_arriving = false;
        // Mostly only the end is new, and what the learner sees can stay as it is.
        let is_same = message.parts().count() == self.readers.len()
            && message.texts().eq(self.message.texts())
            && message.parts().zip(self.message.parts()).all(|(new, old)| {
                matches!(
                    (new, old),
                    (Piece::Text(_), Piece::Text(_))
                        | (Piece::Thinking(_), Piece::Thinking(_))
                        | (Piece::ToolCall(_), Piece::ToolCall(_))
                )
            });
        self.message = message;
        if is_same {
            for at in 0..self.readers.len() {
                if let Some(reader) = &mut self.readers[at] {
                    reader.finish();
                    self.show(at, cx);
                }
            }
        } else {
            self.read_all(cx);
        }
        cx.notify();
    }

    /// Puts what a tool gave back to its call. False when the call is not in this answer.
    pub fn take_result(&mut self, result: &Message, cx: &mut Context<Self>) -> bool {
        let (id, _) = result.answered_call();
        let call = self.pieces.iter_mut().flatten().find_map(|shown| match shown {
            Shown::Tool(tool) if tool.id == id => Some(tool),
            _ => None,
        });
        let Some(tool) = call else { return false };
        tool.result = Some(result.clone());
        if PAGE_TOOLS.contains(&&*tool.name) {
            let page = result.texts().flat_map(tags::split).find_map(|part| match part {
                tags::Part::Tag(tag) => Page::of_tag(&tag),
                tags::Part::Text(_) => None,
            });
            tool.page = page.map(Rc::new);
        }
        cx.notify();
        true
    }

    fn read_all(&mut self, cx: &mut Context<Self>) {
        let results: Vec<_> = self
            .pieces
            .drain(..)
            .flatten()
            .filter_map(|shown| match shown {
                Shown::Tool(ToolUse { result: Some(result), .. }) => Some(result),
                _ => None,
            })
            .collect();
        self.readers.clear();
        for at in 0..self.message.parts().count() {
            self.begin(at, cx);
        }
        for result in results {
            self.take_result(&result, cx);
        }
    }

    /// Begins with a piece of the message that is new here.
    fn begin(&mut self, at: usize, cx: &mut Context<Self>) {
        let Some(piece) = self.message.parts().nth(at) else { return };
        let (reader, shown) = match piece {
            Piece::Text(text) => {
                let written_at = self.message.timestamp().and_then(time::format).unwrap_or_default();
                let mut reader = openui::Reply::new(self.scope.clone(), written_at, crate::clock::local);
                reader.push(text);
                if !self.is_arriving {
                    reader.finish();
                }
                (Some(reader), Vec::new())
            }
            Piece::Thinking(text) => (None, vec![Shown::Thoughts(cx.new(|cx| prose_state(text, cx)))]),
            Piece::ToolCall(call) => {
                let tool = ToolUse {
                    id: call.id.to_owned().into(),
                    name: call.name.to_owned().into(),
                    arguments: call.arguments.clone(),
                    result: None,
                    page: None,
                };
                (None, vec![Shown::Tool(tool)])
            }
            _ => (None, Vec::new()),
        };
        self.readers.push(reader);
        self.pieces.push(shown);
        self.show(at, cx);
    }

    /// Brings what is shown of a text up to date. Parts that did not change stay
    /// the same, with what the learner selected in them.
    fn show(&mut self, at: usize, cx: &mut Context<Self>) {
        let (Some(Some(reader)), Some(piece)) = (self.readers.get(at), self.pieces.get_mut(at)) else { return };
        let mut before = std::mem::take(piece).into_iter();
        let written_at = self.message.timestamp();
        let show = |part: &openui::Part| {
            let page = match part {
                // Most cards of older versions name saved work. The screen for that work shows them, and nothing is here.
                openui::Part::Tag { kind, payload } => Some(Page::of_tag(&Tag { kind: *kind, payload })?),
                _ => None,
            };
            let old = before.next();
            Some(match part {
                openui::Part::Text(text) => {
                    let cited = self.citations.as_ref().map(|citations| citations.link(text, written_at));
                    let text = cited.unwrap_or(Cow::Borrowed(text));
                    match old {
                        Some(Shown::Prose(state)) => {
                            state.update(cx, |state, cx| set_prose(state, &text, cx));
                            Shown::Prose(state)
                        }
                        _ => Shown::Prose(cx.new(|cx| prose_state(&text, cx))),
                    }
                }
                openui::Part::Activity(activity @ Activity { state: State::Ready(_), .. }) => match old {
                    Some(Shown::Activity(exercise)) if is_same(exercise.read(cx).activity(), activity) => {
                        Shown::Activity(exercise)
                    }
                    _ => {
                        let (session, lesson) = (&self.scope.session, self.lesson.clone());
                        Shown::Activity(cx.new(|cx| Exercise::new(activity.clone(), session, lesson, cx)))
                    }
                },
                openui::Part::Activity(Activity { state: State::Arriving, .. }) => Shown::Arriving,
                openui::Part::Activity(Activity { state: State::Failed(_), .. }) => Shown::Failed,
                openui::Part::Tag { .. } => Shown::Page(page?.into()),
            })
        };
        *piece = reader.parts().iter().filter_map(show).collect();
    }
}

fn is_same(one: &Activity, other: &Activity) -> bool {
    one.header == other.header && one.source == other.source
}
