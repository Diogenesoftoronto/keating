//! The text of the paper, in one column that fits the window.

use std::ops::Range;

use gpui::{
    AnyElement, Context, HighlightStyle, Hsla, IntoElement, Pixels, Role, SharedString, StyledText, TextLayout,
    UnderlineStyle, Window, base, div, list, prelude::*, px, relative,
};
use keating_contracts::paper::SavedAs;
use keating_kit::{ActiveLook as _, Dress as _, Named, dress::SEMIBOLD, named, rem};

use super::{Painted, Read, Side, watch};
use crate::{
    paper::{Block, BlockKind},
    parts::Reading as _,
    printer::Cut,
    rows::Row,
};

/// The size of the text in the web app's rem.
const TEXT: f32 = 0.86;
/// The width of the column, in letters of that size.
const COLUMN: f32 = 36.0;
/// The room beside the column, in rem. The number of the page needs the larger one.
const EDGE: f32 = 1.2;
const FOLIO: f32 = 3.4;
/// Pixels of the window for one point of the page, so that the small print inside a figure can be read.
const FIGURE: f32 = 1.9;
const FORMULA: f32 = FIGURE * 0.8;
/// The ground of a highlighted passage.
pub(super) const YELLOW: u32 = 0xeab308;

/// How one kind of paragraph is set. Sizes and distances count in the size of the text.
struct Style {
    size: f32,
    leading: f32,
    above: f32,
    below: f32,
}

fn style(block: &Block) -> Style {
    let style = |size, leading, above, below| Style { size, leading, above: above * size, below: below * size };
    match (block.kind, block.level) {
        (BlockKind::Title, _) => style(1.55, 1.2, 0.2, 0.4),
        (BlockKind::Heading, None | Some(..=1)) => style(1.28, 1.25, 1.5, 0.5),
        (BlockKind::Heading, Some(2)) => style(1.08, 1.3, 1.3, 0.4),
        (BlockKind::Heading, _) => style(1.0, 1.35, 1.1, 0.3),
        (BlockKind::Byline, _) => style(0.72, 1.5, 0.2, 0.2),
        (BlockKind::Item, _) => style(1.0, 1.62, 0.35, 0.35),
        (BlockKind::Caption, _) => style(0.82, 1.5, 0.3, 1.6),
        (BlockKind::Reference, _) => style(0.82, 1.5, 0.4, 0.4),
        (BlockKind::Note, _) => style(0.68, 1.5, 0.4, 0.4),
        (BlockKind::Paragraph, _) => style(1.0, 1.62, 0.7, 0.7),
        (BlockKind::Figure | BlockKind::Table | BlockKind::Equation, _) => style(1.0, 1.0, 1.0, 0.4),
    }
}

impl Read {
    /// The size of the text, in the web app's rem.
    fn size(&self) -> f32 {
        TEXT * self.zoom
    }

    pub(super) fn text_width(&self) -> Pixels {
        if self.side == Side::Both { self.width / 2.0 } else { self.width }
    }

    pub(super) fn words(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let view = cx.entity();
        let state = self.text.clone();
        let rows = list(state.clone(), move |at, window, cx| view.update(cx, |read, cx| read.row(at, window, cx)));
        div()
            .relative()
            .size_full()
            .child(rows.size_full())
            .child(div().absolute().inset_0().child(base::Scrollbar::vertical(&state)))
    }

    fn row(&mut self, at: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(row) = self.rows.get(at) else { return div().into_any_element() };
        let body = match row {
            Row::Block { page, block } => self.block(at, page, block, window, cx),
            Row::End(section) => {
                let card = self.end(section, window, cx);
                let painting = self.painting.clone();
                let watched = watch(move |bounds, _, _| painting.borrow_mut().ends.push((section, bounds)));
                div().relative().min_h(px(1.0)).children(card).child(watched).into_any_element()
            }
            Row::Foot => {
                // So that the last words can come up to where the eyes are. The list itself cannot be asked while it is laid out.
                div().h(window.viewport_size().height * 0.35).into_any_element()
            }
        };
        let painting = self.painting.clone();
        let watched = watch(move |bounds, _, _| {
            // The words of a paragraph tell of themselves.
            if !matches!(row, Row::Block { .. }) {
                painting.borrow_mut().rows.push(Painted { row: at, bounds, text: None });
            }
        });
        div()
            .relative()
            .w_full()
            .flex()
            .justify_center()
            .child(div().w_full().max_w(rem(self.size() * COLUMN + 2.0 * EDGE)).min_w_0().px(rem(EDGE)).child(body))
            .child(watched)
            .into_any_element()
    }

