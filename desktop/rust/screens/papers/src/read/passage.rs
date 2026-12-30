//! Words that the learner picked out, and what can be done with them.

use std::ops::Range;

use gpui::{
    Anchor, App, ClipboardItem, Context, FocusHandle, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, Point, Role, Task, Window, anchored, base, deferred, div, point, prelude::*,
    px,
};
use keating_contracts::{
    paper::{SavedAs, SavedPassage},
    passage_quote::Quote,
};
use keating_frame::now;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Named, icon, named, rem};
use serde::Deserialize;
use serde_json::json;

use super::{Read, Rect, Side};
use crate::desk::{Request, Wish};

/// How far a finger or a mouse may slip while it presses.
const SLIP: f32 = 3.0;
/// So close to the edge the text moves on under the pointer.
const RIM: f32 = 28.0;

/// A place in the text: a row, and a byte of the paper's own words in it.
type Spot = (usize, usize);

/// Words that were picked out, with where they are from.
#[derive(Debug, Clone)]
pub(crate) struct Picked {
    pub quote: Quote,
    pub section: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Pressed {
    Text {
        from: Spot,
        at: Point<Pixels>,
    },
    /// On a printed page, in its points.
    Page {
        page: usize,
        from: Point<f32>,
        at: Point<Pixels>,
    },
}

pub(super) struct Passages {
    pressed: Option<Pressed>,
    /// The words between two places of the text, the earlier one first.
    pub(super) span: Option<(Spot, Spot)>,
    /// The words on a printed page.
    on_page: Option<(usize, Vec<Rect>)>,
    picked: Option<Picked>,
    /// The bar with what can be done.
    bar: FocusHandle,
    /// The bar shows once the pointer let go.
    is_dragging: bool,
    _picking: Option<Task<()>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Move {
    Lost,
    Explain,
    Ask,
    Highlight,
}

const MOVES: [(Move, &str, &str); 4] = [
    (Move::Lost, "I'm lost", "1"),
    (Move::Explain, "Say it in my words", "2"),
    (Move::Ask, "Ask", "3"),
    (Move::Highlight, "Highlight", "4"),
];

impl Passages {
    pub(super) fn new(cx: &App) -> Self {
        Self {
            pressed: None,
            span: None,
            on_page: None,
            picked: None,
            bar: cx.focus_handle(),
            is_dragging: false,
            _picking: None,
        }
    }

    pub(super) fn clear(&mut self) {
        (self.pressed, self.span, self.on_page, self.picked) = (None, None, None, None);
        (self.is_dragging, self._picking) = (false, None);
    }

    /// The part of a row that is picked out.
    pub(super) fn span_in(&self, row: usize, length: usize) -> Option<Range<usize>> {
        let (from, to) = self.span.filter(|(from, to)| (from.0..=to.0).contains(&row))?;
        let start = if row == from.0 { from.1 } else { 0 };
        let end = if row == to.0 { to.1 } else { length };
        (start < end).then_some(start..end)
    }

    pub(super) fn rects_on(&self, page: usize) -> impl Iterator<Item = &Rect> {
        self.on_page.iter().filter(move |(on, _)| *on == page).flat_map(|(_, rects)| rects)
    }
}

/// What the reader finds under two places of a printed page.
#[derive(Deserialize)]
struct Under {
    page: usize,
    text: String,
    section: usize,
    rects: Vec<Rect>,
}

impl Read {
    /// The words that are picked out, for the tutor to know about.
    pub(crate) fn picked(&self) -> Option<&str> {
        self.passage.picked.as_ref().map(|picked| picked.quote.exact.as_str())
    }

    pub(super) fn with_pointer(&self, page: Named, cx: &mut Context<Self>) -> Named {
        page.on_mouse_down(MouseButton::Left, cx.listener(Self::pointer_down))
            .on_mouse_move(cx.listener(Self::pointer_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::pointer_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::pointer_up))
            .when(self.card.is_over_link(), Styled::cursor_pointer)
    }

    /// The words under the pointer: the row and the byte of its shown text. `is_strict` finds only a letter that the
    /// pointer touches.
    pub(super) fn letter_at(&self, at: Point<Pixels>, is_strict: bool) -> Option<Spot> {
        let painting = self.painting.borrow();
        let words = painting.rows.iter().filter_map(|row| Some((row, row.text.as_ref()?)));
        let distance = |top: Pixels, bottom: Pixels| (top - at.y).max(at.y - bottom).max(px(0.0));
        let (row, text) =
            words.min_by_key(|(row, _)| (f32::from(distance(row.bounds.top(), row.bounds.bottom())) * 10.0) as i64)?;
        if is_strict && !row.bounds.contains(&at) {
            return None;
        }
        match text.index_for_position(at) {
            Ok(byte) => Some((row.row, byte)),
            Err(_) if is_strict => None,
            Err(byte) => Some((row.row, byte)),
        }
    }

