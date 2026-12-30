//! Every film there is about a codebase, and the way to ask for another.

use std::sync::Arc;

use gpui::{
    AnyElement, Bounds, Context, IntoElement, Pixels, Role, SharedString, Window, base, canvas, div, fill, point,
    prelude::*, px, relative, size,
};
use keating_kit::{
    ActiveLook as _, Colours, Dress as _, Glyph, button, dress, empty, eyebrow, heading, icon, loading, loading_block,
    named, rem, text_field, warning,
};
use keating_screen_codebases::{
    Address,
    blocks::LineOf,
    dress::{Reading as _, scrolls},
    inline::plain,
};

use super::{
    FilmsPage,
    data::{Card, Row, Sheet, Shelf},
    paint::Brush,
    player::{clock, spoken},
};
use crate::map::REM;

/// The page of code on a poster, in the units of its marks, and the edge around them.
const SHEET: f32 = 464.0;
const EDGE: (f32, f32) = (20.0, 14.0);
/// The colours of the pages are those of the films, in the light and in the dark.
const PANE: u32 = 0x0c_15_10;
const RULE: u32 = 0x24_38_2b;

/// The opening card of a film in small: its files on squared paper, the one with the most to see on top.
fn poster(card: &Arc<Card>, of: Colours, name_size: f32) -> impl IntoElement + use<> {
    let card = card.clone();
    canvas(
        |_, _, _| (),
        move |area, (), window, cx| {
            window.with_content_mask(Some(gpui::ContentMask { bounds: area }), |window| {
                let grid = of.ink.opacity(0.07);
                let (step, mut along) = (px(12.0), px(5.0));
                while along < area.size.width.max(area.size.height) {
                    let down = Bounds::new(area.origin + point(along, px(0.0)), size(px(1.0), area.size.height));
                    let across = Bounds::new(area.origin + point(px(0.0), along), size(area.size.width, px(1.0)));
                    window.paint_quad(fill(down, grid));
                    window.paint_quad(fill(across, grid));
                    along += step;
                }
                let count = card.sheets.len();
                for (above, sheet) in card.sheets.iter().enumerate() {
                    let below = count - 1 - above;
                    let left = 0.16 + (below as f32 - above as f32) * 0.04;
                    let top = 0.12 + above as f32 * 0.12;
                    let corner = area.origin + point(area.size.width * left, area.size.height * top);
                    page(
                        sheet,
                        Bounds::new(corner, size(area.size.width * 0.68, area.size.width * 0.68)),
                        of,
                        name_size,
                        window,
                        cx,
                    );
                }
            });
        },
    )
    .absolute()
    .inset_0()
    .size_full()
}

