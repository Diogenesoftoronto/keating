//! Parts of the repository with some of their arrows gone. Choosing one box and then another draws an arrow between
//! them.

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use gpui::{
    AnyElement, App, Bounds, Context, EventEmitter, Hsla, IntoElement, PathBuilder, Pixels, Point, Render, Role, SharedString,
    Window, base, canvas, div, fill, point, prelude::*, px, relative, size,
};
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, Glyph, dress, icon, named, rem};
use keating_screen_codebases::{Go, blocks::LineOf, dress::Reading as _, inline::plain};
use serde_json::{Value, json};

use crate::{
    board::BoardEvent,
    data::{Arrow, Node, Told, Verdict, Wire},
    parts::{leads, link, prompt},
    wire_layout::{Area, places, route},
};

pub(crate) struct WireBoard {
    task: Wire,
    /// What the learner has drawn.
    arrows: Vec<Arrow>,
    /// The box that the next arrow begins at.
    from: Option<String>,
    said: SharedString,
    told: Option<Rc<Told>>,
    is_locked: bool,
    /// Where the boxes were drawn, for the arrows behind them.
    boxes: Rc<RefCell<HashMap<String, Area>>>,
    go: Go,
}

impl EventEmitter<BoardEvent> for WireBoard {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Look {
    Given,
    Drawn,
    Right,
    Wrong,
    Missed,
}

const FIRST: &str = "Choose a box, then the one it uses.";

impl WireBoard {
    pub(crate) fn new(task: Wire, go: Go) -> Self {
        Self {
            task,
            arrows: Vec::new(),
            from: None,
            said: FIRST.into(),
            told: None,
            is_locked: false,
            boxes: Rc::default(),
            go,
        }
    }

    pub(crate) fn answer(&self, _: &App) -> Option<Value> {
        (!self.arrows.is_empty()).then(|| json!({ "kind": "wire", "arrows": self.arrows }))
    }

    pub(crate) fn lock(&mut self, is_locked: bool, cx: &mut Context<Self>) {
        (self.is_locked, self.from) = (is_locked, None);
        cx.notify();
    }

    pub(crate) fn mark(&mut self, told: Rc<Told>, cx: &mut Context<Self>) {
        self.told = Some(told);
        self.lock(true, cx);
    }

    fn label(&self, id: &str) -> String {
        self.task.nodes.iter().find(|node| node.id == id).map_or(id, |node| &node.label).to_owned()
    }

    fn choose(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.is_locked {
            return;
        }
        cx.notify();
        let Some(from) = self.from.take() else {
            self.said = format!("From {}. Now choose what it uses.", self.label(id)).into();
            self.from = Some(id.to_owned());
            return;
        };
        if from == id {
            self.said = FIRST.into();
            return;
        }
        let between = format!("{} to {}", self.label(&from), self.label(id));
        let arrow = Arrow { from, to: id.to_owned() };
        self.said = if self.task.given.contains(&arrow) {
            format!("The arrow from {between} is there already.")
        } else if self.arrows.contains(&arrow) {
            self.arrows.retain(|one| *one != arrow);
            cx.emit(BoardEvent::Changed);
            format!("Took away the arrow from {between}.")
        } else if self.arrows.len() >= self.task.missing {
            format!("You have drawn all {}. Take one away first.", self.task.missing)
        } else {
            self.arrows.push(arrow);
            cx.emit(BoardEvent::Changed);
            format!("Drew an arrow from {between}.")
        }
        .into();
    }

    fn take_away(&mut self, arrow: &Arrow, cx: &mut Context<Self>) {
        self.arrows.retain(|one| one != arrow);
        cx.emit(BoardEvent::Changed);
        cx.notify();
    }

    /// Every arrow with how it looks now.
    fn lines(&self) -> Vec<(Arrow, Look)> {
        let given = self.task.given.iter().map(|arrow| (arrow.clone(), Look::Given));
        match self.told.as_ref().and_then(|told| told.arrows.as_ref()) {
            Some(marks) => given
                .chain(marks.iter().map(|mark| {
                    let look = match mark.look {
                        Verdict::Right => Look::Right,
                        Verdict::Missed => Look::Missed,
                        _ => Look::Wrong,
                    };
                    (Arrow { from: mark.from.clone(), to: mark.to.clone() }, look)
                }))
                .collect(),
            None => given.chain(self.arrows.iter().map(|arrow| (arrow.clone(), Look::Drawn))).collect(),
        }
    }

