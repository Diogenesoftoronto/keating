//! Lines of code beside a question or in an answer: numbered as they are in the file, in their colours, with a mark
//! where one stands out. In a hunt for a mistake a line is chosen by pointing at it.

use std::{ops::Range, rc::Rc};

use gpui::{
    AnyElement, App, Div, Hsla, IntoElement, Role, SharedString, StyledText, Window, base, component::ActiveTheme as _,
    div, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, Dress as _, dress, named, rem};
use keating_screen_codebases::dress::Reading as _;

use crate::data::{CodeRow, Excerpt, LineTone};

const LINE: f32 = 1.0;
/// Spaces for a tab.
const TAB: usize = 2;
/// A long excerpt scrolls inside its frame.
const TALLEST: f32 = 21.0;

pub(crate) type Pick = Rc<dyn Fn(u32, &mut Window, &mut App)>;

/// Which line is chosen, and what happens when another one is. Without `on_pick` it cannot be changed any more.
pub(crate) struct Picking {
    pub picked: Option<u32>,
    pub on_pick: Option<Pick>,
}

/// The letters of a line without tabs, and the places of its colours.
fn letters(row: &CodeRow) -> (String, Vec<(Range<usize>, &str)>) {
    let (mut text, mut column, mut colours) = (String::new(), 0, Vec::new());
    for (kind, part) in &row.parts {
        let from = text.len();
        for letter in part.chars().filter(|letter| !matches!(letter, '\r' | '\n')) {
            let wide = if letter == '\t' { TAB - column % TAB } else { 1 };
            if letter == '\t' {
                text.extend(std::iter::repeat_n(' ', wide));
            } else {
                text.push(letter);
            }
            column += wide;
        }
        if !kind.is_empty() && text.len() > from {
            colours.push((from..text.len(), kind.as_str()));
        }
    }
    (text, colours)
}

fn code(row: &CodeRow, cx: &App) -> StyledText {
    let (text, colours) = letters(row);
    let theme = &cx.theme().highlight_theme;
    let looks: Vec<_> = colours.into_iter().filter_map(|(place, kind)| Some((place, theme.style(kind)?))).collect();
    // An empty line is as high as any other.
    StyledText::new(if text.is_empty() { " ".to_owned() } else { text }).with_highlights(looks)
}

