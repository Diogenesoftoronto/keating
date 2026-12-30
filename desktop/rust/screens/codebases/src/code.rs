//! One file with line numbers that select, colours, and names that lead to where they are defined.

use std::{ops::Range, rc::Rc};

use gpui::{
    AnyElement, App, ClipboardItem, Context, Entity, EventEmitter, FocusHandle, Focusable, HighlightStyle, IntoElement,
    KeyDownEvent, ListHorizontalSizingBehavior, MouseButton, MouseDownEvent, MouseMoveEvent, Pixels, Point, Render,
    Role, ScrollStrategy, SharedString, StyledText, Task, TextLayout, UnderlineStyle, UniformListScrollHandle, Window,
    anchored, base, component::ActiveTheme as _, deferred, div, point, prelude::*, px, relative, uniform_list,
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, icon, icon_button, named, rem, tip::Tip as _, words,
};
use serde_json::json;

use crate::{
    Address, Study,
    blocks::LineOf,
    data::{FileText, NameInfo, Spot, StopAt},
    dress::{Reading as _, way},
    inline::{plain, spans},
    study::Go,
};

/// The height of a line, in the web app's rem.
const LINE: f32 = 1.0;
/// Spaces for a tab.
const TAB: usize = 2;
/// Names offered for one line. More would not fit beside the other actions.
const MOST_NAMES: usize = 3;

/// Lines from the first to the last, counted from one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lines {
    pub from: u32,
    pub to: u32,
}

impl Lines {
    pub fn new(one: u32, other: u32) -> Self {
        Self { from: one.min(other), to: one.max(other) }
    }

    pub fn has(self, line: u32) -> bool {
        (self.from..=self.to).contains(&line)
    }

    /// "Line 4" or "Lines 4 to 9".
    pub fn says(self) -> String {
        match self.to - self.from {
            0 => format!("Line {}", self.from),
            _ => format!("Lines {} to {}", self.from, self.to),
        }
    }
}

pub enum CodeEvent {
    /// The learner selected other lines, or none.
    Picked,
}

/// A line as it is drawn: without tabs, and with the places of its colours.
#[derive(Debug, Default, PartialEq)]
struct Row {
    text: SharedString,
    colours: Vec<(Range<usize>, SharedString)>,
}

impl Row {
    fn read(line: &str, colours: Option<&[(String, String)]>) -> Self {
        let whole = [(String::new(), line.to_owned())];
        let mut row = Self::default();
        let mut text = String::with_capacity(line.len());
        let mut column = 0;
        for (kind, part) in colours.unwrap_or(&whole) {
            let from = text.len();
            for letter in part.chars().filter(|letter| !matches!(letter, '\r' | '\n')) {
                if letter == '\t' {
                    let wide = TAB - column % TAB;
                    text.extend(std::iter::repeat_n(' ', wide));
                    column += wide;
                } else {
                    text.push(letter);
                    column += 1;
                }
            }
            if !kind.is_empty() && text.len() > from {
                row.colours.push((from..text.len(), kind.clone().into()));
            }
        }
        row.text = text.into();
        row
    }

    /// The name at a place in the text. A comment or a string can hold a word that is also the name of a function.
    fn name_at(&self, at: usize) -> Option<Range<usize>> {
        self.names().find(|name| name.contains(&at))
    }

    fn names(&self) -> impl Iterator<Item = Range<usize>> + '_ {
        let mut from = None;
        let ends = std::iter::once((self.text.len(), ' '));
        self.text
            .char_indices()
            .chain(ends)
            .filter_map(move |(at, letter)| match (from, letter.is_alphanumeric() || letter == '_' || letter == '$') {
                (None, true) => {
                    from = Some(at);
                    None
                }
                (Some(start), false) => {
                    from = None;
                    Some(start..at)
                }
                _ => None,
            })
            .filter(|name| !self.text[name.clone()].starts_with(|letter: char| letter.is_ascii_digit()))
            .filter(|name| {
                let kind = self.colours.iter().find(|(place, _)| place.contains(&name.start)).map(|(_, kind)| &**kind);
                !matches!(kind, Some("comment" | "string"))
            })
    }
}

