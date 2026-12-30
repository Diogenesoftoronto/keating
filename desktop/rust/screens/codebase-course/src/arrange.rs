//! The statements of a function, to be dragged or stepped into the order they run in.

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use gpui::{
    App, Bounds, Context, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, Pixels, Render, Role, SharedString, Window, base, canvas, div, prelude::*, px,
};
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, Glyph, icon, icon_button, named, rem};
use serde_json::{Value, json};

use crate::{
    board::BoardEvent,
    data::{Arrange, Told},
    excerpt::snippet,
    parts::{prompt, remark},
};

pub(crate) struct ArrangeBoard {
    task: Arrange,
    /// The ids of the statements from top to bottom.
    order: Vec<String>,
    lifted: Option<String>,
    /// Where each place of the list was drawn. Empty after a move, until it is drawn again.
    rows: Rc<RefCell<HashMap<usize, Bounds<Pixels>>>>,
    grips: HashMap<String, FocusHandle>,
    said: SharedString,
    told: Option<Rc<Told>>,
    is_locked: bool,
}

impl EventEmitter<BoardEvent> for ArrangeBoard {}

impl ArrangeBoard {
    pub(crate) fn new(task: Arrange, cx: &mut Context<Self>) -> Self {
        let order: Vec<_> = task.blocks.iter().map(|block| block.id.clone()).collect();
        let grips = order.iter().map(|id| (id.clone(), cx.focus_handle().tab_stop(true))).collect();
        let said = "Drag the statements, or move them with the arrow keys.".into();
        Self { task, order, lifted: None, rows: Rc::default(), grips, said, told: None, is_locked: false }
    }

    pub(crate) fn answer(&self, _: &App) -> Option<Value> {
        Some(json!({ "kind": "arrange", "order": self.order }))
    }

    pub(crate) fn lock(&mut self, is_locked: bool, cx: &mut Context<Self>) {
        (self.is_locked, self.lifted) = (is_locked, None);
        cx.notify();
    }

    pub(crate) fn mark(&mut self, told: Rc<Told>, cx: &mut Context<Self>) {
        // Something that was answered on another visit opens with the statements where they belong.
        if told.says.starts_with("You ")
            && let Some(order) = &told.order
        {
            self.order.clone_from(order);
        }
        self.told = Some(told);
        self.lock(true, cx);
    }

    fn put(&mut self, from: usize, to: usize, cx: &mut Context<Self>) {
        if self.is_locked || from == to || to >= self.order.len() {
            return;
        }
        let id = self.order.remove(from);
        self.order.insert(to, id);
        self.rows.borrow_mut().clear();
        self.said = format!("Now in place {} of {}.", to + 1, self.order.len()).into();
        cx.emit(BoardEvent::Changed);
        cx.notify();
    }

    fn press(&mut self, id: &str, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let Some(at) = self.order.iter().position(|one| one == id) else { return };
        match event.keystroke.key.as_str() {
            "up" if at > 0 => self.put(at, at - 1, cx),
            "down" => self.put(at, at + 1, cx),
            "up" => {}
            _ => return,
        }
        cx.stop_propagation();
    }

    /// Moves the statement past a neighbour once the pointer has crossed the middle of that one.
    fn drag(&mut self, event: &MouseMoveEvent, cx: &mut Context<Self>) {
        let Some(lifted) = &self.lifted else { return };
        if event.pressed_button != Some(MouseButton::Left) {
            self.lifted = None;
            return cx.notify();
        }
        let Some(at) = self.order.iter().position(|one| one == lifted) else { return };
        let middle = |place: usize| self.rows.borrow().get(&place).map(|bounds| bounds.center().y);
        let above = at.checked_sub(1).and_then(middle);
        let below = middle(at + 1);
        if above.is_some_and(|above| event.position.y < above) {
            self.put(at, at - 1, cx);
        } else if below.is_some_and(|below| event.position.y > below) {
            self.put(at, at + 1, cx);
        }
    }