    fn node(&self, node: &Node, (x, y): (f32, f32), cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_from = self.from.as_ref() == Some(&node.id);
        let id = node.id.clone();
        let (widest, share) = if self.task.nodes.len() < 5 { (12.0, 0.42) } else { (10.4, 0.31) };
        let (boxes, key) = (self.boxes.clone(), node.id.clone());
        let state = if is_from { ", the arrow begins here" } else { "" };
        let card = base::Button::new(SharedString::from(format!("box {}", node.id)))
            .accessibility_label(format!("{}. {}{state}", node.label, plain(&node.md)))
            .disabled(self.is_locked)
            .selected(is_from)
            .relative()
            .flex()
            .flex_col()
            .items_start()
            .w_full()
            .max_w(rem(widest))
            .px(rem(0.43))
            .py(rem(0.34))
            .border(px(1.5))
            .rounded(rem(0.1923))
            .map(|this| match is_from {
                true => this.border_color(of.green_deep).bg(of.wash),
                false => this.border_color(of.line_strong).bg(of.card),
            })
            .text_left()
            .when(!self.is_locked, |this| this.cursor_pointer().hover(|style| style.lifted(of.line_strong)))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(cx.listener(move |board, _, _, cx| board.choose(&id, cx)))
            .child(
                canvas(
                    move |bounds, _, _| {
                        let (middle, size) = (bounds.center(), bounds.size);
                        let area = Area {
                            x: middle.x.into(),
                            y: middle.y.into(),
                            width: size.width.into(),
                            height: size.height.into(),
                        };
                        boxes.borrow_mut().insert(key.clone(), area);
                    },
                    |_, (), _, _| (),
                )
                .absolute()
                .inset_0()
                .size_full(),
            )
            .child(
                div()
                    .w_full()
                    .min_w_0()
                    .code(0.5769, cx)
                    .font_weight(dress::SEMIBOLD)
                    .line_height(relative(1.35))
                    .child(node.label.clone()),
            )
            .children((!node.md.is_empty()).then(|| {
                div()
                    .w_full()
                    .min_w_0()
                    .mt(rem(0.1))
                    .ui(0.5048, cx)
                    .line_height(relative(1.4))
                    .text_color(of.ink_soft)
                    .line_clamp(3)
                    .child(LineOf(node.md.clone()))
            }));
        // The box stands with its middle at the place, however high it is.
        let (top, height) = if y <= 0.5 { (0.0, 2.0 * y) } else { (2.0 * y - 1.0, 2.0 * (1.0 - y)) };
        div()
            .absolute()
            .left(relative(x - share / 2.0))
            .w(relative(share))
            .top(relative(top))
            .h(relative(height))
            .flex()
            .items_center()
            .justify_center()
            .child(card)
    }

    fn list(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let sentence = |arrow: &Arrow| {
            div()
                .flex()
                .flex_wrap()
                .gap_x(rem(0.3))
                .child(div().code(0.601, cx).font_weight(dress::SEMIBOLD).child(self.label(&arrow.from)))
                .child("uses")
                .child(div().code(0.601, cx).font_weight(dress::SEMIBOLD).child(self.label(&arrow.to)))
        };
        let row = || {
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap_x(rem(0.58))
                .py(rem(0.17))
                .ui(0.625, cx)
                .line_height(relative(1.45))
        };
        let says = |arrow: &Arrow| format!("{} uses {}", self.label(&arrow.from), self.label(&arrow.to));
        let rows: Vec<_> = match self.told.as_ref().and_then(|told| told.arrows.as_ref()) {
            Some(marks) => marks
                .iter()
                .enumerate()
                .map(|(index, mark)| {
                    let arrow = Arrow { from: mark.from.clone(), to: mark.to.clone() };
                    let (glyph, colour) = match mark.look {
                        Verdict::Right => (Glyph::Check, of.green_deep),
                        _ => (Glyph::X, of.red),
                    };
                    let line = mark.line.as_ref().zip(mark.go.as_ref()).map(|(line, address)| {
                        leads(format!("proof {index}"), line, address, &self.go, cx).code(0.5529, cx)
                    });
                    let name = format!("{}, {}", says(&arrow), mark.says);
                    named(("arrow", index), Role::ListItem, name).child(
                        row()
                            .child(div().text_color(colour).child(icon(glyph).size(13.0)))
                            .child(sentence(&arrow))
                            .child(div().ui(0.5769, cx).text_color(of.ink_soft).child(mark.says.clone()))
                            .children(line),
                    )
                })
                .collect(),
            None => self
                .arrows
                .iter()
                .enumerate()
                .map(|(index, arrow)| {
                    let gone = arrow.clone();
                    let away = link(
                        format!("away {index}"),
                        "Take it away",
                        cx.listener(move |board, _, _, cx| board.take_away(&gone, cx)),
                        cx,
                    )
                    .accessibility_label(format!("Take it away: {}", says(arrow)));
                    named(("arrow", index), Role::ListItem, says(arrow))
                        .child(row().child(sentence(arrow)).when(!self.is_locked, |this| this.child(away)))
                })
                .collect(),
        };
        (!rows.is_empty())
            .then(|| named("arrows", Role::List, "Arrows").flex().flex_col().children(rows).into_any_element())
    }
}

fn draw(line: &[Point<Pixels>], look: Look, colour: Hsla, window: &mut Window) {
    let [.., before, end] = line else { return };
    let (width, dashes): (f32, &[f32]) = match look {
        Look::Given => (1.5, &[]),
        Look::Drawn => (2.0, &[]),
        Look::Right => (2.5, &[]),
        Look::Wrong => (2.0, &[2.0, 4.0]),
        Look::Missed => (2.0, &[7.0, 4.0]),
    };
    let mut path = PathBuilder::stroke(px(width));
    if !dashes.is_empty() {
        path = path.dash_array(&dashes.iter().copied().map(px).collect::<Vec<_>>());
    }
    path.move_to(line[0]);
    for point in &line[1..] {
        path.line_to(*point);
    }
    if let Ok(path) = path.build() {
        window.paint_path(path, colour);
    }
    // The point of the arrow lies along its last stretch.
    let from = line.iter().rev().find(|one| (**one - *end).magnitude() > 8.0).unwrap_or(before);
    let (x, y) = (f32::from(end.x - from.x), f32::from(end.y - from.y));
    let length = x.hypot(y).max(1.0);
    let (along, aside) = ((x / length, y / length), (-y / length, x / length));
    let size = 4.0 + 2.6 * width;
    let at = |back: f32, side: f32| {
        *end + point(px(-along.0 * back + aside.0 * side), px(-along.1 * back + aside.1 * side))
    };
    let mut head = PathBuilder::fill();
    head.move_to(at(-1.5, 0.0));
    head.line_to(at(size, size * 0.46));
    head.line_to(at(size, -size * 0.46));
    head.close();
    if let Ok(head) = head.build() {
        window.paint_path(head, colour);
    }
}

/// The ground of the stage.
fn dots(colour: Hsla) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, (), window, _| {
            let step = 20.0;
            let (across, down) =
                ((f32::from(bounds.size.width) / step) as u32, (f32::from(bounds.size.height) / step) as u32);
            for (column, row) in (0..=down).flat_map(|row| (0..=across).map(move |column| (column, row))) {
                let place = point(px((column as f32 + 0.5) * step), px((row as f32 + 0.5) * step));
                let dot = Bounds::new(bounds.origin + place, size(px(1.2), px(1.2)));
                window.paint_quad(fill(dot, colour));
            }
        },
    )
    .absolute()
    .inset_0()
    .size_full()
}