fn page(sheet: &Sheet, area: Bounds<Pixels>, of: Colours, name_size: f32, window: &mut Window, cx: &mut gpui::App) {
    let edge = px(1.5);
    let shade = Bounds::new(area.origin + point(px(3.0), px(3.0)), area.size);
    window.paint_quad(fill(shade, of.line_strong));
    window.paint_quad(gpui::quad(area, px(0.0), gpui::rgb(PANE), edge, of.line_strong, gpui::BorderStyle::Solid));
    let points = (area.size.width * (name_size / 0.68)).max(px(9.0));
    let bar = points * 1.35 + area.size.width * 0.041;
    let run = gpui::TextRun {
        len: sheet.name.len(),
        font: gpui::Font { weight: dress::BOLD, ..gpui::font("JetBrains Mono") },
        color: gpui::white(),
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    let name = window.text_system().shape_line(sheet.name.clone(), points, &[run], None);
    let _ =
        name.paint(area.origin + point(area.size.width * 0.047, edge), bar, gpui::TextAlign::Left, None, window, cx);
    let line = Bounds::new(area.origin + point(edge, bar), size(area.size.width - edge * 2.0, px(1.0)));
    window.paint_quad(fill(line, gpui::rgb(RULE)));
    let inside =
        Bounds::new(line.origin + point(px(0.0), px(1.0)), size(line.size.width, area.size.height - bar - edge * 2.0));
    window.with_content_mask(Some(gpui::ContentMask { bounds: inside }), |window| {
        let scale = inside.size.width / px(SHEET);
        let corner = inside.origin + point(px(EDGE.0 * scale), px(EDGE.1 * scale));
        let mut brush = Brush::new(corner, scale, window, cx);
        for mark in &sheet.marks {
            brush.shape(&mark.shape, mark.colour.0.opacity(0.85));
        }
    });
}

impl FilmsPage {
    fn card(&self, card: &Arc<Card>, is_large: bool, is_narrow: bool, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let seconds = card.seconds.map(spoken);
        let name = [Some(plain(&card.title)), seconds, card.watched.then(|| "watched".to_owned())];
        let name = name.into_iter().flatten().collect::<Vec<_>>().join(", ");
        let tag = |glyph: Glyph, words: SharedString| {
            div()
                .absolute()
                .bottom(rem(0.38))
                .flex()
                .items_center()
                .gap(rem(0.24))
                .py(rem(0.19))
                .px(rem(0.38))
                .border(px(1.5))
                .border_color(of.line_strong)
                .rounded(rem(0.1442))
                .bg(of.card)
                .mono(0.5529, cx)
                .font_weight(dress::SEMIBOLD)
                .child(icon(glyph).size(12.0))
                .child(words)
        };
        let group = SharedString::from(format!("film {}", card.id));
        let picture = div()
            .relative()
            .w_full()
            .aspect_ratio(16.0 / 9.0)
            .overflow_hidden()
            .border(px(1.5))
            .border_color(of.line_strong)
            .rounded(rem(0.1923))
            .bg(of.paper)
            .group_hover(group.clone(), |style| style.border_color(of.green_deep))
            .child(poster(card, of, 0.029))
            .children(card.seconds.map(|seconds| tag(Glyph::Play, clock(seconds).into()).left(rem(0.38))))
            .when(card.watched, |this| {
                this.child(tag(Glyph::Check, "Watched".into()).right(rem(0.38)).text_color(of.green_deep))
            });
        let through = card.through.iter().enumerate().filter(|_| is_large).map(|(at, name)| {
            div()
                .flex()
                .gap(rem(0.43))
                .ui(0.625, cx)
                .line_height(relative(1.45))
                .child(
                    div()
                        .flex_none()
                        .w(rem(0.72))
                        .pt(rem(0.06))
                        .text_right()
                        .mono(0.5288, cx)
                        .font_weight(dress::SEMIBOLD)
                        .text_color(of.ink_faint)
                        .child((at + 1).to_string()),
                )
                .child(div().flex_1().min_w_0().child(LineOf(name.clone())))
        });
        let through: Vec<_> = through.collect();
        let says = div()
            .flex()
            .flex_col()
            .min_w_0()
            .gap(rem(if is_large { 0.3 } else { 0.1 }))
            .child(
                div()
                    .map(|this| match is_large {
                        true => this.reading(1.0577, cx).line_height(relative(1.25)),
                        false => this.ui(0.673, cx).line_height(relative(1.35)),
                    })
                    .font_weight(dress::SEMIBOLD)
                    .child(LineOf(card.title.clone())),
            )
            .child(
                div()
                    .ui(if is_large { 0.673 } else { 0.5769 }, cx)
                    .line_height(relative(1.5))
                    .text_color(of.ink_soft)
                    .child(LineOf(card.about.clone())),
            )
            .when(!through.is_empty(), |this| {
                this.child(div().mt(rem(0.2)).flex().flex_col().gap(rem(0.19)).children(through))
            });
        let id = card.id.clone();
        let is_beside = is_large && !is_narrow;
        base::Button::new(group.clone())
            .accessibility_label(name)
            .group(group)
            .w_full()
            .flex()
            .justify_start()
            .text_left()
            .cursor_pointer()
            .rounded(rem(0.1923))
            .focus_visible(|style| style.focus_line(cx))
            .map(|this| match is_beside {
                true => this.items_center().gap(rem(1.1)),
                false => this.flex_col().items_stretch().gap(rem(0.43)),
            })
            .on_click(cx.listener(move |page, _, _, cx| {
                page.study.update(cx, |study, cx| study.go(Address::Film(id.clone()), cx));
            }))
            .child(
                div()
                    .map(|this| if is_beside { this.w(relative(6.0 / 11.0)).flex_none() } else { this.w_full() })
                    .child(picture),
            )
            .child(says.when(is_beside, |this| this.flex_1()))
            .into_any_element()
    }

    fn ask_for_one(&self, shelf: &Shelf, is_narrow: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_empty = self.about.read(cx).value().trim().is_empty();
        let make = button("make", "Make it")
            .primary()
            .glyph(Glyph::Play)
            .disabled(is_empty)
            .on_click(cx.listener(|page, _, window, cx| page.make(window, cx)));
        let ideas = shelf.ideas.iter().enumerate().map(|(index, idea)| {
            let text = idea.text.clone();
            base::Button::new(("idea", index))
                .accessibility_label(idea.text.clone())
                .flex_none()
                .max_w_full()
                .min_h(rem(1.1538))
                .px(rem(0.3846))
                .py(rem(0.12))
                .border_1()
                .border_color(of.line)
                .rounded(rem(0.1442))
                .text_left()
                .mono(0.5288, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft)
                .cursor_pointer()
                .hover(|style| style.border_color(of.ink).text_color(of.ink))
                .focus_visible(|style| style.focus_line(cx))
                .on_click(cx.listener(move |page, _, window, cx| page.take_idea(text.clone(), window, cx)))
                .child(LineOf(idea.md.clone()))
        });
        let ideas: Vec<_> = ideas.collect();
        named("ask for a film", Role::Form, "Ask for a film")
            .flex()
            .flex_col()
            .gap(rem(0.43))
            .pt(rem(0.77))
            .px(rem(0.82))
            .pb(rem(0.72))
            .border_1()
            .border_color(of.line)
            .rounded(rem(0.1923))
            .bg(of.paper_deep)
            .child(
                div()
                    .flex()
                    .gap(rem(0.43))
                    .map(|this| if is_narrow { this.flex_col().items_start() } else { this.items_end() })
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .when(is_narrow, |this| this.w_full())
                            .child(text_field("Ask for a film of your own", &self.about)),
                    )
                    .child(make),
            )
            .child(named("ideas", Role::Group, "Ideas").flex().flex_wrap().gap(rem(0.29)).children(ideas))
    }

    fn row(&self, row: &Row, columns: usize, cards: &[Arc<Card>], cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let gap = 0.82;
        let lines = cards.chunks(columns).map(|line| {
            let mut drawn: Vec<AnyElement> = line
                .iter()
                .map(|card| div().flex_1().min_w_0().child(self.card(card, false, false, cx)).into_any_element())
                .collect();
            // The last line keeps the width of the others.
            drawn.extend((line.len()..columns).map(|_| div().flex_1().min_w_0().into_any_element()));
            div().flex().items_start().gap(rem(gap)).children(drawn)
        });
        let lines: Vec<_> = lines.collect();
        named(SharedString::from(format!("row {}", row.title)), Role::Region, row.title.clone())
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .child(heading(3, row.title.clone(), cx).ui(0.721, cx).font_weight(dress::SEMIBOLD))
            .when(!row.note.is_empty(), |this| {
                this.child(div().ui(0.5769, cx).text_color(of.ink_faint).child(row.note.clone()))
            })
            .child(div().mt(rem(0.24)).flex().flex_col().gap(rem(0.96)).children(lines))
    }

    pub(super) fn shelf(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let Some(shelf) = self.shelf.clone() else {
            return match &self.trouble {
                Some(trouble) => empty("The films could not be found")
                    .sentence(trouble.clone())
                    .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(
                        |page, _, _, cx| {
                            page.ask_shelf(cx);
                            cx.notify();
                        },
                    )))
                    .into_any_element(),
                None => loading_block("Looking at the films", cx).into_any_element(),
            };
        };
        let unit = window.rem_size() / px(16.0);
        let room = f32::from(window.viewport_size().width) / unit / REM;
        let is_narrow = window.viewport_size().width < px(900.0);
        // As many as fit, each at least eleven and a half rem wide.
        let columns = ((room.min(46.0) - 2.0 + 0.82) / (if is_narrow { 9.5 } else { 11.5 } + 0.82)).max(1.0) as usize;
        let mut page = div()
            .flex()
            .flex_col()
            .gap(rem(1.35))
            .w_full()
            .max_w(rem(46.0))
            .mx_auto()
            .pt(rem(1.35))
            .px(rem(1.0))
            .pb(rem(3.0));
        page = page.child(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.3))
                .child(eyebrow("Films", cx))
                .child(
                    heading(2, "Watch how this code works", cx)
                        .font_family(cx.look().fonts.margin.clone())
                        .text_size(rem(1.3462))
                        .line_height(relative(1.18)),
                )
                .child(div().max_w(rem(24.0)).ui(0.673, cx).line_height(relative(1.5)).text_color(of.ink_soft).child(
                    "Short films that walk through the code itself, a place at a time. Each has captions and \
                         chapters, and any line in it opens in the file.",
                )),
        );
        let is_empty = shelf.whole.is_none() && shelf.rows.is_empty() && !shelf.is_partial;
        if is_empty {
            page = page.child(div().child(empty("No films here yet").glyph(Glyph::Video).sentence(
                "Keating found too little code in this repository to make one by itself. Ask for one about \
                     anything you like.",
            )));
        }
        page = page.children(self.stuck.clone().map(|stuck| warning(stuck, cx)));
        page = page.children(shelf.whole.as_ref().map(|card| self.card(card, true, is_narrow, cx)));
        page = page.child(self.ask_for_one(&shelf, is_narrow, cx));
        for row in &shelf.rows {
            page = page.child(self.row(row, columns, &row.films, cx));
        }
        if shelf.is_partial {
            page = page.child(loading("Looking for the parts of the course", cx));
        }
        scrolls("films").track_scroll(&self.shelf_place).child(page).into_any_element()
    }
}