    fn statement(&self, at: usize, id: &str, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let block = self.task.blocks.iter().find(|block| block.id == id);
        let rows = block.map(|block| block.rows.as_slice()).unwrap_or_default();
        let count = self.order.len();
        let fits =
            self.told.as_ref().and_then(|told| told.order.as_ref()).map(|order| order.get(at) == self.order.get(at));
        let is_lifted = self.lifted.as_deref() == Some(id);
        let words = rows.iter().map(crate::data::CodeRow::text).collect::<Vec<_>>().join(" ");
        let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
        let (edge, says) = match fits {
            Some(true) => (of.green_deep, ", in its place"),
            Some(false) => (of.red, ", belongs elsewhere"),
            None if is_lifted => (of.ink, ""),
            None => (of.line, ""),
        };
        let handle = match fits {
            Some(fits) => {
                let (glyph, colour) = if fits { (Glyph::Check, of.green_deep) } else { (Glyph::X, of.red) };
                div()
                    .flex()
                    .flex_none()
                    .justify_center()
                    .w(rem(1.3))
                    .pt(rem(0.4))
                    .text_color(colour)
                    .child(icon(glyph).size(13.0))
                    .into_any_element()
            }
            None => {
                let (pressed, lifting) = (id.to_owned(), id.to_owned());
                let name = format!("Statement {} of {count}. Move it with the up and down arrow keys", at + 1);
                base::Button::new(SharedString::from(format!("grip {id}")))
                    .accessibility_label(name)
                    .disabled(self.is_locked)
                    .when_some(self.grips.get(id), |this, grip| this.track_focus(grip))
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .w(rem(1.3))
                    .text_color(of.ink_faint)
                    .map(|this| if is_lifted { this.cursor_grabbing() } else { this.cursor_grab() })
                    .hover(|style| style.text_color(of.ink))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_key_down(cx.listener(move |board, event, _, cx| board.press(&pressed, event, cx)))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |board, _: &MouseDownEvent, _, cx| {
                            if !board.is_locked {
                                board.lifted = Some(lifting.clone());
                                cx.notify();
                            }
                        }),
                    )
                    .child(icon(Glyph::Grip).size(14.0))
                    .into_any_element()
            }
        };
        let step = |down: bool| {
            let (glyph, label) = if down { (Glyph::Chev, "Move it down") } else { (Glyph::Chevu, "Move it up") };
            let is_end = if down { at + 1 == count } else { at == 0 };
            icon_button(SharedString::from(format!("{label} {id}")), glyph, label)
                .small()
                .disabled(self.is_locked || is_end)
                .on_click(cx.listener(move |board, _, _, cx| {
                    board.put(at, if down { at + 1 } else { at.saturating_sub(1) }, cx);
                }))
        };
        let moves = fits
            .is_none()
            .then(|| div().flex().flex_none().items_center().px(rem(0.14)).child(step(false)).child(step(true)));
        let places = self.rows.clone();
        named(SharedString::from(format!("statement {id}")), Role::ListItem, format!("{}: {words}{says}", at + 1))
            .relative()
            .flex()
            .items_stretch()
            .framed(edge)
            .when(fits == Some(false), |this| this.border_dashed())
            .when(is_lifted, |this| this.raised(cx))
            .bg(of.card)
            .child(
                canvas(
                    move |bounds, _, _| {
                        places.borrow_mut().insert(at, bounds);
                    },
                    |_, (), _, _| (),
                )
                .absolute()
                .size_full(),
            )
            .child(handle)
            .child(snippet(rows, cx).flex_1().py(rem(0.34)).pr(rem(0.24)))
            .children(moves)
    }
}

impl Render for ArrangeBoard {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let fixed = |rows: &[crate::data::CodeRow], cx: &App| {
            let is_there = !rows.is_empty();
            is_there.then(|| {
                snippet(rows, cx).pl(rem(1.3)).pr(rem(0.48)).py(rem(0.1)).text_color(of.ink_soft).into_any_element()
            })
        };
        let (head, tail) = (fixed(&self.task.head, cx), fixed(&self.task.tail, cx));
        let order = self.order.clone();
        let statements: Vec<_> = order.iter().enumerate().map(|(at, id)| self.statement(at, id, cx)).collect();
        let name = format!("Statements of {}, in the order you have put them", self.task.symbol);
        let list = named("statements", Role::List, name).flex().flex_col().gap(rem(0.24)).children(statements);
        div()
            .id("arrange")
            .flex()
            .flex_col()
            .gap(rem(0.29))
            .w_full()
            .on_mouse_move(cx.listener(|board, event, _, cx| board.drag(event, cx)))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|board, _, _, cx| {
                    board.lifted = None;
                    cx.notify();
                }),
            )
            .on_mouse_up_out(MouseButton::Left, cx.listener(|board, _, _, _| board.lifted = None))
            .child(prompt(&self.task.md, cx).mb(rem(0.24)))
            .children(head)
            .child(list)
            .children(tail)
            .when(self.told.is_none(), |this| {
                this.child(remark("moved", &self.said, cx).min_h(px(18.0)).role(Role::Status).aloud())
            })
    }
}