/// What a name means, over the code.
struct Card {
    at: Point<Pixels>,
    info: NameInfo,
    keyboard: FocusHandle,
}

pub struct CodePane {
    study: Entity<Study>,
    go: Go,
    file: Rc<FileText>,
    rows: Vec<Row>,
    longest: usize,
    /// The lines that a link led to.
    marked: Option<Lines>,
    picked: Option<Lines>,
    /// The line that the arrow keys have come to.
    cursor: u32,
    /// The other end of the selection.
    anchor: Option<u32>,
    /// Where the mouse went down, and whether it is selecting lines.
    pressed: Option<(u32, bool)>,
    /// The name under the mouse.
    hovered: Option<(u32, Range<usize>)>,
    card: Option<Card>,
    keyboard: FocusHandle,
    scroll: UniformListScrollHandle,
    _naming: Option<Task<()>>,
}

impl EventEmitter<CodeEvent> for CodePane {}

impl Focusable for CodePane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.keyboard.clone()
    }
}

impl CodePane {
    pub fn new(study: &Entity<Study>, file: Rc<FileText>, cx: &mut Context<Self>) -> Self {
        let colours = file.colours.iter().map(Option::as_deref).chain(std::iter::repeat(None));
        let rows: Vec<_> = file.lines.iter().zip(colours).map(|(line, colours)| Row::read(line, colours)).collect();
        let longest = (0..rows.len()).max_by_key(|&row| rows[row].text.chars().count()).unwrap_or(0);
        Self {
            study: study.clone(),
            go: Study::goes(study),
            file,
            rows,
            longest,
            marked: None,
            picked: None,
            cursor: 1,
            anchor: None,
            pressed: None,
            hovered: None,
            card: None,
            keyboard: cx.focus_handle().tab_stop(true),
            scroll: UniformListScrollHandle::new(),
            _naming: None,
        }
    }

    /// Its links are followed in another way than those of the files.
    pub fn following(self, go: Go) -> Self {
        Self { go, ..self }
    }

    pub fn file(&self) -> &Rc<FileText> {
        &self.file
    }

    pub fn picked(&self) -> Option<Lines> {
        self.picked
    }

    /// Where the page stands, to come back to.
    pub fn place(&self) -> Point<Pixels> {
        self.scroll.0.borrow().base_handle.offset()
    }

    pub fn return_to(&self, place: Point<Pixels>) {
        self.scroll.0.borrow().base_handle.set_offset(place);
    }

    /// Marks lines and brings them into view: in the middle when they fit, or else from near the top.
    pub fn reveal(&mut self, lines: Lines, window: &Window, cx: &mut Context<Self>) {
        let last = u32::try_from(self.rows.len()).unwrap_or(u32::MAX).max(1);
        let lines = Lines { from: lines.from.clamp(1, last), to: lines.to.clamp(1, last) };
        (self.marked, self.cursor) = (Some(lines), lines.from);
        let known = self.scroll.0.borrow().last_item_size.map(|size| size.item.height);
        let height = f32::from(known.unwrap_or(window.viewport_size().height * 0.8));
        let line = f32::from(rem(LINE).to_pixels(window.rem_size()));
        let wanted = line * (lines.to - lines.from + 1) as f32;
        let margin = (height * 0.14).max((height - wanted) / 2.0).min(height * 0.34);
        let above = (margin / line) as usize;
        self.scroll.scroll_to_item_strict((lines.from as usize - 1).saturating_sub(above), ScrollStrategy::Top);
        cx.notify();
    }

