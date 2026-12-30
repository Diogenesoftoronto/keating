//! The pages as they were printed, with the learner's marks on them.

use gpui::{
    AnyElement, Context, Entity, Hsla, ImageSource, IntoElement, ObjectFit, Pixels, Role, SharedString, Window, base,
    div, img, list, prelude::*, px, rgb,
};
use keating_contracts::paper::SavedAs;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, named, rem, sheet, words};

use super::{Read, Rect, Side, close, watch, words::YELLOW};
use crate::{
    pictures::{Look, Pictures},
    printer::{Area, Cut},
};

/// A page is never wider than this, in rem, unless the learner makes it larger.
const WIDEST: f32 = 62.0;
const EDGE: f32 = 0.6;

/// The width of a printed page on the screen.
pub(super) fn width(read: &Read) -> Pixels {
    let room = if read.side == Side::Both { read.width / 2.0 } else { read.width };
    let largest = px(WIDEST * 20.8);
    (room - px(26.0)).min(largest).max(px(120.0)) * read.zoom
}

/// A picture of a part of a page, in its place from the beginning, so that nothing moves when it comes.
pub(super) fn drawing(
    pictures: &Entity<Pictures>,
    cut: Cut,
    width: Pixels,
    height: Pixels,
    name: SharedString,
    cx: &mut Context<Read>,
) -> impl IntoElement + use<> {
    let look = pictures.update(cx, |pictures, cx| pictures.look(cut, cx));

    let (picture, has_failed) = match look {
        Look::Drawn(picture) => (Some(picture), false),
        Look::Drawing(picture) => (picture, false),
        Look::Failed => (None, true),
    };
    let shown = picture.map(|picture| img(ImageSource::Render(picture)).size_full().object_fit(ObjectFit::Fill));
    let pictures = pictures.downgrade();
    let failed = has_failed.then(|| {
        let again = move |_: &gpui::ClickEvent, _: &mut Window, cx: &mut gpui::App| {
            pictures.update(cx, |pictures, cx| pictures.forgive(cx)).ok();
        };
        div()
            .absolute()
            .inset_0()
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(rem(0.4))
            .p(rem(0.5))
            .ui(0.5769, cx)
            .text_color(rgb(0x333333))
            .child(words(format!("This picture could not be drawn. It is on page {} of the PDF.", cut.page)))
            .child(button("draw-again", "Try again").small().glyph(Glyph::Refresh).on_click(again))
    });
    named(SharedString::from(format!("picture {} {:?}", cut.page, cut.area)), Role::Image, name)
        .relative()
        .flex_none()
        .w(width)
        .h(height)
        .children(shown)
        .children(failed)
}

/// A part of a page that is shown large.
#[derive(Debug, Clone)]
pub(super) struct Larger {
    page: usize,
    place: Area,
    title: SharedString,
}

impl Read {
    pub(super) fn pages(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let view = cx.entity();
        let state = self.sheets.clone();
        let rows = list(state.clone(), move |at, window, cx| view.update(cx, |read, cx| read.sheet(at, window, cx)));
        let room = if self.side == Side::Both { self.width / 2.0 } else { self.width };
        let wide = (width(self) + px(26.0)).max(room);
        div()
            .relative()
            .size_full()
            .bg(of.ink.opacity(0.06))
            .child(
                div()
                    .id("sheets")
                    .size_full()
                    .overflow_x_scroll()
                    .child(div().h_full().w(wide).min_w_full().child(rows.size_full())),
            )
            .child(div().absolute().inset_0().child(base::Scrollbar::vertical(&state)))
    }

    /// The sections that end on a page. Their cards stand below it, because nothing fits inside a printed page.
    fn ends_on(&self, page: usize) -> impl Iterator<Item = usize> {
        let sections = &self.paper.sections;
        let last = self.paper.pages.len();
        sections.iter().enumerate().filter_map(move |(at, section)| {
            let end = sections.get(at + 1).map_or(last, |next| {
                section.page.max(if next.block > 0 { next.page } else { next.page.saturating_sub(1) })
            });
            (end == page).then_some(at)
        })
    }

