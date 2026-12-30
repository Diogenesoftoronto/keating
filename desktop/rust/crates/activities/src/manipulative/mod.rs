//! Things to count with: a number line, ten frames, blocks, fraction bars, rows of objects and a clock. With a prompt
//! the learner works with the model and sends what they made. Without one it is a picture to talk about.

mod blocks;
mod cells;
mod clock;
mod line;

use gpui::{Context, EventEmitter, FocusHandle, IntoElement, Render, Window, prelude::*, relative};
use keating_contracts::{
    activity::{Deed, keep},
    document::{
        Manipulative,
        manipulative::{Model, State, Symbol},
    },
    json,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, dress, icon_button, still_prose, words};

use crate::{
    Act, Known, Working, frame,
    memory::{Memory, Remembers},
    share::{Sharing, Words},
};

pub(crate) struct ManipulativeView {
    given: Manipulative,
    state: State,
    is_open: bool,
    /// The learner did something since this part is open.
    has_begun: bool,
    sharing: Sharing,
    memory: Memory,
    /// Every space, part or object can have the keyboard, group by group.
    cells: Vec<Vec<FocusHandle>>,
    /// How far the hands of the clock are turned, in degrees and with every full turn.
    hands: [f32; 2],
}

const FOOT: Words = Words {
    before: "Sends your answer to your tutor.",
    sent: "Sent. Your tutor will look at it.",
    there: "Your tutor has this answer.",
    refused: "Not sent yet. Your work is kept here; try again.",
    share: "Share my answer",
    shared: "Shared",
};

impl EventEmitter<Act> for ManipulativeView {}

impl Working for ManipulativeView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        self.sharing.show(known);
        cx.notify();
    }
}

impl Remembers for ManipulativeView {
    fn memory(&mut self) -> &mut Memory {
        &mut self.memory
    }

    fn written(&self) -> String {
        json::text(&self.given.keep(&self.state))
    }

    fn resume(&mut self, saved: &str) {
        self.state = self.given.resume(Some(saved));
        self.hands = clock::turned(self.hands, &self.state);
    }
}

impl ManipulativeView {
    pub(crate) fn new(given: Manipulative, known: &Known, cx: &mut Context<Self>) -> Self {
        let state = given.model.start();
        let groups = given.groups(&state).into_iter();
        let mut view = Self {
            is_open: known.is_open(),
            has_begun: false,
            sharing: Sharing::new(&given.id, |deed| matches!(deed, Deed::ShareManipulative { .. }), known),
            memory: Memory::new(keep::manipulative_key(&known.work.document.id, &given.id)),
            cells: groups.map(|group| group.cells.iter().map(|_| cx.focus_handle()).collect()).collect(),
            hands: clock::turned([0.0; 2], &state),
            given,
            state,
        };
        if view.is_task() {
            view.recall(cx);
        }
        view
    }

    /// Whether the learner is asked to do something.
    fn is_task(&self) -> bool {
        self.given.prompt.is_some()
    }

    fn change(&mut self, change: impl FnOnce(&mut State), cx: &mut Context<Self>) {
        let before = self.state.clone();
        change(&mut self.state);
        if self.state != before {
            self.hands = clock::turned(self.hands, &self.state);
            self.has_begun = true;
            self.sharing.reopen();
            self.remember(cx);
            cx.notify();
        }
    }

    fn share(&mut self, cx: &mut Context<Self>) {
        let deed = Deed::ShareManipulative { state: self.state.clone() };
        cx.emit(self.sharing.send(deed, self.given.describe(&self.state)));
        cx.notify();
    }
}

fn glyph(model: &Model) -> Glyph {
    match model {
        Model::NumberLine(_) => Glyph::Ruler,
        Model::TenFrame { .. } => Glyph::Shapes,
        Model::PlaceValue { .. } => Glyph::Layers,
        Model::FractionBars { .. } => Glyph::Pattern,
        Model::Array { .. } => Glyph::Hash,
        Model::Clock { .. } => Glyph::Clock,
    }
}

impl Render for ManipulativeView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let title = self.given.model.title();
        let brief = self.given.brief.clone().filter(|brief| !brief.trim().is_empty()).map(|brief| {
            still_prose("brief", brief, cx).ui(0.6, cx).line_height(relative(1.5)).text_color(cx.colours().ink_soft)
        });
        let prompt = self
            .given
            .prompt
            .clone()
            .map(|prompt| words(prompt).ui(0.673, cx).font_weight(dress::MEDIUM).line_height(relative(1.45)));
        let drawn = match &self.given.model {
            Model::NumberLine(line) => line::draw(self, line, window, cx),
            Model::TenFrame { filled, .. } => cells::frames(self, *filled, cx),
            Model::PlaceValue { .. } => blocks::draw(self, window, cx),
            Model::FractionBars { bars } => cells::bars(self, bars, window, cx),
            Model::Array { columns, symbol, .. } => {
                cells::objects(self, *columns as usize, symbol.unwrap_or(Symbol::Dot), cx)
            }
            Model::Clock { .. } => clock::draw(self, window, cx),
        };
        let card = frame(glyph(&self.given.model), title)
            .title(self.given.title.clone())
            .children(brief)
            .children(prompt)
            .child(drawn)
            .children(self.memory.trouble.clone().map(|trouble| alarm(trouble, cx)));
        if !self.is_task() {
            return card;
        }
        let start = self.given.model.start();
        let again = icon_button("again", Glyph::Undo, format!("Start {} again", title.to_lowercase()))
            .small()
            .disabled(!self.is_open || self.state.is_same(&start))
            .on_click(cx.listener(move |view, _, _, cx| view.change(|state| *state = start.clone(), cx)));
        let is_there = self.sharing.is_there(|deed| {
            matches!(deed, Deed::ShareManipulative { state } if state.is_same(&self.state)) //
        });
        let share = self.sharing.button(is_there, self.is_open, &FOOT);
        card.tool(again)
            .footer(self.sharing.standing(is_there, &FOOT, cx))
            .footer(share.on_click(cx.listener(|view, _, _, cx| view.share(cx))))
    }
}