    pub fn pick(&mut self, picked: Option<Lines>, cx: &mut Context<Self>) {
        if picked.is_none() {
            self.anchor = None;
        }
        if self.picked != picked {
            self.picked = picked;
            cx.emit(CodeEvent::Picked);
        }
        cx.notify();
    }

    fn pick_line(&mut self, line: u32, extend: bool, cx: &mut Context<Self>) {
        let anchor = self.anchor.filter(|_| extend).unwrap_or(line);
        (self.anchor, self.cursor) = (Some(anchor), line);
        self.pick(Some(Lines::new(anchor, line)), cx);
    }

    /// The text of the selected lines, or of the marked ones.
    pub fn copy(&self, cx: &mut App) {
        if let Some(lines) = self.picked.or(self.marked) {
            let text =
                self.file.lines[lines.from as usize - 1..(lines.to as usize).min(self.file.lines.len())].join("\n");
            cx.write_to_clipboard(ClipboardItem::new_string(text));
        }
    }

    /// The names on the selected line that lead somewhere, for those who cannot click them in the code.
    pub fn names(&self) -> Vec<SharedString> {
        let Some(lines) = self.picked.filter(|lines| lines.from == lines.to) else { return Vec::new() };
        let Some(row) = self.rows.get(lines.from as usize - 1) else { return Vec::new() };
        let mut names: Vec<SharedString> = Vec::new();
        for name in row.names().map(|name| &row.text[name]) {
            if self.file.names.contains(name) && !names.iter().any(|known| known == name) {
                names.push(name.to_owned().into());
            }
        }
        names.truncate(MOST_NAMES);
        names
    }

    /// Says what a name on a line is.
    pub fn explain(&mut self, name: &str, line: u32, at: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        let params = json!({ "path": self.file.path, "name": name, "line": line });
        let asking = self.study.read(cx).ask::<Option<NameInfo>>("code.name", params, cx);
        self._naming = Some(cx.spawn_in(window, async move |this, cx| {
            let Ok(Some(info)) = asking.await else { return };
            this.update_in(cx, |pane, window, cx| {
                let keyboard = cx.focus_handle();
                window.focus(&keyboard, cx);
                pane.card = Some(Card { at, info, keyboard });
                cx.notify();
            })
            .ok();
        }));
    }

    /// What a name on the selected line is, beside that line.
    pub fn explain_picked(&mut self, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(lines) = self.picked else { return };
        let (line, offset, bounds) = {
            let state = self.scroll.0.borrow();
            let line = rem(LINE).to_pixels(window.rem_size());
            (line, state.base_handle.offset(), state.base_handle.bounds())
        };
        let below = (offset.y + line * lines.from as f32).clamp(px(0.0), bounds.size.height);
        let at = bounds.origin + point(gutter(self.rows.len()).to_pixels(window.rem_size()), below);
        self.explain(name, lines.from, at, window, cx);
    }

    /// What can be done with the lines that are selected, for under the code.
    pub fn picked_bar(pane: &Entity<Self>, cx: &App) -> Option<impl IntoElement + use<>> {
        let of = cx.colours();
        let this = pane.read(cx);
        let lines = this.picked()?;
        let (study, path) = (this.study.clone(), this.file.path.clone());
        let names = this.names().into_iter().map(|name| {
            let pane = pane.clone();
            button(SharedString::from(format!("name {name}")), name.clone())
                .small()
                .ghost()
                .on_click(move |_, window, cx| pane.update(cx, |pane, cx| pane.explain_picked(&name, window, cx)))
        });
        let names: Vec<_> = names.collect();
        let (copied, cleared) = (pane.clone(), pane.clone());
        let ask = if lines.from == lines.to { "Ask about it" } else { "Ask about these" };
        let spot = Spot { path, start_line: Some(lines.from), end_line: Some(lines.to), is_missing: false };
        Some(
            named("picked", Role::Toolbar, "Selected lines")
                .flex()
                .flex_none()
                .flex_wrap()
                .items_center()
                .gap(rem(0.34))
                .px(rem(0.58))
                .py(rem(0.34))
                .border_t_1()
                .border_color(of.line)
                .bg(of.paper)
                .mono(0.5529, cx)
                .line_height(relative(1.4))
                .child(words(lines.says()).mr_auto())
                .child(button("ask-lines", ask).small().primary().glyph(Glyph::Message).on_click(move |_, _, cx| {
                    study.update(cx, |study, cx| study.go(Address::Lines(spot.clone()), cx));
                }))
                .child(button("copy", "Copy").small().glyph(Glyph::Copy).on_click(move |_, _, cx| {
                    let copied = copied.clone();
                    copied.update(cx, |pane, cx| pane.copy(cx));
                }))
                .children(names)
                .child(
                    icon_button("clear", Glyph::X, "Clear the selection")
                        .small()
                        .on_click(move |_, _, cx| cleared.update(cx, |pane, cx| pane.pick(None, cx))),
                ),
        )
    }

