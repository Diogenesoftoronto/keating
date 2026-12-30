//! What a citation or "Fig. 2" points to, shown where it stands, so that finding out does not cost the learner their
//! place. The pointer can rest on the card itself, and Escape puts it away.

use std::time::Duration;

use gpui::{Context, IntoElement, Pixels, Point, Role, Task, Window, anchored, deferred, div, point, prelude::*, px};
use keating_kit::{ActiveLook as _, Dress as _, named, rem, words};

use super::Read;
use crate::{
    desk::Target,
    paper::BlockKind,
    parts::{Reading as _, link},
    printer::Cut,
    set::readable,
};

const OPENS: Duration = Duration::from_millis(180);
const CLOSES: Duration = Duration::from_millis(160);
/// The width of the card in rem, without its edge.
const WIDTH: f32 = 22.7;

/// A row, and which of its links.
type Pointed = (usize, usize);

#[derive(Default)]
pub(super) struct Hovered {
    /// The link under the pointer.
    over: Option<Pointed>,
    /// The link whose card is open.
    open: Option<Pointed>,
    _later: Option<Task<()>>,
}

impl Hovered {
    pub(super) fn is_open(&self) -> bool {
        self.open.is_some()
    }

    pub(super) fn is_over_link(&self) -> bool {
        self.over.is_some()
    }

    /// The link of this row that the pointer is on, or whose card is open.
    pub(super) fn link(&self, row: usize) -> Option<usize> {
        self.over.or(self.open).filter(|(at, _)| *at == row).map(|(_, link)| link)
    }
}

impl Read {
    /// The link under the pointer.
    fn link_at(&self, at: Point<Pixels>) -> Option<Pointed> {
        let (row, byte) = self.letter_at(at, true)?;
        let byte = self.rows.set(row)?.own(byte);
        let (page, block) = self.rows.place(row)?;
        let mentions = &self.paper.block(page, block)?.mentions;
        Some((row, mentions.iter().position(|mention| mention.range().contains(&byte))?))
    }

    pub(super) fn point_at(&mut self, at: Point<Pixels>, _: &mut Window, cx: &mut Context<Self>) {
        let over = self.link_at(at);
        if over == self.card.over {
            return;
        }
        self.card.over = over;
        cx.notify();
        match over {
            Some(_) if self.card.open.is_some() => {
                (self.card.open, self.card._later) = (over, None);
            }
            Some(_) => self.turn_later(over, OPENS, cx),
            None => self.turn_later(None, CLOSES, cx),
        }
    }

    fn turn_later(&mut self, to: Option<Pointed>, wait: Duration, cx: &mut Context<Self>) {
        if to == self.card.open {
            self.card._later = None;
            return;
        }
        self.card._later = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(wait).await;
            this.update(cx, |read, cx| {
                read.card.open = to;
                cx.notify();
            })
            .ok();
        }));
    }

    /// Goes from one link of the paragraph to the next, and shows what it points to.
    pub(super) fn step_link(&mut self, is_on: bool, cx: &mut Context<Self>) {
        let place = self.rows.place(self.current);
        let count =
            place.and_then(|(page, block)| self.paper.block(page, block)).map_or(0, |block| block.mentions.len());
        self.link = match self.link {
            _ if count == 0 => None,
            None if is_on => Some(0),
            None => Some(count - 1),
            Some(link) if is_on => (link + 1 < count).then_some(link + 1),
            Some(link) => link.checked_sub(1),
        };
        self.card = Hovered { open: self.link.map(|link| (self.current, link)), ..Hovered::default() };
        cx.notify();
    }

    /// Follows the link under the pointer, if there is one.
    pub(super) fn follow(&mut self, at: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        if let Some((row, link)) = self.link_at(at) {
            self.follow_link(row, link, window, cx);
        }
    }

    pub(super) fn follow_link(&mut self, row: usize, link: usize, window: &mut Window, cx: &mut Context<Self>) {
        let place = self.rows.place(row).and_then(|(page, block)| self.paper.block(page, block));
        let Some(mention) = place.and_then(|block| block.mentions.get(link)) else { return };
        let target = Target { page: mention.page, block: Some(mention.block), quote: None };
        self.go_to(&target, true, window, cx);
    }

    pub(super) fn mention(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let (row, number) = self.card.open.filter(|_| self.passage.span.is_none())?;
        let (page, block) = self.rows.place(row)?;
        let mention = self.paper.block(page, block)?.mentions.get(number)?.clone();
        let target = self.paper.block(mention.page, mention.block)?;
        let at = {
            let painting = self.painting.borrow();
            let painted = painting.rows.iter().find(|painted| painted.row == row)?;
            let text = painted.text.as_ref()?;
            let start = text.position_for_index(self.rows.set(row)?.shown(mention.start))?;
            point(start.x, start.y + text.line_height() + px(6.0))
        };
        let of = cx.colours();
        let sheet = self.paper.pages.get(mention.page - 1)?;
        let is_drawn = |block: &&crate::paper::Block| {
            matches!(block.kind, BlockKind::Figure | BlockKind::Table) && block.label == target.label
        };
        let drawn = (target.kind == BlockKind::Caption).then(|| sheet.blocks.iter().find(is_drawn)).flatten();
        let text = readable(&target.text);
        let (turned, place) = (sheet.turned.unwrap_or(0), drawn.map(|drawn| drawn.place));
        let picture = place.map(|place| {
            let area = self.pictures.read(cx).trimmed(mention.page, place);
            let room = f32::from(rem(WIDTH).to_pixels(window.rem_size()));
            let high = f32::from(window.viewport_size().height) * 0.34;
            let points = (room / area[2]).min(high / area[3]);
            let scale = points * window.scale_factor();
            let cut = Cut { page: mention.page, area: place, turned, scale, trims: true, ink: None };
            let name = drawn.and_then(|drawn| drawn.label.clone()).unwrap_or_else(|| "Picture".into());
            let (width, height) = (px(area[2] * points), px(area[3] * points));
            div().bg(gpui::white()).flex().justify_center().child(super::sheets::drawing(
                &self.pictures,
                cut,
                width,
                height,
                format!("{name}, small").into(),
                cx,
            ))
        });
        let view = cx.weak_entity();
        let go = link("mention-place", format!("Go to it on p. {}", mention.page), move |window, cx| {
            view.update(cx, |read, cx| read.follow_link(row, number, window, cx)).ok();
        });
        let card = named("mention", Role::Tooltip, "What it points to")
            .occlude()
            .w(rem(WIDTH + 1.4))
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.4))
            .px(rem(0.62))
            .py(rem(0.55))
            .border_1()
            .border_color(of.line_strong)
            .rounded(rem(0.24))
            .bg(of.paper)
            .raised(cx)
            .text_color(of.ink)
            .on_hover(cx.listener(|read, is_over: &bool, _, cx| {
                if *is_over {
                    (read.card.over, read.card._later) = (None, None);
                } else {
                    read.turn_later(None, CLOSES, cx);
                }
            }))
            .children(picture)
            .child(words(text).reading(0.601, 1.5, cx).line_clamp(9).text_ellipsis())
            .child(div().ui(0.5769, cx).child(go));
        Some(deferred(anchored().position(at).snap_to_window().child(card)))
    }
}
