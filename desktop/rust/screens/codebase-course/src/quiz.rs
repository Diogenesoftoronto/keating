//! One question of the bank: its code, its words, and the controls to answer it. When the answer is a line, the code
//! itself is the control.

use std::rc::Rc;

use gpui::{Context, Entity, EventEmitter, IntoElement, Render, Subscription, Window, div, prelude::*};
use keating_activities::{QuestionEvent, QuestionView};
use keating_contracts::question::{Question, Response};
use keating_kit::{rem, warning};
use keating_screen_codebases::inline::spans;
use serde_json::{Value, json};

use crate::{
    board::BoardEvent,
    data::{QuestionTask, Told},
    excerpt::{Pick, Picking, excerpt},
    parts::{prompt, remark},
};

pub(crate) struct QuestionBoard {
    task: QuestionTask,
    /// Nothing when a line is the answer, or when this version cannot read the question.
    view: Option<Entity<QuestionView>>,
    picked: Option<u32>,
    told: Option<Rc<Told>>,
    is_locked: bool,
    _hearing: Option<Subscription>,
}

impl EventEmitter<BoardEvent> for QuestionBoard {}

impl QuestionBoard {
    pub(crate) fn new(task: QuestionTask, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let question = Question::read(&task.question).filter(|_| task.lines.is_none());
        let view = question.map(|question| cx.new(|cx| QuestionView::new(question, None, window, cx).bare()));
        let hearing = view.as_ref().map(|view| {
            cx.subscribe(view, |_, _, event: &QuestionEvent, cx| {
                cx.emit(match event {
                    QuestionEvent::Changed => BoardEvent::Changed,
                    QuestionEvent::HintOpened => BoardEvent::HintOpened,
                    QuestionEvent::Confirmed => BoardEvent::Confirmed,
                });
                cx.notify();
            })
        });
        Self { task, view, picked: None, told: None, is_locked: false, _hearing: hearing }
    }

    pub(crate) fn answer(&self, cx: &gpui::App) -> Option<Value> {
        let response = match (&self.task.lines, &self.view) {
            (Some(lines), _) => {
                let (_, choice) = lines.iter().find(|(line, _)| Some(*line) == self.picked)?;
                json!({ "questionId": self.task.question["id"], "type": "choice", "optionIds": [choice] })
            }
            (None, Some(view)) => {
                let view = view.read(cx);
                let answer = view.is_ready().then(|| view.answer())?;
                json!(Response { question_id: view.question().id.clone(), answer })
            }
            (None, None) => return None,
        };
        Some(json!({ "kind": "question", "response": response }))
    }

    pub(crate) fn lock(&mut self, is_locked: bool, cx: &mut Context<Self>) {
        self.is_locked = is_locked;
        if let Some(view) = &self.view {
            view.update(cx, |view, cx| view.set_locked(is_locked, cx));
        }
        cx.notify();
    }

    pub(crate) fn mark(&mut self, told: Rc<Told>, cx: &mut Context<Self>) {
        self.told = Some(told);
        self.lock(true, cx);
        if let Some(view) = &self.view {
            view.update(cx, |view, cx| view.set_checked(true, cx));
        }
    }

    pub(crate) fn focus(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if let Some(view) = &self.view {
            view.update(cx, |view, cx| view.focus(window, cx));
        }
        self.view.is_some()
    }

    fn pick(&mut self, line: u32, cx: &mut Context<Self>) {
        let is_choice = self.task.lines.as_ref().is_some_and(|lines| lines.iter().any(|(one, _)| *one == line));
        if is_choice && !self.is_locked {
            self.picked = Some(line);
            cx.emit(BoardEvent::Changed);
            cx.notify();
        }
    }
}

impl Render for QuestionBoard {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let asked = self.task.question["prompt"].as_str().unwrap_or_default();
        let is_sentence = self.view.as_ref().is_some_and(|view| view.read(cx).is_sentence());
        let words = (!is_sentence).then(|| prompt(&spans(asked), cx));
        let code = self.told.as_ref().and_then(|told| told.code.as_ref()).or(self.task.code.as_ref());
        let id = format!("code {}", self.task.id);
        let page = div().flex().flex_col().gap(rem(0.53)).w_full();
        if self.task.lines.is_some() {
            let board = cx.weak_entity();
            let pick: Pick = Rc::new(move |line, _, cx| {
                board.update(cx, |board, cx| board.pick(line, cx)).ok();
            });
            let picking = Picking { picked: self.picked, on_pick: (!self.is_locked).then_some(pick) };
            let says = match self.picked {
                Some(line) => format!("Line {line} chosen."),
                None => "Choose the line you think was changed.".to_owned(),
            };
            return page
                .children(words)
                .children(code.map(|code| excerpt(id, code, Some(picking), cx)))
                .children(self.told.is_none().then(|| remark("line", &says, cx).role(gpui::Role::Status)));
        }
        let unread = self.view.is_none().then(|| {
            warning("This version of Keating cannot show this question. Say that you don't know, and go on.", cx)
        });
        page.children(code.map(|code| excerpt(id, code, None, cx)))
            .children(words)
            .children(self.view.clone())
            .children(unread)
    }
}