    fn close_card(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(card) = self.card.take() {
            if card.keyboard.contains_focused(window, cx) {
                window.focus(&self.keyboard, cx);
            }
            cx.notify();
        }
    }

    fn press(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let last = u32::try_from(self.rows.len()).unwrap_or(u32::MAX).max(1);
        let keys = &event.keystroke;
        if keys.modifiers.secondary(cx) && keys.key == "c" {
            self.copy(cx);
            return cx.stop_propagation();
        }
        if keys.modifiers.control || keys.modifiers.alt || keys.modifiers.platform {
            return;
        }
        let page = self.scroll.0.borrow().last_item_size.map_or(20.0, |size| {
            let whole = size.contents.height / self.rows.len().max(1) as f32;
            f32::from(size.item.height) / f32::from(whole).max(1.0) - 2.0
        }) as u32;
        let line = match keys.key.as_str() {
            "down" => self.cursor + 1,
            "up" => self.cursor.saturating_sub(1),
            "pagedown" => self.cursor.saturating_add(page),
            "pageup" => self.cursor.saturating_sub(page),
            "home" => 1,
            "end" => last,
            "enter" | "space" => self.cursor,
            "escape" if self.picked.is_some() => {
                self.pick(None, cx);
                return cx.stop_propagation();
            }
            _ => return,
        };
        let line = line.clamp(1, last);
        let shift = keys.modifiers.shift;
        if matches!(keys.key.as_str(), "enter" | "space") {
            self.pick_line(line, shift, cx);
        } else if shift {
            self.anchor.get_or_insert(self.cursor);
            self.pick_line(line, true, cx);
        } else {
            (self.anchor, self.cursor) = (None, line);
        }
        self.scroll.scroll_to_item(line as usize - 1, ScrollStrategy::Nearest);
        cx.stop_propagation();
        cx.notify();
    }

    /// The name under the mouse, when it leads somewhere.
    fn name_under(&self, line: u32, at: Point<Pixels>, layout: &TextLayout) -> Option<Range<usize>> {
        let row = self.rows.get(line as usize - 1)?;
        let name = row.name_at(layout.index_for_position(at).ok()?)?;
        self.file.names.contains(&row.text[name.clone()]).then_some(name)
    }

    fn mouse_down(
        &mut self,
        line: u32,
        is_number: bool,
        event: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        window.focus(&self.keyboard, cx);
        if !is_number {
            // The arrows go on from here.
            (self.pressed, self.cursor) = (Some((line, false)), line);
            return cx.notify();
        }
        let shift = event.modifiers.shift;
        if !shift && self.picked == Some(Lines::new(line, line)) {
            return self.pick(None, cx);
        }
        self.pressed = Some((line, true));
        self.pick_line(line, shift, cx);
    }

