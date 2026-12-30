//! Everything that a checkpoint can ask, with the controls to answer it. The same boards stand in the lessons and in
//! practice: a question, statements to put in order, arrows to draw, files to choose.

use std::rc::Rc;

use gpui::{AnyElement, App, AppContext as _, Context, Entity, IntoElement, Subscription, Window};
use keating_screen_codebases::Go;
use serde_json::Value;

use crate::{
    arrange::ArrangeBoard,
    data::{Task, Told},
    impact::ImpactBoard,
    quiz::QuestionBoard,
    wire::WireBoard,
};

/// What a board tells of the learner.
pub(crate) enum BoardEvent {
    Changed,
    /// Enter was pressed on an answer that is complete.
    Confirmed,
    HintOpened,
}

#[derive(Clone)]
pub(crate) enum Board {
    Question(Entity<QuestionBoard>),
    Arrange(Entity<ArrangeBoard>),
    Wire(Entity<WireBoard>),
    Impact(Entity<ImpactBoard>),
}

/// Does the same with whatever board it is.
macro_rules! each {
    ($board:expr, $entity:ident => $act:expr) => {
        match $board {
            Board::Question($entity) => $act,
            Board::Arrange($entity) => $act,
            Board::Wire($entity) => $act,
            Board::Impact($entity) => $act,
        }
    };
}

impl Board {
    /// Nothing for a step that has no board.
    pub(crate) fn new(task: &Task, go: &Go, window: &mut Window, cx: &mut App) -> Option<Self> {
        Some(match task {
            Task::Question(task) => Self::Question(cx.new(|cx| QuestionBoard::new(task.clone(), window, cx))),
            Task::Arrange(task) => Self::Arrange(cx.new(|cx| ArrangeBoard::new(task.clone(), cx))),
            Task::Wire(task) => Self::Wire(cx.new(|_| WireBoard::new(task.clone(), go.clone()))),
            Task::Impact(task) => Self::Impact(cx.new(|_| ImpactBoard::new(task.clone(), go.clone()))),
            _ => return None,
        })
    }

    /// The answer as the web app writes it, or nothing while it is not complete.
    pub(crate) fn answer(&self, cx: &App) -> Option<Value> {
        each!(self, board => board.read(cx).answer(cx))
    }

    /// Whether the answer can be changed no more.
    pub(crate) fn lock(&self, is_locked: bool, cx: &mut App) {
        each!(self, board => board.update(cx, |board, cx| board.lock(is_locked, cx)));
    }

    /// Marks what is right and what is not.
    pub(crate) fn mark(&self, told: &Rc<Told>, cx: &mut App) {
        each!(self, board => board.update(cx, |board, cx| board.mark(told.clone(), cx)));
    }

    /// Gives it the keyboard, so that a letter chooses at once.
    pub(crate) fn focus(&self, window: &mut Window, cx: &mut App) -> bool {
        let Self::Question(board) = self else { return false };
        board.update(cx, |board, cx| board.focus(window, cx))
    }

    pub(crate) fn element(&self) -> AnyElement {
        each!(self, board => board.clone().into_any_element())
    }

    pub(crate) fn hear<T: 'static>(
        &self,
        hear: fn(&mut T, &BoardEvent, &mut Window, &mut Context<T>),
        window: &mut Window,
        cx: &mut Context<T>,
    ) -> Subscription {
        each!(self, board => cx.subscribe_in(board, window, move |this, _, event: &BoardEvent, window, cx| {
            hear(this, event, window, cx);
        }))
    }
}
