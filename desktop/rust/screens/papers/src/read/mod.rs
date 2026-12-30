//! Reading: the text of a paper, or its printed pages, and everything that can be done with the words in it.

use std::{cell::RefCell, collections::HashMap, rc::Rc, sync::Arc, time::Duration};

use gpui::{
    App, Bounds, Context, Entity, FocusHandle, IntoElement, ListAlignment, ListOffset, ListState, Pixels, Render, Role,
    ScrollEvent, SharedString, Task, TextLayout, Window, canvas, div, prelude::*, px,
};
use keating_contracts::paper::{Place, SavedAs};
use keating_frame::now;
use keating_kit::{ActiveLook as _, named, sheet};
use serde::Deserialize;
use serde_json::json;

use crate::{
    desk::{Desk, Target},
    paper::Paper,
    pictures::{Pictures, Settled},
    rows::{Row, Rows},
};

mod bar;
mod card;
mod ends;
mod passage;
mod rail;
mod sheets;
mod words;

pub(crate) use passage::Picked;

/// The line across the window where the eyes are taken to be, from the top.
const LINE: f32 = 0.18;
/// Rows above and below the window that are laid out already.
const OVERDRAW: f32 = 1_200.0;
/// A guess at the height of a row, until it is laid out. The bar at the side needs it.
const ROW: f32 = 90.0;
/// Below this the contents open over the text.
const NARROW: f32 = 760.0;
/// From here the printed page has room beside the text.
const PAIR: f32 = 1_000.0;
/// The end of a section that flies past is not one that was reached by reading.
const DWELL: Duration = Duration::from_millis(1_500);
/// Words a minute that nobody outruns and still follows. Whoever reaches the end of a section sooner skipped some of it.
const FASTEST: f32 = 900.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Side {
    Text,
    Page,
    Both,
}