    fn mouse_move(&mut self, line: u32, event: &MouseMoveEvent, layout: &TextLayout, cx: &mut Context<Self>) {
        if event.pressed_button != Some(MouseButton::Left) {
            let hovered = self.name_under(line, event.position, layout).map(|name| (line, name));
            if self.hovered != hovered {
                self.hovered = hovered;
                cx.notify();
            }
            return;
        }
        match self.pressed {
            Some((_, true)) if self.cursor != line => self.pick_line(line, true, cx),
            // Pulled over the text: the lines that it goes over are selected.
            Some((first, false)) if first != line => {
                (self.pressed, self.anchor) = (Some((first, true)), Some(first));
                self.pick_line(line, true, cx);
            }
            _ => {}
        }
    }

    fn mouse_up(
        &mut self,
        line: u32,
        at: Point<Pixels>,
        layout: &TextLayout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let was = self.pressed.take();
        if was != Some((line, false)) {
            return;
        }
        if let Some(name) = self.name_under(line, at, layout) {
            let row = &self.rows[line as usize - 1];
            let below = rem(LINE).to_pixels(window.rem_size());
            let start = layout.position_for_index(name.start).unwrap_or(at) + point(px(0.0), below);
            let name = row.text[name].to_owned();
            self.explain(&name, line, start, window, cx);
        }
    }