impl Render for WireBoard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_contrast = cx.look().choices.high_contrast;
        let lines = self.lines();
        let boxes = self.boxes.clone();
        let arrows = canvas(
            |_, _, _| (),
            move |_, (), window, _| {
                let boxes = boxes.borrow();
                for (arrow, look) in &lines {
                    let has_counterpart =
                        lines.iter().any(|(other, _)| other.from == arrow.to && other.to == arrow.from);
                    let Some(points) = route(&boxes, &arrow.from, &arrow.to, has_counterpart) else { continue };
                    let points: Vec<_> = points.into_iter().map(|(x, y)| point(px(x), px(y))).collect();
                    let colour = match look {
                        Look::Given if !is_contrast => of.ink_faint,
                        Look::Given | Look::Drawn => of.ink,
                        Look::Right | Look::Missed => of.green_deep,
                        Look::Wrong => of.red,
                    };
                    draw(&points, *look, colour, window);
                }
            },
        )
        .absolute()
        .inset_0()
        .size_full();
        let count = self.task.nodes.len();
        let nodes: Vec<_> = self
            .task
            .nodes
            .iter()
            .zip(places(count))
            .map(|(node, place)| self.node(node, place, cx).into_any_element())
            .collect();
        let is_narrow = window.viewport_size().width < px(900.0);
        let height = match count {
            _ if is_narrow => 23.0,
            ..=4 => 15.0,
            _ => 19.0,
        };
        let given = self.task.given.iter();
        let given = given.map(|arrow| format!("{} uses {}", self.label(&arrow.from), self.label(&arrow.to)));
        let given = given.collect::<Vec<_>>().join("; ");
        let given = if given.is_empty() { "none".to_owned() } else { given };
        let stage = named("stage", Role::Group, format!("Arrows that are there already: {given}"))
            .relative()
            .w_full()
            .h(rem(height))
            .overflow_hidden()
            .framed(of.line)
            .bg(of.paper)
            .child(dots(of.ink.opacity(0.15)))
            .child(arrows)
            .children(nodes);
        let chosen = self.from.as_ref().and_then(|id| self.task.nodes.iter().find(|node| node.id == *id));
        // Room for two lines, so that choosing a box moves nothing below it.
        let say = self.told.is_none().then(|| {
            named("wire-say", Role::Status, self.said.clone())
                .min_h(rem(1.9))
                .ui(0.625, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft)
                .child(self.said.clone())
                .children(chosen.map(|node| div().ui(0.5529, cx).child(LineOf(node.md.clone()))))
                .aloud()
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.53))
            .w_full()
            .child(prompt(&self.task.md, cx))
            .child(stage)
            .children(say)
            .children(self.list(cx))
    }
}