/// A part of the paper that is marked, in the text and on the page.
#[derive(Debug, Clone, Deserialize)]
struct Found {
    /// Which of the passages it is.
    #[serde(default)]
    passage: usize,
    #[serde(default)]
    page: usize,
    block: usize,
    start: usize,
    end: usize,
    #[serde(default)]
    rects: Vec<Rect>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
struct Rect {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}

/// What was painted last, for finding the words under the pointer and the place of the eyes.
#[derive(Default)]
struct Painting {
    rows: Vec<Painted>,
    /// The printed pages, without what stands below them.
    sheets: Vec<(usize, Bounds<Pixels>)>,
    ends: Vec<(usize, Bounds<Pixels>)>,
    seen: Option<Seen>,
}

struct Painted {
    row: usize,
    bounds: Bounds<Pixels>,
    text: Option<TextLayout>,
}

/// What the learner has before them.
#[derive(Debug, Clone, PartialEq)]
struct Seen {
    width: Pixels,
    place: Option<(usize, usize)>,
    ends: Vec<usize>,
}

pub(crate) struct Read {
    desk: Entity<Desk>,
    paper: Arc<Paper>,
    pictures: Entity<Pictures>,
    rows: Rows,
    text: ListState,
    sheets: ListState,
    side: Side,
    zoom: f32,
    /// The page and the section at the line of the eyes.
    at: (usize, usize),
    /// The width that text and pages share.
    width: Pixels,
    /// The paragraph that has the keyboard, or would get it.
    current: usize,
    /// Its link that was reached with the arrows.
    link: Option<usize>,
    focus: FocusHandle,
    /// The last scrolling was Keating's, so the place asked for is the one shown.
    is_held: bool,
    painting: Rc<RefCell<Painting>>,
    /// The passages that the learner saved, where they lie.
    saved: Vec<(SavedAs, Found)>,
    asked_for: Vec<(SavedAs, String, String)>,
    /// The words that a link led to.
    shown: Option<Found>,
    passage: passage::Passages,
    find: Option<bar::Find>,
    card: card::Hovered,
    saying: Option<ends::Saying>,
    reaching: HashMap<usize, Task<()>>,
    /// What is shown large.
    larger: Option<sheets::Larger>,
    trail: Option<(SharedString, Target)>,
    /// They were here before, and are told where they stopped.
    resumes: bool,
    shows_contents: bool,
    /// Keating stands beside the text, so the contents keep to their signs.
    pub(crate) is_beside: bool,
    note: Option<Result<SharedString, SharedString>>,
    _marking: Task<()>,
    _going: Task<()>,
    _saving: Task<()>,
}

impl Read {
    pub(crate) fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let state = desk.read(cx);
        let paper = state.paper.clone();
        let stopped = state.opened.place();
        let begun = state.opened.has_begun() || stopped.as_ref().is_some_and(|place| place.page > 1 || place.block > 3);
        let rows = Rows::new(&paper);
        let pictures = cx.new(|cx| Pictures::new(paper.file.clone(), cx));
        cx.observe(&pictures, |_, _, cx| cx.notify()).detach();
        cx.subscribe(&pictures, |read, _, _: &Settled, cx| {
            // A picture that was trimmed takes less room.
            read.text.remeasure();
            cx.notify();
        })
        .detach();
        cx.observe(&desk, |read, _, cx| {
            read.mark(cx);
            cx.notify();
        })
        .detach();
        let list = |count| ListState::new(count, ListAlignment::Top, px(OVERDRAW)).with_uniform_item_height(px(ROW));
        let mut read = Self {
            text: list(rows.len()),
            sheets: list(paper.pages.len()),
            side: if paper.scanned { Side::Page } else { Side::Text },
            zoom: 1.0,
            at: (1, 0),
            width: px(0.0),
            current: 0,
            link: None,
            focus: cx.focus_handle().tab_stop(true),
            is_held: false,
            painting: Rc::default(),
            saved: Vec::new(),
            asked_for: Vec::new(),
            shown: None,
            passage: passage::Passages::new(cx),
            find: None,
            card: card::Hovered::default(),
            saying: None,
            reaching: HashMap::new(),
            larger: None,
            trail: None,
            resumes: begun,
            shows_contents: false,
            is_beside: false,
            note: None,
            _marking: Task::ready(()),
            _going: Task::ready(()),
            _saving: Task::ready(()),
            desk,
            paper,
            pictures,
            rows,
        };
        read.mark(cx);
        if let Some(place) = stopped.filter(|place| begun && place.page <= read.paper.pages.len()) {
            // The text may have been laid out anew since. When its paragraph is gone, the page is still there.
            read.show(place.page, Some(place.block), window, cx);
        }
        read
    }

    /// The page and the section that the learner sees.
    pub(crate) fn at(&self) -> (usize, usize) {
        self.at
    }

    // ── Going somewhere ─────────────────────────────────────────────────────

    /// Shows a place, and marks the words there. With `returns` the bar offers the way back.
    pub(crate) fn go_to(&mut self, target: &Target, returns: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.trail = returns.then(|| {
            let place = self.desk.read(cx).progress().place();
            let block = place.filter(|place| place.page == self.at.0).map(|place| place.block);
            (format!("p. {}", self.at.0).into(), Target { page: self.at.0, block, quote: None })
        });
        self.leave(cx);
        self.show(target.page, target.block, window, cx);
        let Some(quote) = &target.quote else {
            if target.block.is_some() {
                window.focus(&self.focus, cx);
            }
            return;
        };
        let page = target.page;
        let place = self.desk.read(cx).ask::<Option<Found>>("paper.place", json!({ "page": page, "quote": quote }), cx);
        self._going = cx.spawn_in(window, async move |this, cx| {
            let Ok(Some(found)) = place.await else { return };
            this.update_in(cx, |read, window, cx| {
                read.show(page, Some(found.block), window, cx);
                read.shown = Some(Found { page, ..found });
                cx.notify();
            })
            .ok();
        });
    }

    pub(crate) fn go_to_section(&mut self, section: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some((page, block)) = self.paper.sections.get(section).map(|section| (section.page, section.block)) else {
            return;
        };
        self.trail = None;
        self.leave(cx);
        self.settle(page, block, section, cx);
        let top = px(8.0);
        let down = self.depth(page, block);
        put(&self.text, self.rows.of(page, block), move |_| top, window, cx);
        put(&self.sheets, page - 1, move |_| top - down, window, cx);
    }

