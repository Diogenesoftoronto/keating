//! What there is to do in a step, from the asking to what is said about it: a board that is answered and settled, a
//! chain of calls to follow, an explanation to give, cards to turn over.

use std::rc::Rc;

use gpui::{
    AnyElement, App, AppContext as _, Context, Entity, EventEmitter, FocusHandle, IntoElement, Render, SharedString,
    Subscription, Task as Doing, Window, div, prelude::*, px,
};
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, rem};
use keating_screen_codebases::{Study, blocks::Page};
use serde_json::{Value, json};

use crate::{
    board::{Board, BoardEvent},
    cards::CardsStep,
    data::{Task, Told},
    explain::ExplainStep,
    learn::learn,
    parts::{doors, link, room, soft},
    trace::TraceStep,
    verdict::{Ways, verdict},
};

/// The learner is done with it and goes on.
pub(crate) struct Onward;

/// The question was judged: what it was worth, from 0 to 1.
pub(crate) struct Judged(pub f64);

/// What stands around the thing to do.
#[derive(Clone)]
pub(crate) struct Around {
    /// The words of the button that leads on.
    pub next: SharedString,
    /// It was answered on another day, and is asked again.
    pub rested: Option<String>,
    /// How it was answered a short while ago.
    pub before: Option<Rc<Told>>,
    pub is_done: bool,
}

/// Which record an answer goes into.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Desk {
    Course,
    Practice,
}

/// Something to answer, once, and then what settles it.
pub(crate) struct AskedCard {
    study: Entity<Study>,
    desk: Desk,
    task: Task,
    around: Around,
    board: Option<Board>,
    told: Option<Rc<Told>>,
    /// It was asked once more, so the answer of an earlier visit is no longer shown.
    is_again: bool,
    is_hint_open: bool,
    is_saving: bool,
    trouble: Option<SharedString>,
    /// The verdict gets the keyboard.
    keyboard: FocusHandle,
    _hearing: Option<Subscription>,
    _saving: Option<Doing<()>>,
}

impl EventEmitter<Onward> for AskedCard {}
impl EventEmitter<Judged> for AskedCard {}

impl AskedCard {
    pub(crate) fn new(
        study: &Entity<Study>,
        desk: Desk,
        task: Task,
        around: Around,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut card = Self {
            study: study.clone(),
            desk,
            told: around.before.clone(),
            task,
            around,
            board: None,
            is_again: false,
            is_hint_open: false,
            is_saving: false,
            trouble: None,
            keyboard: cx.focus_handle(),
            _hearing: None,
            _saving: None,
        };
        card.set_up(window, cx);
        card
    }