    /// The same in the paper's own words.
    fn spot_at(&self, at: Point<Pixels>) -> Option<Spot> {
        let (row, byte) = self.letter_at(at, false)?;
        Some((row, self.rows.set(row)?.own(byte)))
    }

    /// The printed page under the pointer, and the place on it.
    fn sheet_at(&self, at: Point<Pixels>, page: Option<usize>) -> Option<(usize, Point<f32>)> {
        let painting = self.painting.borrow();
        let is_it = |(number, bounds): &&(usize, gpui::Bounds<Pixels>)| {
            page.map_or_else(|| bounds.contains(&at), |page| page == *number)
        };
        let (number, bounds) = painting.sheets.iter().find(is_it)?;
        let points = self.points(*number);
        let place = at - bounds.origin;
        Some((*number, point(f32::from(place.x) / points, f32::from(place.y) / points)))
    }

    fn is_on_card(&self, at: Point<Pixels>) -> bool {
        self.painting.borrow().ends.iter().any(|(_, bounds)| bounds.contains(&at))
    }

    fn pointer_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let at = event.position;
        if self.is_on_card(at) {
            return;
        }
        let had = self.passage.picked.is_some() || self.shown.is_some();
        self.passage.clear();
        self.shown = None;
        if had {
            cx.notify();
        }
        if let Some((page, from)) = self.sheet_at(at, None) {
            self.passage.pressed = Some(Pressed::Page { page, from, at });
            if event.click_count == 2 {
                self.pick_on_page(page, from, from, cx);
            }
            return;
        }
        let Some(from) = self.spot_at(at) else { return };
        // The keyboard goes on from the paragraph that was pressed.
        (self.current, self.link) = (from.0, None);
        window.focus(&self.focus, cx);
        // Otherwise the page around it takes the keyboard.
        window.prevent_default();
        self.passage.pressed = Some(Pressed::Text { from, at });
        let Some(set) = self.rows.set(from.0).cloned() else { return };
        match event.click_count {
            1 => {}
            2 => {
                let word = set.word_at(set.shown(from.1));
                self.pick((from.0, set.own(word.start)), (from.0, set.own(word.end)), cx);
            }
            _ => self.pick_row(from.0, cx),
        }
    }

    fn pointer_move(&mut self, event: &MouseMoveEvent, window: &mut Window, cx: &mut Context<Self>) {
        let at = event.position;
        let Some(pressed) = self.passage.pressed.filter(|_| event.pressed_button == Some(MouseButton::Left)) else {
            self.point_at(at, window, cx);
            return;
        };
        let began = match pressed {
            Pressed::Text { at, .. } | Pressed::Page { at, .. } => at,
        };
        let far = (at - began).magnitude() > f64::from(SLIP);
        if !far && !self.passage.is_dragging {
            return;
        }
        self.passage.is_dragging = true;
        match pressed {
            Pressed::Text { from, .. } => {
                let view = self.text.viewport_bounds();
                let step = if at.y < view.top() + px(RIM) {
                    px(-12.0)
                } else if at.y > view.bottom() - px(RIM) {
                    px(12.0)
                } else {
                    px(0.0)
                };
                self.text.scroll_by(step);
                if let Some(to) = self.spot_at(at) {
                    self.pick(from, to, cx);
                }
            }
            Pressed::Page { page, from, .. } => {
                if let Some((_, to)) = self.sheet_at(at, Some(page)) {
                    self.pick_on_page(page, from, to, cx);
                }
            }
        }
        cx.notify();
    }

    fn pointer_up(&mut self, event: &MouseUpEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pressed) = self.passage.pressed.take() else { return };
        let was_dragging = std::mem::take(&mut self.passage.is_dragging);
        if !was_dragging && event.click_count == 1 && matches!(pressed, Pressed::Text { .. }) {
            self.follow(event.position, window, cx);
        }
        cx.notify();
    }