    /// Shows a page, or a paragraph at the line of the eyes.
    fn show(&mut self, page: usize, block: Option<usize>, window: &mut Window, cx: &mut Context<Self>) {
        let page = page.clamp(1, self.paper.pages.len().max(1));
        let block = block.filter(|block| self.paper.block(page, *block).is_some());
        self.settle(page, block.unwrap_or(0), self.paper.section_at(page, block.unwrap_or(0)), cx);
        let row = self.rows.of(page, block.unwrap_or(0));
        let Some(block) = block else {
            put(&self.text, row, |_| px(8.0), window, cx);
            put(&self.sheets, page - 1, |_| px(0.0), window, cx);
            return;
        };
        let down = self.depth(page, block);
        put(&self.text, row, |height| height * LINE - px(2.0), window, cx);
        put(&self.sheets, page - 1, move |height| height * LINE - px(2.0) - down, window, cx);
    }

    /// Remembers a place that the learner was brought to.
    fn settle(&mut self, page: usize, block: usize, section: usize, cx: &mut Context<Self>) {
        (self.at, self.is_held, self.shown) = ((page, section), true, None);
        (self.current, self.link) = (self.rows.of(page, block), None);
        self.keep_place(page, block, section, cx);
        cx.notify();
    }

    fn keep_place(&self, page: usize, block: usize, section: usize, cx: &mut Context<Self>) {
        let Some(section) = self.paper.sections.get(section) else { return };
        let place = Place { section: section.id.clone(), page, block };
        self.desk.update(cx, |desk, cx| desk.change_later(|progress| progress.set_place(&place, now()), cx));
    }

    /// How far down its printed page a paragraph begins, on the screen.
    fn depth(&self, page: usize, block: usize) -> Pixels {
        let top = self.paper.block(page, block).map_or(0.0, |block| block.place[1]);
        px(self.points(page) * top)
    }

    /// Puts away what lies over the text.
    fn leave(&mut self, cx: &mut Context<Self>) {
        self.passage.clear();
        self.card = card::Hovered::default();
        (self.resumes, self.shows_contents, self.larger) = (false, false, None);
        cx.notify();
    }

    fn choose_side(&mut self, side: Side, window: &mut Window, cx: &mut Context<Self>) {
        self.side = side;
        self.leave(cx);
        let place = self.desk.read(cx).progress().place();
        if let Some(place) = place {
            self.show(place.page, Some(place.block).filter(|block| *block > 0), window, cx);
        }
    }

    fn set_zoom(&mut self, step: f32, cx: &mut Context<Self>) {
        self.zoom = ((self.zoom + step) * 10.0).round().clamp(7.0, 20.0) / 10.0;
        self.text.remeasure();
        self.sheets.remeasure();
        cx.notify();
    }

    // ── What is before the learner ──────────────────────────────────────────

    /// The side that says where the learner is.
    fn is_text(&self) -> bool {
        self.side != Side::Page
    }

    /// Looks at what was painted, and tells the view when it is something else than before.
    fn look(painting: &Rc<RefCell<Painting>>, paper: &Paper, rows: &Rows, view: Bounds<Pixels>, is_text: bool) -> Seen {
        let painting = painting.borrow();
        let line = view.top() + view.size.height * LINE + px(0.5);
        let place = if is_text {
            // The last parts of a paper are too short to ever reach the line.
            let foot = painting.rows.last().filter(|last| rows.get(last.row) == Some(Row::Foot));
            let is_end = foot.is_some_and(|foot| foot.bounds.bottom() <= view.bottom() + px(4.0));
            let above = painting.rows.iter().rfind(|row| row.bounds.top() <= line);
            let row = if is_end { painting.rows.last() } else { above.or(painting.rows.first()) };
            row.and_then(|row| rows.place(row.row))
        } else {
            let sheet = painting.sheets.iter().rfind(|(_, bounds)| bounds.top() <= line).or(painting.sheets.first());
            sheet.and_then(|(number, bounds)| {
                let page = paper.pages.get(number - 1)?;
                let down = (line - bounds.top()) / bounds.size.height * page.height;
                let block = page.blocks.iter().position(|block| block.place[1] + block.place[3] >= down);
                Some((*number, block.unwrap_or(0)))
            })
        };
        let is_seen = |bounds: &Bounds<Pixels>| bounds.top() < view.bottom() && bounds.bottom() >= view.top();
        let ends = painting.ends.iter().filter(|(_, bounds)| is_seen(bounds)).map(|(section, _)| *section).collect();
        Seen { width: view.size.width, place, ends }
    }