/// What stands before the number of a line that stands out, its colour, the ground, and the word for a screen reader.
fn dress_of(tone: Option<LineTone>, is_picked: bool, cx: &App) -> (Option<(&'static str, Hsla)>, Hsla, &'static str) {
    let of = cx.colours();
    let over = |colour: Hsla, much: f32| of.card.blend(colour.opacity(much));
    match tone {
        Some(LineTone::Right) => (Some(("✓", of.green_deep)), over(of.green, 0.14), ", the right line"),
        Some(LineTone::Wrong) => (Some(("×", of.red)), over(of.red, 0.12), ", not this line"),
        Some(LineTone::Added) => (Some(("+", of.green_deep)), over(of.green, 0.14), ", added"),
        Some(LineTone::Removed) => (Some(("−", of.red)), over(of.red, 0.12), ", removed"),
        Some(LineTone::Cited) => (None, over(of.series[1], 0.1), ", this line settles it"),
        None if is_picked => (None, over(of.ink, 0.09), ""),
        None => (None, of.card, ""),
    }
}

/// The lines in their frame. The name of the frame is its label.
pub(crate) fn excerpt(id: impl Into<SharedString>, shown: &Excerpt, picking: Option<Picking>, cx: &App) -> AnyElement {
    let id = id.into();
    let of = cx.colours();
    let digits = shown.rows.iter().filter_map(|row| row.n.max(row.m)).max().unwrap_or(0).max(100).to_string().len();
    let wide = 0.34 * digits as f32;
    let has_numbers = shown.rows.iter().any(|row| row.n.is_some() || row.m.is_some());
    let count = shown.rows.len();
    let line = |(index, row): (usize, &CodeRow)| {
        let is_picked = picking.as_ref().is_some_and(|picking| picking.picked.is_some() && picking.picked == row.n);
        let (sign, ground, says) = dress_of(row.tone, is_picked, cx);
        let is_marked = row.tone.is_some();
        let cell = |number: Option<u32>| {
            div().flex_none().w(rem(wide)).text_right().child(number.map(|n| n.to_string()).unwrap_or_default())
        };
        let gutter = has_numbers.then(|| {
            div()
                .flex()
                .flex_none()
                .gap(rem(0.4))
                .pr(rem(0.55))
                .code(0.5529, cx)
                .line_height(rem(LINE))
                .text_color(if is_marked { of.ink } else { of.ink_faint })
                .when(is_picked && row.tone.is_none(), |this| this.bg(of.ink).text_color(of.paper))
                .child(
                    div()
                        .w(rem(0.8))
                        .flex_none()
                        .text_center()
                        .font_weight(dress::BOLD)
                        .children(sign.map(|(sign, colour)| div().text_color(colour).child(sign))),
                )
                .child(cell(row.n))
                .children(shown.is_diff.then(|| cell(row.m)))
        });
        let content = |this: Div| {
            this.when(row.tone == Some(LineTone::Cited), |this| {
                this.child(div().absolute().left_0().top_0().h_full().w(px(3.0)).bg(of.series[1]))
            })
            .children(gutter)
            .child(div().flex_none().pr(rem(2.0)).when(!has_numbers, |this| this.pl(rem(0.62))).child(code(row, cx)))
        };
        let body = content(
            div()
                .relative()
                .flex()
                .min_w_full()
                .h(rem(LINE))
                .bg(ground)
                .code(0.625, cx)
                .line_height(rem(LINE))
                .whitespace_nowrap(),
        );
        let place = row.n.or(row.m);
        let name = match place {
            Some(place) => format!("{place}: {}{says}", row.text()),
            None => row.text(),
        };
        let key = SharedString::from(format!("{id} line {index}"));
        match (&picking, row.n) {
            (Some(picking), Some(number)) => {
                let pick = picking.on_pick.clone();
                base::Radio::new(key)
                    .accessibility_label(name)
                    .checked(is_picked)
                    .set_position(index + 1, count)
                    .disabled(pick.is_none())
                    .min_w_full()
                    .when(pick.is_some(), |this| this.cursor_pointer().hover(|style| style.opacity(0.8)))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_change(move |_, _, window, cx| {
                        if let Some(pick) = &pick {
                            pick(number, window, cx);
                        }
                    })
                    .child(body)
                    .into_any_element()
            }
            _ => named(key, Role::ListItem, name).min_w_full().child(body).into_any_element(),
        }
    };
    let lines: Vec<_> = shown.rows.iter().enumerate().map(line).collect();
    let label = shown.label.clone();
    let inside = match &picking {
        Some(_) => base::RadioGroup::new(SharedString::from(format!("{id} choices")))
            .accessibility_label(label.clone())
            .flex()
            .flex_col()
            .flex_none()
            .min_w_full()
            .children(lines)
            .into_any_element(),
        None => div().flex().flex_col().flex_none().min_w_full().children(lines).into_any_element(),
    };
    named(id, Role::List, label)
        .flex()
        .items_start()
        .w_full()
        .max_h(rem(TALLEST))
        .overflow_scroll()
        .py(rem(0.24))
        .border_1()
        .border_color(of.line)
        .rounded(rem(0.1923))
        .bg(of.card)
        .child(inside)
        .into_any_element()
}

/// Code without its frame and without numbers, where a number would give something away. Long lines break.
pub(crate) fn snippet(rows: &[CodeRow], cx: &App) -> Div {
    div()
        .flex()
        .flex_col()
        .min_w_0()
        .code(0.625, cx)
        .line_height(relative(1.6))
        .children(rows.iter().map(|row| div().min_w_0().whitespace_normal().child(code(row, cx))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tab_reaches_to_the_next_stop_and_colours_keep_their_place() {
        let row = CodeRow {
            parts: vec![("".into(), "\t".into()), ("keyword".into(), "if".into()), ("".into(), " é\r".into())],
            ..CodeRow::default()
        };
        assert_eq!(letters(&row), ("  if é".to_owned(), vec![(2..4, "keyword")]));
        assert_eq!(row.text(), "\tif é\r");
    }
}
