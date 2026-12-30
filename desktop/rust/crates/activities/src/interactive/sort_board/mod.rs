//! A board on which each thing is put where it belongs: steps in their order, examples in groups, or names on a
//! picture.

mod paint;
mod plan;

use std::{cell::RefCell, rc::Rc, sync::Arc};

use gpui::{AnyElement, App, Context, IntoElement, Window, base, div, prelude::*, px, relative};
use keating_contracts::{
    document::{
        chart::{Area, Point, Size},
        interactive::Share,
    },
    interactive::{
        Note, Tone,
        sort_board::{Layout, Miss, Place, SortBoard, SortRun, Verdict},
    },
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, rem, words};

use super::{
    desk::{Desk, Drawn, Kind, Said},
    hold::{Held, Holding, glide, keys},
};
use crate::{
    fitted::fitted,
    pen::{Tints, at, picture, zoom},
};
use paint::Paint;
use plan::{Laid, Sheet};

/// Around an item, for the line that shows where the keyboard is.
const EDGE: f32 = 5.0;

/// The board as it is shown now, maybe with something in the hand.
struct Shown {
    run: SortRun,
    sheet: Rc<Sheet>,
    laid: Laid,
}

pub(super) struct Board {
    run: SortRun,
    held: Option<Held<usize, Place>>,
    /// Where everything lay when it was drawn last.
    sheet: Rc<RefCell<Option<Rc<Sheet>>>>,
}

impl Board {
    pub fn new(board: SortBoard) -> Self {
        Self { run: SortRun::new(Arc::new(board)), held: None, sheet: Rc::default() }
    }

    /// The board as it would be with an item somewhere else.
    fn with(&self, item: usize, place: Place) -> SortRun {
        let mut run = self.run.clone();
        run.put(item, place);
        run
    }

    /// The place of the thing that is held is shown before it is put there. The others make room.
    fn preview(&self) -> SortRun {
        let place = self.held.as_ref().and_then(|held| Some((held.thing, held.place?)));
        place.map_or_else(|| self.run.clone(), |(item, place)| self.with(item, place))
    }
}

impl Kind for Board {
    const GLYPH: Glyph = Glyph::Shapes;

    fn title(&self) -> &str {
        &self.run.board().title
    }

    fn instructions(&self) -> Option<&str> {
        self.run.board().instructions.as_deref()
    }

    fn count(&self) -> Option<String> {
        Some(self.run.count())
    }

    fn note(&self) -> Option<Note> {
        let (hint, is_solved) = (self.run.hint(), self.is_solved());
        let words = if self.run.is_checked() { hint } else { format!("{hint} {}", keys("one")) };
        Some(Note { words, tone: if is_solved { Tone::Good } else { Tone::Plain } })
    }

    fn can_undo(&self) -> bool {
        self.run.can_undo()
    }

    fn undo(&mut self) -> Option<String> {
        self.run.undo()
    }

    fn has_begun(&self) -> bool {
        self.run.has_begun()
    }

    fn restart(&mut self) -> Option<String> {
        self.run.restart()
    }

    fn is_solved(&self) -> bool {
        self.run.is_checked() && self.run.misses().is_empty()
    }

    fn share(&self) -> Option<Share> {
        self.run.share()
    }

    fn draw(desk: &mut Desk<Self>, _: &mut Window, cx: &mut Context<Desk<Self>>) -> Drawn {
        let (view, run, known) = (cx.entity(), desk.kind.run.clone(), desk.kind.sheet.clone());
        let plan = move |width: f32, window: &mut Window, cx: &mut App| {
            let sheet = Rc::new(Sheet::new(&run, width, window, cx));
            let height = sheet.lay(&run).height;
            (sheet, height)
        };
        let draw = move |plan: Rc<(Rc<Sheet>, f32)>, window: &mut Window, cx: &mut App| {
            *known.borrow_mut() = Some(plan.0.clone());
            view.update(cx, |desk, cx| desk.stage(&plan.0, plan.1, window, cx))
        };
        let run = &desk.kind.run;
        let label = if run.is_checked() { run.retry_label() } else { Some(run.check_label()) };
        let check = label.map(|label| {
            button("check", label)
                .small()
                .primary()
                .disabled(!desk.is_open || !(run.is_checked() || run.can_check()))
                .on_click(cx.listener(|desk, _, window, cx| {
                    let run = &mut desk.kind.run;
                    let said = if run.is_checked() { run.retry() } else { run.check() };
                    // When all is right this button goes, and sharing is what comes next.
                    if desk.kind.is_solved() {
                        window.focus(&desk.for_share, cx);
                    }
                    desk.moved(said, cx);
                }))
                .into_any_element()
        });
        let misses: Vec<_> = run.misses().iter().map(|miss| explained(run, miss, cx)).collect();
        Drawn {
            stage: Some(fitted(plan, |(_, height)| *height, draw).into_any_element()),
            below: misses,
            buttons: check.into_iter().collect(),
        }
    }
}