    fn see(&mut self, seen: &Seen, window: &mut Window, cx: &mut Context<Self>) {
        if self.width != seen.width {
            self.width = seen.width;
            self.text.remeasure();
            self.sheets.remeasure();
            cx.notify();
        }
        self.reaching.retain(|section, _| seen.ends.contains(section));
        for &section in &seen.ends {
            self.reach(section, window, cx);
        }
        let Some((page, block)) = seen.place.filter(|_| !self.is_held) else { return };
        let section = self.paper.section_at(page, block);
        let was = std::mem::replace(&mut self.at, (page, section));
        if self.side == Side::Both && was.0 != page {
            let down = self.depth(page, block);
            put(&self.sheets, page - 1, move |height| height * LINE - down, window, cx);
        }
        let row = self.rows.of(page, block);
        if self.is_text() && self.current != row {
            (self.current, self.link) = (row, None);
            cx.notify();
        }
        self.keep_place(page, block, section, cx);
        if was != self.at {
            cx.notify();
        }
    }

    /// Notes that a section was read, when its end stays in view and there was time to read it.
    fn reach(&mut self, section: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(part) = self.paper.sections.get(section) else { return };
        let desk = self.desk.read(cx);
        if desk.progress().has_read(&part.id) || self.reaching.contains_key(&section) {
            return;
        }
        let clock = cx.background_executor().clone();
        let needs = Duration::from_secs_f32(part.words as f32 / FASTEST * 60.0);
        let wait = needs.saturating_sub(clock.now().saturating_duration_since(desk.since)).max(DWELL);
        let id = part.id.clone();
        let reached = cx.spawn_in(window, async move |this, cx| {
            clock.timer(wait).await;
            this.update(cx, |read, cx| {
                read.reaching.remove(&section);
                read.desk.update(cx, |desk, cx| {
                    desk.since = cx.background_executor().now();
                    desk.change(|progress| progress.set_read(&id, now()), cx);
                });
            })
            .ok();
        });
        self.reaching.insert(section, reached);
    }

    /// Finds the passages that the learner saved, when they are not the ones that are marked already.
    fn mark(&mut self, cx: &mut Context<Self>) {
        let passages = self.desk.read(cx).passages();
        let passages: Vec<_> = passages
            .into_iter()
            .map(|(_, passage)| (passage.kind, passage.quote.source.id, passage.quote.exact))
            .collect();
        if passages == self.asked_for {
            return;
        }
        self.asked_for.clone_from(&passages);
        let sought: Vec<_> =
            passages.iter().map(|(_, source, exact)| json!({ "source": source, "exact": exact })).collect();
        let marks = self.desk.read(cx).ask::<Vec<Found>>("paper.marks", json!({ "passages": sought }), cx);
        self._marking = cx.spawn(async move |this, cx| {
            let Ok(marks) = marks.await else { return };
            this.update(cx, |read, cx| {
                let kinds = |found: Found| Some((passages.get(found.passage)?.0, found));
                read.saved = marks.into_iter().filter_map(kinds).collect();
                cx.notify();
            })
            .ok();
        });
    }

    /// Pixels of the window for one point of a printed page.
    fn points(&self, page: usize) -> f32 {
        let Some(page) = self.paper.pages.get(page - 1) else { return 1.0 };
        sheets::width(self) / px(page.width.max(1.0))
    }
}