    /// Picks out what lies between two places. It ends where the page of the first one ends.
    fn pick(&mut self, one: Spot, other: Spot, cx: &mut Context<Self>) {
        let rows: Vec<_> = self.rows.between(one.0, other.0).collect();
        let (Some(first), Some(last)) = (rows.first(), rows.last()) else { return };
        let end = |row: usize| self.rows.place(row).and_then(|(page, block)| self.paper.block(page, block));
        let fit = |(row, byte): Spot| match row {
            _ if row < *first => (*first, 0),
            _ if row > *last => (*last, end(*last).map_or(0, |block| block.text.len())),
            _ => (row, byte),
        };
        let (one, other) = (fit(one), fit(other));
        let (from, to) = if one <= other { (one, other) } else { (other, one) };
        self.passage.span = Some((from, to));
        let words = rows
            .into_iter()
            .filter_map(|row| {
                let text = &end(row)?.text;
                text.get(self.passage.span_in(row, text.len())?)
            })
            .collect::<Vec<_>>()
            .join(" ");
        let place = self.rows.place(from.0);
        self.passage.picked = place.and_then(|(page, block)| {
            let section = self.paper.section_at(page, block);
            let quote = self.desk.read(cx).quote(page, section, words.trim())?;
            Some(Picked { quote, section })
        });
        cx.notify();
    }

    /// Picks out a whole paragraph.
    fn pick_row(&mut self, row: usize, cx: &mut Context<Self>) {
        let block = self.rows.place(row).and_then(|(page, block)| self.paper.block(page, block));
        let length = block.map_or(0, |block| block.text.len());
        self.pick((row, 0), (row, length), cx);
    }

    /// Asks the reader what is printed between two places of a page. While it looks, the newest question waits.
    fn pick_on_page(&mut self, page: usize, from: Point<f32>, to: Point<f32>, cx: &mut Context<Self>) {
        let place = |at: Point<f32>| json!({ "x": at.x, "y": at.y });
        let asked = json!({ "page": page, "from": place(from), "to": place(to) });
        let under = self.desk.read(cx).ask::<Option<Under>>("paper.pick", asked, cx);
        self.passage._picking = Some(cx.spawn(async move |this, cx| {
            let Ok(Some(under)) = under.await else { return };
            this.update(cx, |read, cx| {
                let quote = read.desk.read(cx).quote(under.page, under.section, under.text.trim());
                read.passage.picked = quote.map(|quote| Picked { quote, section: under.section });
                read.passage.on_page = Some((under.page, under.rects));
                cx.notify();
            })
            .ok();
        }));
    }

    // ── What can be done with it ────────────────────────────────────────────

    /// Where the bar stands: just above the first words.
    fn anchor(&self) -> Option<Point<Pixels>> {
        let painting = self.painting.borrow();
        if let Some(((row, byte), _)) = self.passage.span {
            let painted = painting.rows.iter().find(|painted| painted.row == row)?;
            let at = painted.text.as_ref()?.position_for_index(self.rows.set(row)?.shown(byte))?;
            return Some(point(at.x, at.y - px(6.0)));
        }
        let (page, rects) = self.passage.on_page.as_ref()?;
        let (_, bounds) = painting.sheets.iter().find(|(number, _)| number == page)?;
        let points = self.points(*page);
        let first = rects.first()?;
        Some(bounds.origin + point(px(first.x * points), px(first.y * points) - px(6.0)))
    }

    pub(super) fn moves(&self, _: &mut Window, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        if self.passage.is_dragging || self.passage.picked.is_none() {
            return None;
        }
        let view = if self.side == Side::Page { &self.sheets } else { &self.text }.viewport_bounds();
        let mut at = self.anchor()?;
        if at.y > view.bottom() || at.y < view.top() - px(60.0) {
            return None;
        }
        at.y = at.y.max(view.top() + px(34.0));
        let of = cx.colours();
        let buttons = MOVES.map(|(what, label, key)| {
            base::Button::new(label)
                .accessibility_label(label)
                .min_h(rem(1.3462))
                .px(rem(0.45))
                .gap(rem(0.3))
                .rounded(rem(0.14))
                .hover(|style| style.bg(of.ink).text_color(of.paper))
                .focus_visible(|style| style.bg(of.ink).text_color(of.paper))
                .on_click(cx.listener(move |read, _, window, cx| read.act(what, window, cx)))
                .children((what == Move::Highlight).then(|| icon(Glyph::Pen).size(12.0)))
                .child(label)
                .child(
                    div()
                        .px(rem(0.16))
                        .border_1()
                        .border_color(of.ink_faint)
                        .rounded(px(2.0))
                        .mono(0.5048, cx)
                        .opacity(0.7)
                        .child(key),
                )
        });
        let bar = named("moves", Role::Toolbar, "Passage moves")
            .track_focus(&self.passage.bar)
            .occlude()
            .flex()
            .flex_wrap()
            .gap(px(2.0))
            .p(rem(0.2))
            .border_1()
            .border_color(of.line_strong)
            .rounded(rem(0.24))
            .bg(of.card)
            .raised(cx)
            .ui(0.601, cx)
            .text_color(of.ink)
            .focus_visible(|style| style.border_color(of.green_deep))
            .children(buttons);
        Some(deferred(anchored().anchor(Anchor::BottomLeft).position(at).snap_to_window().child(bar)))
    }