/// Why an item was not right, or that it was right by luck.
fn explained(run: &SortRun, miss: &Miss, cx: &App) -> AnyElement {
    let (of, tints) = (cx.colours(), Tints::new(cx));
    let colour = if miss.verdict == Verdict::Lucky { tints.accent } else { tints.warn };
    let name = run.board().items[miss.item].label.clone();
    let remark = miss.verdict.remark().map(|remark| words(format!("· {remark}")).text_color(of.ink_soft));
    div()
        .pl(rem(0.42))
        .border_l_2()
        .border_color(colour)
        .ui(0.654, cx)
        .line_height(relative(1.5))
        .child(
            div().flex().flex_wrap().gap_x(rem(0.24)).child(words(name).font_weight(dress::SEMIBOLD)).children(remark),
        )
        .child(words(miss.words.clone()))
        .into_any_element()
}

impl Holding for Board {
    type Thing = usize;
    type Place = Place;

    fn held(&self) -> Option<&Held<usize, Place>> {
        self.held.as_ref()
    }

    fn hand(&mut self) -> &mut Option<Held<usize, Place>> {
        &mut self.held
    }

    fn name(&self, item: usize) -> String {
        self.run.name(item)
    }

    fn can_hold(&self, item: usize) -> bool {
        self.run.can_move(item)
    }

    fn standing(&self, item: usize) -> Option<String> {
        let place = self.words(item, self.run.place(item));
        let more = match self.run.verdict(item) {
            None if self.run.is_locked(item) => ", right",
            None if self.run.is_unsure(item) => ", marked unsure",
            None => "",
            Some(Verdict::Right) => ", right",
            Some(Verdict::Lucky) => ", right, but unsure",
            Some(Verdict::Wrong | Verdict::Doubted) => ", not right yet",
        };
        Some(format!("{place}{more}"))
    }

    fn area(&self, item: usize) -> Option<Area> {
        Some(self.sheet.borrow().as_ref()?.lay(&self.run).items[item])
    }

    fn place(&self, item: usize) -> Option<Place> {
        Some(self.run.place(item))
    }

    fn places(&self, item: usize) -> Vec<Place> {
        self.run.places(item)
    }

    /// In a group the order does not matter, so there is one place in each.
    fn stops(&self, item: usize) -> Vec<Place> {
        let (mut places, now) = (self.run.places(item), self.run.place(item));
        if matches!(self.run.board().layout, Layout::Groups) {
            let is_now_in = |zone: usize| matches!(now, Place::Zone { zone: other, .. } if other == zone);
            let last = |zone: usize| self.run.zone(zone).iter().filter(|other| **other != item).count();
            places.retain(|place| match *place {
                Place::Zone { zone, .. } if is_now_in(zone) => *place == now,
                Place::Zone { zone, at } => at == last(zone),
                Place::Tray => true,
            });
        }
        places
    }

    fn distance(&self, item: usize, place: Place, pointer: Point) -> Option<f32> {
        let sheet = self.sheet.borrow();
        let sheet = sheet.as_ref()?;
        Some(sheet.distance(&sheet.lay(&self.with(item, place)), item, place, pointer))
    }

    fn words(&self, item: usize, place: Place) -> String {
        let run = &self.run;
        let Place::Zone { zone, at } = place else { return "Not placed".to_owned() };
        let mut others = run.zone(zone).iter().filter(|other| **other != item);
        match &run.board().layout {
            Layout::Groups => run.board().zones[zone].label.clone(),
            Layout::Picture { .. } => {
                let taken = others.next().map(|other| format!(", where {} is now", run.name(*other)));
                format!("Spot {}{}", zone + 1, taken.unwrap_or_default())
            }
            layout => {
                let stop = if matches!(layout, Layout::Loop { .. }) { "Station" } else { "Step" };
                let before = at.checked_sub(1).and_then(|before| others.nth(before));
                let before = before.map(|before| format!(", after {}", run.name(*before)));
                format!("{stop} {}{}", at + 1, before.unwrap_or_default())
            }
        }
    }

    fn put(
        desk: &mut Desk<Self>,
        item: usize,
        place: Place,
        _: &mut Window,
        _: &mut Context<Desk<Self>>,
    ) -> Option<Said> {
        desk.kind.run.put(item, place).map(Said::from)
    }
}