/// Scrolls so that a row begins at some distance below the upper edge. The distance is told once the height of the list
/// is known.
fn put(
    list: &ListState,
    row: usize,
    from_top: impl FnOnce(Pixels) -> Pixels + 'static,
    window: &mut Window,
    cx: &mut Context<Read>,
) {
    list.scroll_to(ListOffset { item_ix: row, offset_in_item: px(0.0) });
    let list = list.clone();
    // The rows above are laid out only now.
    cx.on_next_frame(window, move |_, window, cx| {
        cx.on_next_frame(window, move |_, _, cx| {
            list.scroll_by(-from_top(list.viewport_bounds().size.height));
            cx.notify();
        });
        cx.notify();
    });
}

/// Nothing to see: it tells where an element was painted.
fn watch(told: impl FnOnce(Bounds<Pixels>, &mut Window, &mut App) + 'static) -> impl IntoElement {
    canvas(told, |_, (), _, _| {}).absolute().inset_0()
}

impl Render for Read {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        self.pictures.update(cx, |pictures, cx| pictures.begin_frame(cx));
        let is_narrow = window.viewport_size().width < px(NARROW) * cx.look().scale();
        let painting = self.painting.clone();
        let begin = watch(move |_, _, _| {
            let seen = painting.borrow_mut().seen.take();
            *painting.borrow_mut() = Painting { seen, ..Painting::default() };
        });
        let (painting, paper) = (self.painting.clone(), self.paper.clone());
        let (view, is_text) = (cx.weak_entity(), self.is_text());
        let end = watch(move |bounds, window, cx| {
            let Some(read) = view.upgrade() else { return };
            let seen = Self::look(&painting, &paper, &read.read(cx).rows, bounds, is_text);
            if painting.borrow().seen.as_ref() == Some(&seen) {
                return;
            }
            painting.borrow_mut().seen = Some(seen.clone());
            window.defer(cx, move |window, cx| read.update(cx, |read, cx| read.see(&seen, window, cx)));
        });
        let shows = match self.side {
            Side::Text => div().size_full().child(self.words(window, cx)),
            Side::Page => div().size_full().child(self.pages(window, cx)),
            Side::Both => {
                div().size_full().flex().child(div().flex_1().min_w_0().h_full().child(self.words(window, cx))).child(
                    div().flex_1().min_w_0().h_full().border_l_1().border_color(of.line).child(self.pages(window, cx)),
                )
            }
        };
        let page = named("paper", Role::Region, "Paper")
            .relative()
            .flex_1()
            .min_h_0()
            .bg(of.card)
            .child(begin)
            .child(shows)
            .child(end)
            .on_scroll(cx.listener(|read, _: &ScrollEvent, _, cx| {
                read.is_held = false;
                read.card = card::Hovered::default();
                cx.notify();
            }));
        let page = self.with_pointer(page, cx);
        let column = div()
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .flex_col()
            .child(self.bar(is_narrow, window, cx))
            .children(self.finder(cx))
            .children(self.resume(cx))
            .children(self.notes(cx))
            .child(page);
        let rail = (!is_narrow).then(|| self.rail(!self.is_beside, cx));
        let contents = self.shows_contents.then(|| {
            let title = format!("Contents, {}", crate::parts::plural(self.paper.pages.len(), "page"));
            sheet("contents", title, close(cx, |read| read.shows_contents = false))
                .child(div().h(window.viewport_size().height * 0.7).child(self.rail(true, cx)))
        });
        named("read", Role::Group, "Read")
            .size_full()
            .flex()
            .on_key_down(cx.listener(Self::press))
            .children(rail)
            .child(column)
            .children(self.moves(window, cx))
            .children(self.mention(window, cx))
            .children(self.large(window, cx))
            .children(contents)
    }
}

/// Puts something away again.
fn close(cx: &Context<Read>, away: fn(&mut Read)) -> impl Fn(&mut Window, &mut App) + 'static {
    let view = cx.weak_entity();
    move |_, cx| {
        view.update(cx, |read, cx| {
            away(read);
            cx.notify();
        })
        .ok();
    }
}