    fn sheet(&mut self, at: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(page) = self.paper.pages.get(at) else { return div().into_any_element() };
        let of = cx.colours();
        let (number, turned) = (page.number, page.turned.unwrap_or(0));
        let width = width(self);
        let points = f32::from(width) / page.width.max(1.0);
        let height = px(page.height * points);
        let area = [0.0, 0.0, page.width, page.height];
        let cut = Cut { page: number, area, turned, scale: points * window.scale_factor(), trims: false, ink: None };
        let drawing = drawing(&self.pictures, cut, width, height, format!("Page {number} as it is printed").into(), cx);
        let place = |rect: &Rect| {
            div()
                .absolute()
                .left(px(rect.x * points))
                .top(px(rect.y * points))
                .w(px(rect.width * points))
                .h(px(rect.height * points))
        };
        // The paper is white whatever colours the window has, and so are the marks on it.
        let green = Hsla::from(rgb(0x166534));
        let saved = self.saved.iter().filter(|(_, found)| found.page == number).flat_map(|(kind, found)| {
            found.rects.iter().map(move |rect| match kind {
                SavedAs::Highlight => place(rect).bg(Hsla::from(rgb(YELLOW)).opacity(0.35)),
                SavedAs::Lost => place(rect).border_b_2().border_dashed().border_color(rgb(0xb45309)),
                SavedAs::Explained => place(rect).border_b_2().border_color(green),
            })
        });
        let shown = self.shown.iter().filter(|found| found.page == number).flat_map(|found| &found.rects);
        let picked = self.passage.rects_on(number);
        let lit = shown.chain(picked).map(|rect| place(rect).bg(green.opacity(0.25)));
        let marks: Vec<_> = saved.chain(lit).collect();
        let painting = self.painting.clone();
        let watched = watch(move |bounds, _, _| painting.borrow_mut().sheets.push((number, bounds)));
        let printed = div()
            .relative()
            .bg(gpui::white())
            .border_1()
            .border_color(of.line)
            .cursor_text()
            .child(drawing)
            .children(marks)
            .child(watched);
        let cards: Vec<_> = if self.side == Side::Both {
            Vec::new()
        } else {
            self.ends_on(number)
                .collect::<Vec<_>>()
                .into_iter()
                .map(|section| self.end_below(section, window, cx))
                .collect()
        };
        div()
            .w_full()
            .flex()
            .flex_col()
            .items_center()
            .pb(rem(EDGE))
            .when(at == 0, |this| this.pt(rem(EDGE)))
            .child(printed)
            .children(cards)
            .into_any_element()
    }

    fn end_below(&mut self, section: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let card = self.end(section, window, cx);
        let painting = self.painting.clone();
        let watched = watch(move |bounds, _, _| painting.borrow_mut().ends.push((section, bounds)));
        div().relative().w(width(self)).min_h(px(1.0)).children(card).child(watched).into_any_element()
    }

    /// Shows a part of a page large, under its name if it has one.
    pub(super) fn enlarge(&mut self, page: usize, place: Area, label: Option<&SharedString>) {
        let title = label.cloned().unwrap_or_else(|| format!("Page {page}").into());
        self.larger = Some(Larger { page, place, title });
    }

    /// A figure or a formula as large as the window has room for.
    pub(super) fn large(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let Larger { page, place, title } = self.larger.clone()?;
        let turned = self.paper.pages.get(page - 1).and_then(|page| page.turned).unwrap_or(0);
        let area = self.pictures.read(cx).trimmed(page, place);
        let view = window.viewport_size();
        let points = (f32::from(view.width - px(120.0)) / area[2]).clamp(1.0, 4.0 * cx.look().scale());
        let cut = Cut { page, area: place, turned, scale: points * window.scale_factor(), trims: true, ink: None };
        let (width, height) = (px(area[2] * points), px(area[3] * points));
        let drawing = drawing(&self.pictures, cut, width, height, format!("{title}, large").into(), cx);
        Some(
            sheet("larger", title, close(cx, |read| read.larger = None)).width(90.0).child(
                div()
                    .id("larger-picture")
                    .w_full()
                    .max_h(view.height * 0.8)
                    .overflow_scroll()
                    .bg(gpui::white())
                    .flex()
                    .justify_center()
                    .child(drawing),
            ),
        )
    }
}