    fn row(&self, index: usize, has_keyboard: bool, cx: &mut Context<Self>) -> AnyElement {
        let Some(row) = self.rows.get(index) else { return div().into_any_element() };
        let of = cx.colours();
        let line = index as u32 + 1;
        let is_picked = self.picked.is_some_and(|lines| lines.has(line));
        let is_marked = !is_picked && self.marked.is_some_and(|lines| lines.has(line));
        let ground = match () {
            () if is_picked => of.card.blend(of.ink.opacity(0.09)),
            () if is_marked => of.card.blend(of.green.opacity(0.09)),
            () => of.card,
        };
        let hovered = self.hovered.as_ref().filter(|(at, _)| *at == line).map(|(_, name)| name.clone());
        let theme = &cx.theme().highlight_theme;
        let mut looks: Vec<_> =
            row.colours.iter().filter_map(|(place, kind)| Some((place.clone(), theme.style(kind)?))).collect();
        if let Some(name) = hovered.clone() {
            let line = UnderlineStyle { thickness: px(1.0), ..UnderlineStyle::default() };
            let look = HighlightStyle { underline: Some(line), ..HighlightStyle::default() };
            looks = gpui::combine_highlights(looks, [(name, look)]).collect();
        }
        let text = StyledText::new(row.text.clone()).with_highlights(looks);
        let layout = text.layout().clone();
        let state = if is_picked { ", selected" } else { "" };
        let gutter_width = gutter(self.rows.len());
        // The numbers stay when the code is moved to the side.
        let aside = -self.place().x;
        let number = div()
            .id(("number", index))
            .absolute()
            .top_0()
            .left(aside)
            .w(gutter_width)
            .h_full()
            .pr(rem(0.55))
            .flex()
            .justify_end()
            .code(0.5529, cx)
            .line_height(rem(LINE))
            .cursor_pointer()
            .hover(|style| style.text_color(of.ink).underline())
            .map(|this| match () {
                () if is_picked => this.bg(of.ink).text_color(of.paper),
                () if is_marked => this
                    .bg(ground)
                    .text_color(of.ink)
                    .child(div().absolute().left_0().top_0().h_full().w(px(3.0)).bg(of.green)),
                () => this.bg(ground).text_color(of.ink_faint),
            })
            .when(has_keyboard && self.cursor == line, |this| this.inner_focus_line(of.green_deep))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |pane, event, window, cx| {
                    pane.mouse_down(line, true, event, window, cx);
                    cx.stop_propagation();
                }),
            )
            .child(line.to_string());
        let pins = self.file.stops.iter().filter(|stop| stop.line == line && leads_to_stops()).enumerate();
        let pins: Vec<_> = pins.map(|(at, stop)| self.pin(line, at, stop, cx)).collect();
        let (moved, released) = (layout.clone(), layout);
        named(("line", index), Role::ListItem, format!("{line}: {}{state}", row.text))
            .aria_selected(is_picked)
            .when(has_keyboard && self.cursor == line, |this| this.aria_active_descendant())
            .relative()
            .flex()
            .h(rem(LINE))
            .min_w_full()
            .pl(gutter_width)
            .pr(rem(2.0))
            .bg(ground)
            .code(0.625, cx)
            .line_height(rem(LINE))
            .whitespace_nowrap()
            .when(hovered.is_some(), |this| this.cursor_pointer())
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |pane, event, window, cx| pane.mouse_down(line, false, event, window, cx)),
            )
            .on_mouse_move(cx.listener(move |pane, event, _, cx| pane.mouse_move(line, event, &moved, cx)))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(move |pane, event: &gpui::MouseUpEvent, window, cx| {
                    pane.mouse_up(line, event.position, &released, window, cx);
                }),
            )
            .child(text)
            .children(pins)
            .child(number)
            .into_any_element()
    }

    /// The mark of a step of the course that begins on this line.
    fn pin(&self, line: u32, at: usize, stop: &StopAt, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let name = format!("In the course: {}", plain(&spans(&stop.title)));
        let (go, address) = (self.go.clone(), format!("stop:{}", stop.id));
        base::Button::new(SharedString::from(format!("pin {line} {at}")))
            .accessibility_label(name.clone())
            .ml(rem(0.6))
            .mt(rem(0.1))
            .h(rem(0.8))
            .px(rem(0.28))
            .border_1()
            .border_color(of.green_deep)
            .rounded(rem(0.4))
            .bg(of.card)
            .text_color(of.green_deep)
            .cursor_pointer()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.focus_line(cx))
            .tip(name)
            .on_click(move |_, window, cx| go(&address, window, cx))
            .child(icon(Glyph::Route).size(12.0))
    }

    fn card(&self, card: &Card, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let info = &card.info;
        let leave = |address: String| {
            let go = self.go.clone();
            cx.listener(move |pane: &mut Self, _: &gpui::ClickEvent, window, cx| {
                pane.close_card(window, cx);
                go(&address, window, cx);
            })
        };
        let head = div()
            .flex()
            .flex_wrap()
            .items_baseline()
            .gap_x(rem(0.5))
            .child(div().code(0.673, cx).font_weight(dress::SEMIBOLD).child(info.name.clone()))
            .child(div().text_color(of.ink_faint).child(info.kind.clone()));
        let uses = info.uses.rows.iter().enumerate().map(|(index, one)| {
            way(("use", index), format!("{}:{}", one.path, one.line), cx)
                .on_click(leave(one.go.clone()))
                .code(0.5529, cx)
                .line_height(relative(1.5))
                .text_color(of.green_deep)
                .child(format!("{}:{}", one.path, one.line))
        });
        let uses = (info.uses.count > 0).then(|| {
            let files = if info.uses.count == 1 { "file" } else { "files" };
            div()
                .flex()
                .flex_col()
                .child(
                    div()
                        .mono(0.5048, cx)
                        .font_weight(dress::SEMIBOLD)
                        .text_color(of.ink_soft)
                        .child(format!("Used by {} {files}", info.uses.count)),
                )
                .children(uses)
        });
        let go = info.go.as_ref().map(|to| {
            button("go", to.label.clone()).small().primary().glyph(Glyph::Right).on_click(leave(to.address.clone()))
        });
        let ask = button("ask", "Ask about it").small().glyph(Glyph::Message).on_click(leave(info.ask.clone()));
        let body = named("name-card", Role::Dialog, info.name.clone())
            .track_focus(&card.keyboard)
            .tab_group()
            .occlude()
            .flex()
            .flex_col()
            .gap(rem(0.38))
            .max_w(rem(21.0))
            .px(rem(0.62))
            .py(rem(0.53))
            .border(px(1.5))
            .border_color(of.line_strong)
            .rounded(rem(0.24))
            .bg(of.paper)
            .raised(cx)
            .ui(0.5769, cx)
            .line_height(relative(1.5))
            .on_mouse_down_out(cx.listener(|pane, _, window, cx| pane.close_card(window, cx)))
            .on_key_down(cx.listener(|pane, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" {
                    pane.close_card(window, cx);
                    cx.stop_propagation();
                }
            }))
            .child(head)
            .children((!info.signature.is_empty()).then(|| {
                words(info.signature.clone())
                    .px(rem(0.34))
                    .py(rem(0.24))
                    .bg(of.paper_deep)
                    .rounded(px(3.0))
                    .code(0.5529, cx)
                    .line_height(relative(1.45))
            }))
            .children((!info.doc.is_empty()).then(|| div().child(LineOf(spans(&info.doc)))))
            .children((!info.note.is_empty()).then(|| words(info.note.clone()).text_color(of.ink_faint)))
            .child(div().flex().flex_wrap().gap(rem(0.3)).children(go).child(ask))
            .children(uses);
        deferred(anchored().position(card.at).snap_to_window_with_margin(px(8.0)).child(body)).with_priority(1)
    }
}