    /// The distance to the row above. Of two that meet, the larger one counts, as in the web app.
    fn above(&self, at: usize, block: &Block) -> f32 {
        let own = style(block).above;
        let before = at.checked_sub(1).and_then(|before| match self.rows.get(before)? {
            Row::Block { page, block } => Some(style(self.paper.block(page, block)?).below),
            _ => None,
        });
        match before {
            None if at == 0 => own + EDGE / TEXT,
            None => own.min(0.7),
            Some(before) if block.continues => before - 0.2,
            Some(before) => before.max(own),
        }
    }

    fn block(
        &mut self,
        at: usize,
        page: usize,
        index: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let paper = self.paper.clone();
        let Some(block) = paper.block(page, index) else { return div().into_any_element() };
        let of = cx.colours();
        let size = self.size();
        let above = rem(self.above(at, block) * size);
        let is_first = index == 0;
        let room = window.rem_size();
        let column = rem(self.size() * COLUMN + 2.0 * EDGE).to_pixels(room);
        let is_wide = self.text_width() > column + rem(2.0 * (FOLIO - EDGE)).to_pixels(room);
        let folio = is_first.then(|| {
            let number = div().mono(0.5048, cx).text_color(of.ink_faint).child(format!("p. {page}"));
            if is_wide {
                let line = if page > 1 { of.line_soft } else { of.line_soft.opacity(0.0) };
                let number = number.absolute().top_0().left(rem(-FOLIO)).w(rem(2.8)).pt(rem(0.4)).text_right();
                number.border_t_1().border_color(line)
            } else {
                number.mb(rem(0.3)).text_right()
            }
        });
        let body = match self.rows.set(at).cloned() {
            None => self.picture(page, index, block, at, window, cx),
            Some(set) => {
                let marks = set.dressed(&self.marks(at, page, index, block, cx));
                let text = StyledText::new(set.text.clone()).with_highlights(marks);
                let layout = text.layout().clone();
                let role = match block.kind {
                    BlockKind::Title | BlockKind::Heading => Role::Heading,
                    BlockKind::Item | BlockKind::Reference => Role::ListItem,
                    _ => Role::Paragraph,
                };
                let level = if block.kind == BlockKind::Title { 1 } else { usize::from(block.level.unwrap_or(1)) + 1 };
                let is_current = at == self.current;
                self.place(at, role, block.text.clone(), layout, is_current, cx)
                    .when(role == Role::Heading, |this| this.aria_level(level))
                    .map(|this| self.dress(this, block, cx))
                    .flex()
                    .cursor_text()
                    .children(set.mark.clone().map(|mark| div().flex_none().min_w(rem(1.4 * size)).child(mark)))
                    .child(div().flex_1().min_w_0().child(text))
                    .into_any_element()
            }
        };
        div().pt(above).child(div().relative().children(folio).child(body)).into_any_element()
    }

    /// A paragraph that can take the keyboard and that knows where it was painted.
    fn place(
        &self,
        at: usize,
        role: Role,
        name: SharedString,
        layout: TextLayout,
        is_current: bool,
        cx: &Context<Self>,
    ) -> Named {
        let painting = self.painting.clone();
        let watched = watch(move |bounds, _, _| {
            painting.borrow_mut().rows.push(Painted { row: at, bounds, text: Some(layout) });
        });
        let focus = self.focus.clone();
        let (line, ground) = (cx.colours().green_deep, cx.colours().card);
        named(("row", at), role, name)
            .relative()
            .rounded(px(2.0))
            .when(is_current, |this| {
                this.track_focus(&focus).focus_visible(move |style| style.outline_around(line, ground))
            })
            .child(watched)
    }

    fn dress(&self, this: Named, block: &Block, cx: &Context<Self>) -> Named {
        let of = cx.colours();
        let Style { size, leading, .. } = style(block);
        let size = size * self.size();
        match block.kind {
            BlockKind::Byline => this.ui(size, cx).line_height(relative(leading)).text_color(of.ink_soft),
            BlockKind::Note => this.ui(size, cx).line_height(relative(leading)).text_color(of.ink_faint),
            BlockKind::Caption => this.reading(size, leading, cx).text_color(of.ink_soft),
            BlockKind::Title => this.reading(size, leading, cx).font_weight(SEMIBOLD),
            BlockKind::Heading => this
                .reading(size, leading, cx)
                .font_weight(SEMIBOLD)
                .when(block.level.is_some_and(|level| level > 2), Styled::italic),
            _ => this.reading(size, leading, cx),
        }
    }