    fn set_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let go = Study::goes(&self.study);
        self.board = Board::new(&self.task, &go, window, cx);
        self._hearing = self.board.as_ref().map(|board| {
            let hear = |card: &mut Self, event: &BoardEvent, window: &mut Window, cx: &mut Context<Self>| match event {
                BoardEvent::Changed => cx.notify(),
                BoardEvent::Confirmed => card.answer(true, window, cx),
                BoardEvent::HintOpened => {
                    let id = card.task.id().to_owned();
                    card.study.update(cx, |study, _| study.help().hint(&id));
                }
            };
            board.hear(hear, window, cx)
        });
        if let (Some(board), Some(told)) = (&self.board, &self.told) {
            board.mark(told, cx);
        }
    }

    /// The page around it is another one now: the next step may have other words.
    pub(crate) fn set_around(&mut self, around: Around, cx: &mut Context<Self>) {
        self.around = around;
        cx.notify();
    }

    pub(crate) fn focus(&self, window: &mut Window, cx: &mut App) -> bool {
        self.told.is_none() && self.board.as_ref().is_some_and(|board| board.focus(window, cx))
    }

    fn answer(&mut self, is_known: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(board) = self.board.clone().filter(|_| !self.is_saving && self.told.is_none()) else { return };
        let answer = if is_known { board.answer(cx) } else { None };
        if is_known && answer.is_none() {
            return;
        }
        let id = self.task.id().to_owned();
        let help = self.study.read(cx).help_since(&id);
        let mut deed = json!({ "help": help });
        if let Some(answer) = answer {
            deed["answer"] = answer;
        }
        let deed = match self.desk {
            Desk::Practice => {
                deed["question"] = id.clone().into();
                deed
            }
            Desk::Course => {
                (deed["did"], deed["step"]) = ("answer".into(), id.clone().into());
                json!({ "course": deed })
            }
        };
        (self.is_saving, self.trouble) = (true, None);
        board.lock(true, cx);
        let learning = learn(&self.study, deed, cx);
        self._saving = Some(cx.spawn_in(window, async move |this, cx| {
            let learnt = learning.await;
            this.update_in(cx, |card, window, cx| {
                card.is_saving = false;
                match learnt.map(|learnt| learnt.told) {
                    Ok(Some(told)) => {
                        card.study.update(cx, |study, _| study.help().settle(&id));
                        let told = Rc::new(told);
                        board.mark(&told, cx);
                        cx.emit(Judged(told.credit));
                        card.told = Some(told);
                        window.focus(&card.keyboard, cx);
                    }
                    Ok(None) => {
                        board.lock(false, cx);
                        card.trouble = Some("Your answer could not be judged. Try it again.".into());
                    }
                    Err(failure) => {
                        board.lock(false, cx);
                        card.trouble = Some(sentence(failure, "Your answer could not be saved. Try it again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let id = self.task.id().to_owned();
        // The answer was there to be read, so giving it back says nothing yet.
        self.study.update(cx, |study, _| study.help().reveal(&id));
        (self.told, self.is_again, self.is_hint_open, self.trouble) = (None, true, false, None);
        self.set_up(window, cx);
        if !self.focus(window, cx) {
            window.focus(&self.keyboard, cx);
        }
        cx.notify();
    }

    fn hint(&self) -> Option<&str> {
        match &self.task {
            Task::Impact(task) => task.hint.as_deref(),
            _ => None,
        }
    }

    /// The buttons before there is an answer.
    fn asking(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let is_ready = self.board.as_ref().is_some_and(|board| board.answer(cx).is_some());
        let has_hint = self.hint().is_some() && !self.is_hint_open;
        doors()
            .child(
                button("check", "Check")
                    .primary()
                    .disabled(!is_ready || self.is_saving)
                    .on_click(cx.listener(|card, _, window, cx| card.answer(true, window, cx))),
            )
            .child(
                button("not-known", "I don't know")
                    .ghost()
                    .disabled(self.is_saving)
                    .on_click(cx.listener(|card, _, window, cx| card.answer(false, window, cx))),
            )
            .when(has_hint, |this| {
                this.child(button("hint", "Give me a hint").ghost().glyph(Glyph::Bulb).on_click(cx.listener(
                    |card, _, _, cx| {
                        let id = card.task.id().to_owned();
                        card.study.update(cx, |study, _| study.help().hint(&id));
                        card.is_hint_open = true;
                        cx.notify();
                    },
                )))
            })
    }
}

/// Above something that was answered on another day: its answer stays away until the learner has tried.
pub(crate) fn asked_again<T: EventEmitter<Onward>>(says: &str, cx: &mut Context<T>) -> impl IntoElement + use<T> {
    let on = link("go-on", "go on", cx.listener(|_, _, _, cx| cx.emit(Onward)), cx);
    div()
        .flex()
        .flex_wrap()
        .items_baseline()
        .gap_x(rem(0.24))
        .ui(0.5769, cx)
        .text_color(cx.colours().ink_faint)
        .child(says.to_owned())
        .child(on)
}

impl Render for AskedCard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let rested = self.around.rested.clone().filter(|_| self.told.is_none() && !self.is_again);
        let rested = rested.map(|says| asked_again(&says, cx).into_any_element());
        let hint = self.hint().filter(|_| self.is_hint_open && self.told.is_none()).map(|hint| {
            let words = soft(hint, 0.625, cx);
            words.pl(rem(0.53)).border_l_2().border_color(of.amber).into_any_element()
        });
        let below: AnyElement = match self.told.clone() {
            None => self.asking(cx).into_any_element(),
            Some(told) => {
                let page = Page::new(
                    format!("told {}", self.task.id()),
                    Study::goes(&self.study),
                    room(window, 0.0, crate::parts::WIDEST),
                )
                .note();
                let label = if matches!(self.task, Task::Question(_)) { "Answer it again" } else { "Do it again" };
                let ways = Ways {
                    next: self.around.next.clone(),
                    on_next: Box::new(cx.listener(|_, _, _, cx| cx.emit(Onward))),
                    // In a round it comes back on its day.
                    again: (self.desk == Desk::Course)
                        .then(|| (label, Box::new(cx.listener(|card, _, window, cx| card.again(window, cx))) as _)),
                };
                verdict(&told, &self.keyboard, &page, ways, window, cx).into_any_element()
            }
        };
        div()
            .when(self.told.is_none(), |this| this.track_focus(&self.keyboard))
            .flex()
            .flex_col()
            .gap(rem(0.72))
            .w_full()
            .children(rested)
            .children(self.board.as_ref().map(Board::element))
            .children(hint)
            .child(below)
            .children(self.trouble.clone().map(|trouble| alarm(trouble, cx).pt(px(0.0))))
    }
}

/* Every kind of thing to do */

#[derive(Clone)]
pub(crate) enum Work {
    Asked(Entity<AskedCard>),
    Trace(Entity<TraceStep>),
    Explain(Entity<ExplainStep>),
    Cards(Entity<CardsStep>),
}

impl Work {
    /// Nothing for what is only read, which the page draws itself.
    pub(crate) fn new(
        study: &Entity<Study>,
        task: &Task,
        around: Around,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<Self> {
        Some(match task {
            Task::Question(_) | Task::Arrange(_) | Task::Wire(_) | Task::Impact(_) => {
                Self::Asked(cx.new(|cx| AskedCard::new(study, Desk::Course, task.clone(), around, window, cx)))
            }
            Task::Trace(trace) => {
                Self::Trace(cx.new(|cx| TraceStep::new(study, trace.clone(), around, window, cx)))
            }
            Task::Explain(explain) => {
                Self::Explain(cx.new(|cx| ExplainStep::new(study, explain.clone(), around, window, cx)))
            }
            Task::Cards(cards) => Self::Cards(cx.new(|cx| CardsStep::new(study, cards.clone(), around, cx))),
            Task::Try(_) | Task::Change { .. } | Task::Account(_) | Task::Read(_) => return None,
        })
    }

    pub(crate) fn set_around(&self, around: Around, cx: &mut App) {
        match self {
            Self::Asked(card) => card.update(cx, |card, cx| card.set_around(around, cx)),
            Self::Trace(card) => card.update(cx, |card, cx| card.set_around(around, cx)),
            Self::Explain(card) => card.update(cx, |card, cx| card.set_around(around, cx)),
            Self::Cards(card) => card.update(cx, |card, cx| card.set_around(around, cx)),
        }
    }

    /// Gives it the keyboard when there is something to choose or to write. False when there is not.
    pub(crate) fn focus(&self, window: &mut Window, cx: &mut App) -> bool {
        match self {
            Self::Asked(card) => card.update(cx, |card, cx| card.focus(window, cx)),
            Self::Trace(card) => card.update(cx, |card, cx| card.focus(window, cx)),
            Self::Explain(card) => card.update(cx, |card, cx| card.focus(window, cx)),
            Self::Cards(_) => false,
        }
    }

    pub(crate) fn element(&self) -> AnyElement {
        match self {
            Self::Asked(card) => card.clone().into_any_element(),
            Self::Trace(card) => card.clone().into_any_element(),
            Self::Explain(card) => card.clone().into_any_element(),
            Self::Cards(card) => card.clone().into_any_element(),
        }
    }

    pub(crate) fn hear<T: 'static>(&self, go_on: fn(&mut T, &mut Context<T>), cx: &mut Context<T>) -> Subscription {
        match self {
            Self::Asked(card) => cx.subscribe(card, move |this, _, _: &Onward, cx| go_on(this, cx)),
            Self::Trace(card) => cx.subscribe(card, move |this, _, _: &Onward, cx| go_on(this, cx)),
            Self::Explain(card) => cx.subscribe(card, move |this, _, _: &Onward, cx| go_on(this, cx)),
            Self::Cards(card) => cx.subscribe(card, move |this, _, _: &Onward, cx| go_on(this, cx)),
        }
    }
}

/// A deed in the course, for the reader.
pub(crate) fn deed(did: &str, step: &str, more: Value) -> Value {
    let mut deed = json!({ "did": did, "step": step });
    if let (Some(deed), Value::Object(more)) = (deed.as_object_mut(), more) {
        deed.extend(more);
    }
    json!({ "course": deed })
}
