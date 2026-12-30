//! The numbers behind a drawing, to read one by one.

use gpui::{App, Div, SharedString, Stateful, Window, base, div, prelude::*, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, rem};

/// A button that opens a table. Its rows are only asked for while it is open.
pub(crate) fn table<const COLUMNS: usize>(
    id: &'static str,
    caption: String,
    head: [String; COLUMNS],
    rows: impl FnOnce() -> Vec<[String; COLUMNS]>,
    window: &mut Window,
    cx: &mut App,
) -> Stateful<Div> {
    let state = window.use_keyed_state(id, cx, |_, _| false);
    let is_open = *state.read(cx);
    let opened = is_open.then(|| draw(caption.into(), head, rows(), cx));
    let opener = button("open", "View as table").ghost().small().glyph(Glyph::Menu).expanded(is_open);
    let opener = opener.on_click(move |_, _, cx| {
        state.update(cx, |is_open, cx| {
            *is_open = !*is_open;
            cx.notify();
        });
    });
    div()
        .id(id)
        .flex()
        .flex_col()
        .items_start()
        .gap(rem(0.2))
        .child(div().ml(rem(-0.34)).child(opener))
        .children(opened)
}

fn draw<const COLUMNS: usize>(
    caption: SharedString,
    head: [String; COLUMNS],
    rows: Vec<[String; COLUMNS]>,
    cx: &App,
) -> base::Table {
    let of = cx.colours();
    let count = rows.len() + 1;
    let row = |place: usize| base::TableRow::new(("row", place), place + 1).flex().border_b_1().border_color(of.line);
    let head = head.into_iter().enumerate().map(|(place, name)| {
        base::TableHead::new(("head", place), place + 1)
            .aria_label(name.clone())
            .flex_1()
            .min_w_0()
            .p(rem(0.2))
            .font_weight(dress::BOLD)
            .child(name)
    });
    let rows = rows.into_iter().enumerate().map(|(index, cells)| {
        let cells = cells.into_iter().enumerate().map(|(place, cell)| {
            base::TableCell::new(("cell", place), place + 1)
                .aria_label(cell.clone())
                .flex_1()
                .min_w_0()
                .p(rem(0.2))
                .when(place == 0, |this| this.font_weight(dress::BOLD))
                .child(cell)
        });
        row(index + 1).children(cells)
    });
    base::Table::new("table")
        .accessibility_label(caption.clone())
        .row_count(count)
        .column_count(COLUMNS)
        .w_full()
        .mono(0.57, cx)
        .line_height(relative(1.4))
        .child(base::TableCaption::new("caption").pb(rem(0.2)).text_color(of.ink_soft).child(caption))
        .child(base::TableHeader::new("header").child(row(0).children(head)))
        .child(base::TableBody::new("body").children(rows))
}