    fn act(&mut self, what: Move, window: &mut Window, cx: &mut Context<Self>) {
        let Some(picked) = self.passage.picked.clone() else { return };
        self.passage.clear();
        window.focus(&self.focus, cx);
        let section = self.paper.sections.get(picked.section).map(|section| section.id.clone()).unwrap_or_default();
        self.desk.update(cx, |desk, cx| {
            let kind = match what {
                Move::Ask => {
                    return cx.emit(Wish::Ask(Request { quote: Some(picked.quote), ..Request::default() }));
                }
                Move::Explain => return cx.emit(Wish::Explain(picked)),
                Move::Lost => SavedAs::Lost,
                Move::Highlight => SavedAs::Highlight,
            };
            keating_sound::play("reader.passage.save");
            let passage = SavedPassage { quote: picked.quote.clone(), section, kind, answer: None };
            desk.change(|progress| progress.add_passage(&passage, now()), cx);
            cx.emit(if what == Move::Lost {
                let text = Some("I'm lost here".to_owned());
                Wish::Ask(Request { text, quote: Some(picked.quote), check: None })
            } else {
                Wish::Saved
            });
        });
        cx.notify();
    }

    // ── The keyboard ────────────────────────────────────────────────────────

    pub(super) fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let keys = &event.keystroke;
        let held = &keys.modifiers;
        let is_plain = !held.control && !held.alt && !held.platform && !held.function;
        if held.secondary(cx) && !held.shift && !held.alt {
            match keys.key.as_str() {
                "f" if !self.paper.scanned => self.open_finder(window, cx),
                "c" if self.passage.picked.is_some() => {
                    let words = self.picked().unwrap_or_default().to_owned();
                    cx.write_to_clipboard(ClipboardItem::new_string(words));
                }
                _ => return,
            }
            cx.stop_propagation();
            return;
        }
        if !is_plain {
            return;
        }
        if self.passage.bar.contains_focused(window, cx) {
            let chosen = MOVES.iter().find(|(_, _, key)| *key == keys.key.as_str());
            if let Some((what, ..)) = chosen {
                self.act(*what, window, cx);
            } else if keys.key == "escape" {
                self.passage.clear();
                window.focus(&self.focus, cx);
                cx.notify();
            } else {
                return;
            }
            cx.stop_propagation();
            return;
        }
        if keys.key == "escape" && self.put_away(cx) {
            cx.stop_propagation();
            return;
        }
        if !self.focus.is_focused(window) || held.shift {
            return;
        }
        match keys.key.as_str() {
            "." => self.desk.update(cx, |_, cx| cx.emit(Wish::Ask(Request::default()))),
            "down" | "up" => self.step(keys.key == "down", window, cx),
            "right" | "left" => self.step_link(keys.key == "right", cx),
            "enter" | "space" => {
                if let Some(link) = self.link {
                    self.follow_link(self.current, link, window, cx);
                } else if self.rows.set(self.current).is_some() {
                    self.pick_row(self.current, cx);
                    window.focus(&self.passage.bar, cx);
                } else if let Some((page, block)) = self.rows.place(self.current) {
                    let paper = self.paper.clone();
                    if let Some(drawn) = paper.block(page, block) {
                        self.enlarge(page, drawn.place, drawn.label.as_ref());
                    }
                }
            }
            _ => return,
        }
        cx.stop_propagation();
        cx.notify();
    }

    /// Closes the topmost thing that lies over the text. It says whether there was one.
    fn put_away(&mut self, cx: &mut Context<Self>) -> bool {
        let is_any = if self.card.is_open() {
            self.card = super::card::Hovered::default();
            self.link = None;
            true
        } else if self.passage.picked.is_some() {
            self.passage.clear();
            true
        } else {
            self.shown.take().is_some()
        };
        if is_any {
            cx.notify();
        }
        is_any
    }

    /// Brings the next paragraph to the line of the eyes.
    fn step(&mut self, is_down: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(next) = self.rows.beside(self.current, is_down) else { return };
        let Some((page, block)) = self.rows.place(next) else { return };
        self.passage.clear();
        self.card = super::card::Hovered::default();
        self.show(page, Some(block), window, cx);
    }
}