    /// Everything that is marked in a paragraph, the last on top.
    fn marks(
        &self,
        at: usize,
        page: usize,
        index: usize,
        block: &Block,
        cx: &Context<Self>,
    ) -> Vec<(Range<usize>, HighlightStyle)> {
        let of = cx.colours();
        let under = |colour, thickness, wavy| HighlightStyle {
            underline: Some(UnderlineStyle { thickness: px(thickness), color: Some(colour), wavy }),
            ..HighlightStyle::default()
        };
        let ground = |colour| HighlightStyle { background_color: Some(colour), ..HighlightStyle::default() };
        let is_here = |found: &super::Found| (found.page, found.block) == (page, index);
        let mut marks: Vec<_> = Vec::new();
        let hovered = self.card.link(at).or(self.link.filter(|_| at == self.current));
        for (number, mention) in block.mentions.iter().enumerate() {
            let look = if hovered == Some(number) {
                HighlightStyle { color: Some(of.green_deep), ..under(of.green_deep, 1.5, false) }
            } else {
                under(of.ink_faint.opacity(0.7), 1.0, false)
            };
            marks.push((mention.range(), look));
        }
        for (kind, found) in self.saved.iter().filter(|(_, found)| is_here(found)) {
            let look = match kind {
                SavedAs::Highlight => ground(Hsla::from(gpui::rgb(YELLOW)).opacity(0.3)),
                SavedAs::Lost => under(of.amber, 1.5, true),
                SavedAs::Explained => under(of.green_deep, 1.5, false),
            };
            marks.push((found.start..found.end, look));
        }
        if let Some(found) = self.shown.as_ref().filter(|found| is_here(found)) {
            marks.push((found.start..found.end, ground(of.green.opacity(0.28))));
        }
        if let Some(hit) = self.hit().filter(|hit| (hit.page, hit.block) == (page, index)) {
            let found = HighlightStyle { color: Some(of.paper), ..ground(of.ink) };
            marks.push((hit.start..hit.end, found));
        }
        if let Some(span) = self.passage.span_in(at, block.text.len()) {
            marks.push((span, ground(of.green.opacity(0.3))));
        }
        marks
    }

    /// A figure, a table or a formula as the paper prints it. A press shows it larger.
    fn picture(
        &mut self,
        page: usize,
        index: usize,
        block: &Block,
        at: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let is_formula = block.kind == BlockKind::Equation && !block.text.is_empty();
        let base = if is_formula { FORMULA * self.zoom } else { FIGURE } * cx.look().scale();
        let turned = self.paper.pages.get(page - 1).and_then(|page| page.turned).unwrap_or(0);
        let ink = is_formula.then(|| {
            let ink = gpui::Rgba::from(of.ink);
            [ink.r, ink.g, ink.b].map(|part| (part * 255.0) as u8)
        });
        let area = self.pictures.read(cx).trimmed(page, block.place);
        let room = (self.text_width() - rem(2.0 * EDGE).to_pixels(window.rem_size()) - px(14.0)).max(px(80.0));
        let column = rem(self.size() * COLUMN).to_pixels(window.rem_size()) - px(14.0);
        let points = base.min(f32::from(room.min(column)) / area[2].max(1.0));
        let cut = Cut { page, area: block.place, turned, scale: points * window.scale_factor(), trims: true, ink };
        let name = match &block.label {
            Some(label) => format!("{label}, on page {page}"),
            None if is_formula => format!("Formula: {}", block.text),
            None => format!("Picture on page {page}"),
        };
        let (width, height) = (px(area[2] * points), px(area[3] * points));
        let drawing = super::sheets::drawing(&self.pictures, cut, width, height, name.clone().into(), cx);
        let painting = self.painting.clone();
        let watched =
            watch(move |bounds, _, _| painting.borrow_mut().rows.push(Painted { row: at, bounds, text: None }));
        let is_current = at == self.current;
        let (line, ground) = (of.green_deep, of.card);
        let place = named(("row", at), Role::Group, name.clone())
            .relative()
            .flex()
            .justify_center()
            .when(is_current, |this| {
                this.track_focus(&self.focus).focus_visible(move |style| style.outline_around(line, ground))
            })
            .child(watched);
        if is_formula {
            return place.py(rem(0.35)).child(drawing).into_any_element();
        }
        let what = block.label.clone().unwrap_or_else(|| "this picture".into());
        let show = cx.listener(move |read, _, _, cx| {
            read.larger = Some((page, index));
            cx.notify();
        });
        place
            .child(
                base::Button::new(("picture", at))
                    .accessibility_label(format!("Show {what} larger"))
                    .p(rem(0.35))
                    .framed(of.line_soft)
                    .bg(gpui::white())
                    .cursor_pointer()
                    .hover(|style| style.border_color(of.ink))
                    .focus_visible(|style| style.focus_line(cx))
                    .on_click(show)
                    .child(drawing),
            )
            .into_any_element()
    }
}

/// The line around the paragraph that has the keyboard. It stands a little away from the words.
trait Outlined {
    fn outline_around(self, colour: Hsla, ground: Hsla) -> Self;
}

impl<T: Styled> Outlined for T {
    fn outline_around(self, colour: Hsla, ground: Hsla) -> Self {
        let line = |spread, colour| gpui::BoxShadow {
            color: colour,
            offset: gpui::Point::default(),
            blur_radius: px(0.0),
            spread_radius: px(spread),
            inset: false,
        };
        self.shadow(vec![line(6.0, colour), line(4.0, ground)])
    }
}