impl Desk<Board> {
    /// The board with its items. `height` is that without the thing in the hand, so that the page stays as it is
    /// while the learner looks for its place.
    fn stage(&mut self, sheet: &Rc<Sheet>, height: f32, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let (run, zoom) = (self.kind.preview(), zoom(window));
        let mut laid = sheet.lay(&run);
        for group in &mut laid.groups {
            group.height = group.height.min(height - group.y - 8.0);
        }
        let held = self.kind.held.as_ref();
        let (is_held, aim) = (held.is_some(), held.and_then(|held| held.place));
        let in_hand = held.and_then(|held| {
            let Area { width, height, .. } = laid.items[held.thing];
            Some((held.thing, held.corner(width, height)?))
        });
        let shown = Rc::new(Shown { run, sheet: sheet.clone(), laid });
        let ghost = in_hand.map(|(item, _)| {
            let ghost = self.piece(&shown, item, shown.laid.items[item], window);
            div().absolute().inset_0().opacity(0.3).child(ghost)
        });
        let mut order: Vec<_> = (0..shown.laid.items.len()).collect();
        // What is in the hand lies over everything else.
        order.sort_by_key(|item| in_hand.is_some_and(|(held, _)| held == *item));
        let items: Vec<_> = order
            .into_iter()
            .flat_map(|item| {
                let corner = in_hand.filter(|(held, _)| *held == item).map(|(_, corner)| corner);
                self.item(&shown, item, corner, window, cx)
            })
            .flatten()
            .collect();
        let below = picture(zoom, move |pen| {
            let paint = Paint::new(pen, is_held);
            paint::field(pen, &shown.sheet, &shown.laid, &shown.run, aim, &paint);
        });
        div()
            .relative()
            .size_full()
            .child(self.watch(cx))
            .child(below)
            .children(ghost)
            .children(items)
            .into_any_element()
    }

    /// A box with the picture of an item in it.
    fn piece(&self, shown: &Rc<Shown>, item: usize, area: Area, window: &Window) -> gpui::Div {
        let (shown, zoom) = (shown.clone(), zoom(window));
        let is_held = self.kind.held.as_ref().is_some_and(|held| held.thing == item);
        let size = Size { width: area.width, height: area.height };
        div()
            .absolute()
            .left(px(area.x * zoom))
            .top(px(area.y * zoom))
            .w(px(area.width * zoom))
            .h(px(area.height * zoom))
            .child(picture(zoom, move |pen| {
                let paint = Paint::new(pen, is_held);
                paint::item(pen, &shown.sheet, &shown.run, item, size, &paint);
            }))
    }

    /// An item, and the `?` beside it. One that is in the hand has its corner there.
    fn item(
        &self,
        shown: &Rc<Shown>,
        item: usize,
        in_hand: Option<Point>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> [Option<AnyElement>; 2] {
        let (zoom, of) = (zoom(window), cx.colours());
        let laid = shown.laid.items[item];
        let area = in_hand.map_or(laid, |Point { x, y }| Area { x, y, ..laid });
        let area = glide(("item", item), area, in_hand.is_some(), window, cx);
        let skirt = shown.sheet.skirt(&shown.run, item);
        let is_held = self.kind.held.as_ref().is_some_and(|held| held.thing == item);
        let margin = |length: f32| px(length * zoom);
        let button = self
            .thing(("item", item), item, cx)
            .absolute()
            .left(margin(area.x - skirt.width - EDGE))
            .top(margin(area.y - EDGE))
            .w(margin(area.width + 2.0 * (skirt.width + EDGE)))
            .h(margin(area.height + skirt.height + 2.0 * EDGE))
            .rounded(margin(10.0))
            .when(is_held, |this| this.bg(of.card).border_1().border_color(of.line).raised(cx))
            .focus_visible(|style| style.focus_line(cx))
            .child(self.piece(shown, item, Area { x: skirt.width + EDGE, y: EDGE, ..area }, window))
            .into_any_element();

        let has_doubt = self.kind.run.can_move(item) && self.kind.run.place(item) != Place::Tray && !is_held;
        let doubt = has_doubt.then(|| {
            let is_unsure = self.kind.run.is_unsure(item);
            let size = Size { width: area.width, height: area.height };
            let middle = shown.sheet.parts(item, size).doubt;
            base::Toggle::new(("unsure", item))
                .accessibility_label(format!("Unsure about {}", self.kind.run.name(item)))
                .pressed(is_unsure)
                .disabled(!self.is_open)
                .on_change({
                    let desk = cx.entity();
                    move |_, _, _, cx| {
                        desk.update(cx, |desk, cx| {
                            let said = desk.kind.run.doubt(item);
                            desk.moved(said, cx);
                        });
                    }
                })
                .absolute()
                .left(margin(area.x + middle.x - 13.0))
                .top(margin(area.y + middle.y - 13.0))
                .size(margin(26.0))
                .rounded_full()
                .occlude()
                .cursor_pointer()
                .focus_visible(|style| style.focus_line(cx))
                .child(picture(zoom, move |pen| {
                    let paint = Paint::new(pen, false);
                    paint::doubt(pen, at(13.0, 13.0), is_unsure, &paint);
                }))
                .into_any_element()
        });
        [Some(button), doubt]
    }
}