/// Whether there is a view that shows the steps of the course.
fn leads_to_stops() -> bool {
    crate::views().iter().any(|view| view.shows.contains(&Address::Stop(String::new()).scheme()))
}

/// The room for the numbers of so many lines.
fn gutter(lines: usize) -> gpui::Rems {
    rem(1.6 + 0.34 * lines.max(1).to_string().len() as f32)
}

impl Render for CodePane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let has_keyboard = self.keyboard.is_focused(window) && window.last_input_was_keyboard();
        let rows = cx.processor(move |pane: &mut Self, range: Range<usize>, _, cx| {
            range.map(|index| pane.row(index, has_keyboard, cx)).collect::<Vec<_>>()
        });
        let count = self.rows.len();
        let name = format!("{}, {count} lines", self.file.path);
        named("code", Role::List, name)
            .size_full()
            .track_focus(&self.keyboard)
            .on_key_down(cx.listener(Self::press))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|pane, _, _, _| pane.pressed = None))
            .bg(cx.colours().card)
            .child(
                uniform_list("lines", count, rows)
                    .track_scroll(&self.scroll)
                    .with_horizontal_sizing_behavior(ListHorizontalSizingBehavior::Unconstrained)
                    .with_width_from_item(Some(self.longest))
                    .py(rem(0.38))
                    .size_full(),
            )
            .children(self.card.as_ref().map(|card| self.card(card, cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(parts: &[(&str, &str)]) -> Row {
        let parts: Vec<_> = parts.iter().map(|(kind, text)| ((*kind).to_owned(), (*text).to_owned())).collect();
        Row::read("", Some(&parts))
    }

    #[test]
    fn a_tab_reaches_to_the_next_stop() {
        assert_eq!(Row::read("\ta\tb", None).text, "  a b");
        let row = row(&[("", "\t"), ("keyword", "if"), ("", " é")]);
        assert_eq!((&*row.text, row.colours[0].0.clone()), ("  if é", 2..4));
    }

    #[test]
    fn only_words_in_the_code_are_names() {
        let row = row(&[("", "naïve = f2("), ("string", "\"beds\""), ("", ", 12) "), ("comment", "// beds")]);
        let names: Vec<_> = row.names().map(|name| row.text[name].to_owned()).collect();
        assert_eq!(names, ["naïve", "f2"]);
        assert_eq!(row.name_at(0), Some(0..6));
        assert_eq!(row.name_at(6), None);
    }

    #[test]
    fn lines_are_named_from_the_first_to_the_last() {
        assert_eq!(Lines::new(9, 4).says(), "Lines 4 to 9");
        assert_eq!(Lines::new(3, 3).says(), "Line 3");
    }
}
