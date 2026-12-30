//! What the course holds and how much of it has been shown. The unit in view opens into its lessons, and the lesson
//! into its steps.

use gpui::{AnyElement, Context, IntoElement, Role, SharedString, div, prelude::*, px, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, icon, meter, named, rem, words};
use keating_screen_codebases::{blocks::LineOf, dress::way, inline::plain};

use crate::{
    course::CourseView,
    data::{Answered, Rail, RailRow},
    parts::{Look, counter, dot, row, scroller},
};

impl CourseView {
    pub(crate) fn rail(&self, rail: &Rail, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let head = div()
            .flex_none()
            .flex()
            .flex_col()
            .gap(rem(0.29))
            .px(rem(0.58))
            .pt(rem(0.48))
            .pb(rem(0.43))
            .border_b_1()
            .border_color(of.line_soft)
            .bg(of.paper)
            .mono(0.5048, cx)
            .line_height(relative(1.4))
            .text_color(of.ink_soft)
            .child(words(rail.words.clone()))
            .child(div().flex().child(meter("Units shown", rail.shown, rail.units.max(1.0), of.green_deep, cx)));
        // The unit that is open, with everything under it.
        let open = rail.rows.iter().rposition(|row| row.level > 0).map(|last| {
            let first = rail.rows.iter().position(|row| row.level > 0).unwrap_or(last);
            first.saturating_sub(1)..=last
        });
        let last_unit = rail.rows.iter().rposition(|row| row.level == 0);
        let rows: Vec<_> = rail
            .rows
            .iter()
            .enumerate()
            .map(|(index, one)| {
                let is_open = open.as_ref().is_some_and(|open| open.contains(&index));
                self.rail_row(one, index, is_open, last_unit > Some(index), cx)
            })
            .collect();
        named("the-course", Role::Navigation, "The course")
            .size_full()
            .flex()
            .flex_col()
            .bg(of.paper)
            .child(head)
            .child(div().flex_1().min_h_0().child(scroller("rail", &self.side_scroll).py(rem(0.24)).children(rows)))
    }

    /// Keeps the place of the learner in sight. The rows are the children of the scroller.
    pub(crate) fn show_in_rail(&self, answered: &Answered) {
        let here = answered.rail.as_ref().and_then(|rail| rail.rows.iter().position(|row| row.is_here));
        if let Some(here) = here {
            self.side_scroll.scroll_to_item(here);
        }
    }

    fn rail_row(
        &self,
        one: &RailRow,
        index: usize,
        is_open: bool,
        has_more: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let mark = one.mark.as_ref().and_then(|mark| mark.words.clone());
        let state = (one.level == 0 && one.is_done).then(|| "Shown".to_owned());
        let name = [Some(plain(&one.md)), one.note.as_deref().map(plain), mark, state];
        let name = name.into_iter().flatten().collect::<Vec<_>>().join(", ");
        let is_unit_open = is_open && one.level == 0;
        let id = SharedString::from(format!("rail {index}"));
        // Selecting the current step leaves the address unchanged. Give its question the keyboard again.
        let button = if one.is_here && one.level == 2 {
            way(id, name, cx).w_full().on_click(cx.listener(|view, _, window, cx| view.arrive(window, cx)))
        } else {
            row(id, name, &one.go, &self.go, cx)
        };
        let button = button
            .aria_selected(one.is_here)
            .when(one.is_here, |this| this.bg(of.wash))
            .when(!one.is_here && is_open, |this| this.bg(of.paper_deep));
        let note = one.note.clone().map(|note| {
            div()
                .truncate()
                .text_size(rem(0.5048))
                .line_height(relative(1.4))
                .text_color(if one.is_done && one.level == 1 { of.green_deep } else { of.ink_faint })
                .child(LineOf(note))
        });
        let weight = |is_strong| if is_strong { dress::BOLD } else { dress::MEDIUM };
        let words = |web: f32, is_strong: bool| {
            div()
                .flex_1()
                .min_w_0()
                .ui(web, cx)
                .line_height(relative(1.35))
                .child(div().font_weight(weight(is_strong)).child(LineOf(one.md.clone())))
        };
        match one.level {
            0 => {
                let look = match () {
                    () if one.is_here => Look::Here,
                    () if one.is_done => Look::Done,
                    () => Look::Plain,
                };
                let sign = match &one.n {
                    None => icon(Glyph::Book).size(12.0).inverse(one.is_here).into_any_element(),
                    Some(_) if one.is_done => icon(Glyph::Check).size(12.0).into_any_element(),
                    Some(n) => n.clone().into_any_element(),
                };
                // The line that ties the units together.
                let tie = || div().absolute().left(rem(1.08)).w(px(1.0)).bg(of.line);
                let before = (index > 0).then(|| tie().top_0().h(rem(0.29)));
                let after = has_more.then(|| tie().top(rem(1.44)).bottom_0());
                button
                    .relative()
                    .flex()
                    .items_start()
                    .gap(rem(0.48))
                    .px(rem(0.58))
                    .py(rem(0.36))
                    .children(before)
                    .children(after)
                    .child(counter(sign, 1.0, look, cx))
                    .child(words(0.601, one.is_here || is_unit_open).children(note))
                    .into_any_element()
            }
            1 => button
                .flex()
                .pl(rem(2.06))
                .pr(rem(0.58))
                .py(rem(0.24))
                .child(words(0.5769, one.is_here).children(note))
                .into_any_element(),
            _ => button
                .relative()
                .flex()
                .items_start()
                .gap(rem(0.38))
                .pl(rem(2.44))
                .pr(rem(0.48))
                .py(rem(0.17))
                .child(div().absolute().left(rem(2.01)).top_0().bottom_0().w(px(1.0)).bg(of.line))
                .child(div().pt(rem(0.1)).children(one.mark.as_ref().map(|mark| dot(mark, cx))))
                .child(words(0.5529, one.is_here).children(note))
                .into_any_element(),
        }
    }
}
