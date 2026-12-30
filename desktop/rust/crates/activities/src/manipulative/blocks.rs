//! Hundreds, tens and ones as blocks. Ten ones are as long as a ten, and ten tens as large as a hundred.

use gpui::{AnyElement, App, Context, IntoElement, Role, Window, div, prelude::*, px, relative};
use keating_contracts::document::{
    chart::Area,
    manipulative::{Column, MAX_IN_COLUMN},
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, icon_button, named, rem};

use super::ManipulativeView;
use crate::{
    aloud::aloud_if,
    parts::fact,
    pen::{Tints, mix, picture, stroke, zoom},
};

/// How long a one is, in the web app's pixels.
const ONE: f32 = 6.0;

pub(super) fn draw(view: &ManipulativeView, window: &Window, cx: &mut Context<ManipulativeView>) -> AnyElement {
    let (of, zoom) = (cx.colours(), zoom(window));
    let columns = view.state.blocks().into_iter().enumerate().map(|(index, (column, count))| {
        let (across, down, width) = match column {
            Column::Hundreds => (10, 10, 0.47),
            Column::Tens => (1, 10, 0.3),
            Column::Ones => (1, 1, 0.23),
        };
        let blocks = div()
            .flex_1()
            .min_h(rem(2.6))
            .flex()
            .flex_wrap()
            .items_end()
            .content_end()
            .gap(px(4.0 * zoom))
            // Five in a row are seen at once.
            .when(column == Column::Ones, |this| this.max_w(px(zoom * (5.0 * ONE + 4.0 * 4.0 + 1.0))))
            .children((0..count).map(|_| block(across, down, zoom, cx)));
        let step = |id: &'static str, glyph, name: String, by: i64, is_last: bool| {
            view.is_task().then(|| {
                icon_button(id, glyph, name)
                    .small()
                    .disabled(!view.is_open || is_last)
                    .on_click(cx.listener(move |view, _, _, cx| view.change(|state| state.build(column, by), cx)))
            })
        };
        let less = step("less", Glyph::Minus, format!("Take away a {}", column.block()), -1, count == 0);
        let more = step("more", Glyph::Plus, format!("Add a {}", column.block()), 1, count >= MAX_IN_COLUMN);
        let number = div()
            .min_w(rem(1.2))
            .flex()
            .justify_center()
            .mono(0.8, cx)
            .font_weight(dress::BOLD)
            .line_height(relative(1.0))
            .child(count.to_string());
        named(("column", index), Role::Group, format!("{}: {count}", column.name()))
            .w(relative(width))
            .min_w(rem(4.6))
            .flex()
            .flex_col()
            .gap(rem(0.24))
            .when(index > 0, |this| this.pl(rem(0.58)).border_l_1().border_color(of.line_soft))
            .child(fact(column.name(), cx))
            .child(blocks)
            .child(div().flex().items_center().gap(rem(0.2)).children(less).child(number).children(more))
    });
    let columns = div().flex().gap(rem(0.58)).children(columns.collect::<Vec<_>>());

    let (name, total) = (if view.is_task() { "Your number" } else { "Number" }, view.state.total());
    let total = named("total", Role::Status, format!("{name} {total}"))
        .pt(rem(0.34))
        .border_t_1()
        .border_color(of.line_soft)
        .child(fact(name, cx))
        .child(
            div().mono(0.9, cx).font_weight(dress::BOLD).line_height(relative(1.3)).child(total.to_string()), //
        );
    let total = aloud_if(view.has_begun, total);
    div().flex().flex_col().gap(rem(0.34)).child(columns).child(total).into_any_element()
}

/// A block that is so many ones wide and high.
fn block(across: u16, down: u16, zoom: f32, cx: &App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let (fill, inner) = (mix(Tints::new(cx).accent, 0.35, of.paper), mix(of.ink, 0.45, gpui::transparent_black()));
    let (width, height) = (f32::from(across) * ONE, f32::from(down) * ONE);
    let drawing = picture(zoom, move |pen| {
        let area = Area { x: 0.5, y: 0.5, width: width - 1.0, height: height - 1.0 };
        pen.block(area, 0.0, Some(fill), Some(stroke(of.ink, 1.0)));
        for line in 1..across {
            let area = Area { x: f32::from(line) * ONE - 0.3, y: 1.0, width: 0.6, height: height - 2.0 };
            pen.block(area, 0.0, Some(inner), None);
        }
        for line in 1..down {
            let area = Area { x: 1.0, y: f32::from(line) * ONE - 0.3, width: width - 2.0, height: 0.6 };
            pen.block(area, 0.0, Some(inner), None);
        }
    });
    div().relative().flex_none().w(px(width * zoom)).h(px(height * zoom)).child(drawing)
}
