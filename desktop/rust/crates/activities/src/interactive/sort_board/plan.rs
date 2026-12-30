//! Where everything on a board lies, in the web app's pixels.

use std::f32::consts::{PI, TAU};

use gpui::{App, SharedString, Window};
use keating_contracts::{
    document::chart::{Area, Point, Size},
    interactive::sort_board::{End, Layout, Place, SortBoard, SortRun},
};

use crate::interactive::pen::{Face, From, at, distance, face};

pub(super) const NAME: Face = face(12.5).strong();
pub(super) const SMALL: Face = face(10.5);
pub(super) const END: Face = face(11.5);
/// From one line of small words to the next.
pub(super) const LEADING: f32 = 13.0;

/// From the edge of the board to what lies on it.
const EDGE: f32 = 14.0;
/// Between two stops of a track.
const GAP: f32 = 18.0;
/// How much of the width of a drawing its height is.
const TALL: f32 = 0.8;
/// Between two columns of groups or names.
const COLUMN: f32 = 12.0;
/// For the number before a name beside a picture.
const NUMBER: f32 = 22.0;
/// What stands at the end of a line of words: the `?`.
const DOUBT: f32 = 24.0;
/// The drawing of an example.
const EXAMPLE: f32 = 40.0;

/// A board at one width, as far as it does not matter where the items lie.
pub(super) struct Sheet {
    pub width: f32,
    /// The names of the items, in lines.
    pub names: Vec<Vec<SharedString>>,
    pub field: Field,
    /// The items that wait. After a check there is none.
    pub tray: Option<Tray>,
    /// How large each item is while it waits, and in its place.
    waiting: Vec<Size>,
    placed: Vec<Size>,
}

pub(super) enum Field {
    Track(Track),
    Groups(Groups),
    Picture(Picture),
}

pub(super) struct Tray {
    pub ground: Area,
    top: f32,
    columns: usize,
    cell: f32,
    gaps: [f32; 2],
}

/// The stops of a process.
pub(super) struct Track {
    /// All stops of one line, with those of its ends.
    stops: Vec<Point>,
    has_start: bool,
    pub stop: Size,
    /// The width of a drawing on the track. Zero when the steps are only words.
    pub art: f32,
    pub name_height: f32,
    pub effects: Vec<Vec<SharedString>>,
    pub links: Vec<Link>,
    pub start: Option<Vec<SharedString>>,
    pub end: Option<Vec<SharedString>>,
    pub middle: Option<Middle>,
    bottom: f32,
}

/// From one stop to another.
pub(super) struct Link {
    pub ends: [usize; 2],
    pub line: Vec<Point>,
}

/// What stands inside a loop.
pub(super) struct Middle {
    pub art: Area,
    pub words: Point,
    pub lines: Vec<SharedString>,
}

pub(super) struct Groups {
    /// Beside each other, or one below the other.
    pub is_wide: bool,
    has_art: bool,
    width: f32,
    /// The part of a group with its name.
    pub head: f32,
    pub hints: Vec<Vec<SharedString>>,
    top: f32,
    /// The height of the largest item.
    highest: f32,
}

pub(super) struct Picture {
    pub corner: Point,
    pub scale: f32,
    /// Where the names go.
    pub slots: Vec<Area>,
    pub spots: Vec<Point>,
    /// Where the numbers of the spots stand. They make room for each other.
    pub markers: Vec<Point>,
    /// The size of a marker.
    pub radius: f32,
    /// From each name to its spot, when the names stand beside the picture.
    pub leaders: Vec<Vec<Point>>,
    bottom: f32,
}

/// How the parts of an item lie on it.
pub(super) struct Parts {
    /// The drawing. It has no width when there is none.
    pub art: Area,
    pub name: Point,
    pub from: From,
    pub effect: Point,
    /// The middle of the `?`, and of the mark after a check.
    pub doubt: Point,
    pub mark: Point,
}

/// Where the items lie now.
pub(super) struct Laid {
    pub items: Vec<Area>,
    /// The ground of each group.
    pub groups: Vec<Area>,
    pub height: f32,
}

/// The height of a name in so many lines, with a rule beside it.
fn beside_rule(lines: usize) -> f32 {
    15.0 * lines as f32 + 9.0
}

/// Where the words under a step stand: right below its name, or below the rule when it has no drawing.
fn under(art: f32, name: &[SharedString], height: f32) -> f32 {
    if art > 0.0 { art * TALL + 18.0 + 14.0 * name.len() as f32 } else { height + 12.0 }
}

fn most(lines: &[Vec<SharedString>]) -> usize {
    lines.iter().map(Vec::len).max().unwrap_or(0)
}

fn highest(sizes: &[Size]) -> f32 {
    sizes.iter().map(|size| size.height).fold(0.0, f32::max)
}

pub(super) fn middle(area: Area) -> Point {
    at(area.x + area.width / 2.0, area.y + area.height / 2.0)
}

/// How far a spot lies outside of an area.
fn outside(area: Area, spot: Point) -> f32 {
    let past = |spot: f32, start: f32, length: f32| (start - spot).max(spot - start - length).max(0.0);
    past(spot.x, area.x, area.width).hypot(past(spot.y, area.y, area.height))
}

impl Sheet {
    pub fn new(run: &SortRun, width: f32, window: &Window, cx: &App) -> Self {
        let board = run.board();
        match &board.layout {
            Layout::Line { .. } | Layout::Loop { .. } => Self::process(run, width, window, cx),
            Layout::Groups => Self::groups(run, width, cx),
            Layout::Picture { .. } => Self::picture(run, width, cx),
        }
    }

    fn process(run: &SortRun, width: f32, window: &Window, cx: &App) -> Self {
        let board = run.board();
        let (is_loop, is_narrow) = (matches!(board.layout, Layout::Loop { .. }), width < 460.0);
        let (start, end, center) = match &board.layout {
            Layout::Line { start, end } => (start.as_ref(), end.as_ref(), None),
            Layout::Loop { center } => (None, None, center.as_ref()),
            _ => (None, None, None),
        };
        let has_art = has_art(board);
        let count = board.items.len() + start.iter().chain(&end).count();
        let room = width - 2.0 * EDGE;
        let (columns, stop) = if is_loop {
            (1, if is_narrow { ((room - 28.0) / 2.0).min(108.0) } else { 124.0 })
        } else {
            let least = if has_art { 100.0 } else { 108.0 };
            let most = (((room + GAP) / (least + GAP)) as usize).clamp(2, 6).min(count);
            let columns = count.div_ceil(count.div_ceil(most));
            (columns, (room + GAP) / columns as f32 - GAP)
        };
        let art = match (has_art, is_loop) {
            (false, _) => 0.0,
            (true, true) => stop - if is_narrow { 14.0 } else { 34.0 },
            (true, false) => (stop - 10.0).min(110.0),
        };
        // A drawing is smaller while it waits, and its name has the same lines as later.
        let small = art.min(if is_narrow { 56.0 } else { 74.0 });
        let usual: f32 = if is_narrow { 70.0 } else { 92.0 };
        let wide = usual.max(longest_word(board, window, cx));
        let cell = if has_art { stop.min(wide).max(small + 14.0) } else { stop };
        let for_name = if has_art { stop.min(cell + 8.0) - 4.0 } else { stop - 14.0 - DOUBT };
        let names = names(board, for_name, cx);
        let name_height = if has_art { 14.0 * most(&names) as f32 + 5.0 } else { beside_rule(most(&names)) };
        let effect =
            |effect: &Option<String>| effect.as_ref().map_or_else(Vec::new, |effect| SMALL.set(effect, stop - 2.0, cx));
        let effects: Vec<_> = board.items.iter().map(|item| effect(&item.effect)).collect();
        let size = |art: f32| {
            let height = if has_art { art * TALL + 6.0 + name_height } else { name_height };
            Size { width: if has_art { art } else { stop }, height }
        };
        let words = |end: Option<&End>| end.map(|end| END.set(&end.label, stop - 4.0, cx));
        let (start, end) = (words(start), words(end));
        let height = size(art).height;
        let bottom = |(name, effect): (&Vec<_>, &Vec<_>)| match effect.len() {
            0 => height,
            lines => under(art, name, height) + LEADING * lines as f32 - 8.0,
        };
        let height = names.iter().zip(&effects).map(bottom).fold(height, f32::max);
        let ends = start.iter().chain(&end).map(Vec::len).max().unwrap_or(0) as f32;
        let for_ends = if ends > 0.0 { art * TALL + LEADING * ends + if has_art { 22.0 } else { 16.0 } } else { 0.0 };
        let stop = Size { width: stop, height: height.max(for_ends) };

        let sizes = |art| vec![size(art); board.items.len()];
        let (waiting, placed) = (sizes(small), sizes(art));
        let gap = if is_narrow { 6.0 } else { 12.0 };
        let tray = Tray::new(run, &waiting, cell, [gap; 2], width);
        let top = tray.as_ref().map_or(EDGE + 8.0, |tray| tray.bottom() + 30.0);
        let shape = Shape { stop, art, name_height, width, top, room };
        let (stops, links, center, bottom) = match (is_loop, is_narrow) {
            (false, _) => shape.line(count, columns),
            (true, true) => shape.two_columns(count, center, window, cx),
            (true, false) => shape.ring(count, center, cx),
        };
        let has_start = start.is_some();
        let field = Field::Track(Track {
            stops,
            has_start,
            stop,
            art,
            name_height,
            effects,
            links,
            start,
            end,
            middle: center,
            bottom,
        });
        Self { width, names, field, tray, waiting, placed }
    }

    fn groups(run: &SortRun, width: f32, cx: &App) -> Self {
        let board = run.board();
        let (count, room) = (board.zones.len() as f32, width - 2.0 * EDGE);
        let beside = (room + COLUMN) / count - COLUMN;
        let is_wide = beside >= 150.0;
        let group = if is_wide { beside } else { room };
        let art = if has_art(board) { EXAMPLE + 8.0 } else { 0.0 };
        let names = names(board, group - 12.0 - DOUBT - art, cx);
        let least = if art > 0.0 { EXAMPLE * TALL + 6.0 } else { 0.0 };
        let sizes: Vec<_> =
            names.iter().map(|name| Size { width: group, height: beside_rule(name.len()).max(least) }).collect();
        let hint = |hint: &Option<String>| hint.as_ref().map_or_else(Vec::new, |hint| SMALL.set(hint, group - 8.0, cx));
        let hints: Vec<_> = board.zones.iter().map(|zone| hint(&zone.hint)).collect();
        let tray = Tray::new(run, &sizes, group, [COLUMN, 8.0], width);
        let field = Field::Groups(Groups {
            is_wide,
            has_art: has_art(board),
            width: group,
            head: 30.0 + LEADING * most(&hints) as f32,
            hints,
            top: tray.as_ref().map_or(EDGE + 4.0, |tray| tray.bottom() + 26.0),
            highest: highest(&sizes),
        });
        Self { width, names, field, tray, waiting: sizes.clone(), placed: sizes }
    }

    fn picture(run: &SortRun, width: f32, cx: &App) -> Self {
        let (board, room) = (run.board(), width - 2.0 * EDGE);
        let is_wide = width >= 540.0;
        let slot = if is_wide { 138.0 } else { (room - GAP) / 2.0 };
        let names = names(board, slot - 46.0, cx);
        let height = beside_rule(most(&names));
        let sizes = |width: f32| vec![Size { width, height }; board.items.len()];
        let (waiting, placed) = (sizes(slot), sizes(slot - NUMBER));
        let tray = Tray::new(run, &waiting, slot, [if is_wide { COLUMN } else { GAP }, 8.0], width);
        let top = tray.as_ref().map_or(EDGE + 10.0, |tray| tray.bottom() + 30.0);
        let field = Field::Picture(Picture::new(board, width, top, Size { width: slot, height }, is_wide));
        Self { width, names, field, tray, waiting, placed }
    }

    pub fn parts(&self, item: usize, size: Size) -> Parts {
        let Size { width, height } = size;
        let art = |y: f32, width: f32| Area { x: 0.0, y, width, height: width * TALL };
        let rule = Parts {
            art: art(0.0, 0.0),
            name: at(10.0, 17.0),
            from: From::Left,
            effect: at(10.0, under(0.0, &self.names[item], height)),
            doubt: at(width - 12.0, height / 2.0),
            mark: at(-1.0, 0.0),
        };
        match &self.field {
            Field::Track(track) if track.art > 0.0 => {
                let below = width * TALL;
                Parts {
                    art: art(0.0, width),
                    name: at(width / 2.0, below + 17.0),
                    from: From::Middle,
                    effect: at(width / 2.0, under(width, &self.names[item], height)),
                    doubt: at(width - 3.0, 5.0),
                    mark: at(3.0, 5.0),
                }
            }
            Field::Groups(groups) => {
                let first = height / 2.0 - 7.0 * (self.names[item].len() as f32 - 1.0) + 4.0;
                let name = at(10.0, first.max(17.0));
                if groups.has_art {
                    let art = art((height - EXAMPLE * TALL) / 2.0, EXAMPLE);
                    Parts { art, name: at(EXAMPLE + 8.0, name.y), mark: at(2.0, 4.0), ..rule }
                } else {
                    Parts { name, ..rule }
                }
            }
            _ => rule,
        }
    }

    /// How far the words under a step reach beyond it when it is placed: at each side, and below.
    pub fn skirt(&self, run: &SortRun, item: usize) -> Size {
        let size = self.placed[item];
        match &self.field {
            Field::Track(track) if run.place(item) != Place::Tray && !track.effects[item].is_empty() => {
                let bottom = self.parts(item, size).effect.y + LEADING * track.effects[item].len() as f32 - 8.0;
                Size { width: (track.stop.width - size.width) / 2.0, height: (bottom - size.height).max(0.0) }
            }
            _ => Size::default(),
        }
    }

    /// Finds the place of every item.
    pub fn lay(&self, run: &SortRun) -> Laid {
        let mut laid = Laid { items: vec![Area::default(); self.names.len()], groups: vec![], height: 0.0 };
        if let Some(tray) = &self.tray {
            tray.lay(&run.waiting(), &self.waiting, &mut laid.items);
        }
        let area = |corner: Point, item: usize| {
            let Size { width, height } = self.placed[item];
            Area { x: corner.x, y: corner.y, width, height }
        };
        match &self.field {
            Field::Track(track) => {
                for (step, &item) in run.zone(0).iter().enumerate() {
                    let stop = track.step(step);
                    let inset = (stop.width - self.placed[item].width) / 2.0;
                    laid.items[item] = area(at(stop.x + inset, stop.y), item);
                }
                laid.height = track.bottom + EDGE;
            }
            Field::Groups(groups) => {
                let count = run.board().zones.len();
                let mut corner = at(EDGE, groups.top);
                for zone in 0..count {
                    let mut y = corner.y + groups.head;
                    for &item in run.zone(zone) {
                        laid.items[item] = area(at(corner.x, y), item);
                        y += self.placed[item].height + 8.0;
                    }
                    // There is always room for one more, so that the board keeps its height while something is held.
                    let more = groups.highest + 22.0;
                    let content = y - corner.y - groups.head;
                    let height = match (groups.is_wide, zone + 1 == count) {
                        (true, _) => content + more,
                        (false, true) => (content + 6.0).max(more) + groups.highest + 8.0,
                        (false, false) => (content + 6.0).max(more),
                    };
                    let height = groups.head + height;
                    laid.groups.push(Area { x: corner.x, y: corner.y, width: groups.width, height });
                    if groups.is_wide {
                        corner.x += groups.width + COLUMN;
                    } else {
                        corner.y += height + COLUMN;
                    }
                }
                let bottom = laid.groups.iter().map(|group| group.y + group.height).fold(0.0, f32::max);
                if groups.is_wide {
                    laid.groups.iter_mut().for_each(|group| group.height = bottom - group.y);
                }
                laid.height = bottom + EDGE;
            }
            Field::Picture(picture) => {
                for (zone, slot) in picture.slots.iter().enumerate() {
                    for &item in run.zone(zone) {
                        laid.items[item] = area(at(slot.x + NUMBER, slot.y), item);
                    }
                }
                laid.height = picture.bottom + EDGE + 4.0;
            }
        }
        laid
    }

    /// How far the pointer is from a place, when an item lies there already.
    pub fn distance(&self, laid: &Laid, item: usize, place: Place, pointer: Point) -> f32 {
        let far = match (place, &self.field) {
            (Place::Tray, _) => self.tray.as_ref().map_or(f32::INFINITY, |tray| outside(tray.ground, pointer)),
            (Place::Zone { at, .. }, Field::Track(track)) => outside(track.step(at), pointer),
            (Place::Zone { zone, .. }, Field::Groups(_)) => outside(laid.groups[zone], pointer),
            (Place::Zone { zone, .. }, Field::Picture(picture)) => {
                let marker = distance(picture.markers[zone], pointer) - picture.radius - 9.0;
                outside(picture.slots[zone], pointer).min(marker.max(0.0))
            }
        };
        // Of several places in a group, the one that is nearest.
        far + 0.01 * distance(middle(laid.items[item]), pointer)
    }
}

fn has_art(board: &SortBoard) -> bool {
    board.items.iter().any(|item| item.art.is_some())
}

/// No word of a name is broken when there is room for it.
fn longest_word(board: &SortBoard, window: &Window, cx: &App) -> f32 {
    let words = board.items.iter().flat_map(|item| item.label.split_whitespace());
    words.map(|word| NAME.width(word, window, cx)).fold(0.0, f32::max)
}

fn names(board: &SortBoard, width: f32, cx: &App) -> Vec<Vec<SharedString>> {
    board.items.iter().map(|item| NAME.set(&item.label, width, cx)).collect()
}

impl Tray {
    /// It is as high as all items of this round need, so that nothing below it jumps when one is taken away.
    fn new(run: &SortRun, sizes: &[Size], cell: f32, gaps: [f32; 2], width: f32) -> Option<Self> {
        let round = run.in_round();
        if round.is_empty() {
            return None;
        }
        let columns = ((width - 2.0 * EDGE + gaps[0]) / (cell + gaps[0]) + 0.001) as usize;
        let top = EDGE + 18.0;
        let mut tray = Self { ground: Area::default(), top, columns: columns.max(1), cell, gaps };
        let rows = tray.rows(round, sizes);
        let height = rows.iter().map(|height| height + gaps[1]).sum::<f32>() - gaps[1];
        tray.ground = Area { x: EDGE - 8.0, y: top - 24.0, width: width - 2.0 * EDGE + 16.0, height: height + 32.0 };
        Some(tray)
    }

    fn rows(&self, items: &[usize], sizes: &[Size]) -> Vec<f32> {
        let row = |row: &[usize]| row.iter().map(|item| sizes[*item].height).fold(0.0, f32::max);
        items.chunks(self.columns).map(row).collect()
    }

    fn bottom(&self) -> f32 {
        self.ground.y + self.ground.height - 8.0
    }

    /// Where its title stands.
    pub fn title(&self) -> Point {
        at(EDGE, self.top - 7.0)
    }

    fn lay(&self, waiting: &[usize], sizes: &[Size], items: &mut [Area]) {
        let mut y = self.top;
        for (row, height) in waiting.chunks(self.columns).zip(self.rows(waiting, sizes)) {
            for (column, &item) in row.iter().enumerate() {
                let Size { width, height } = sizes[item];
                let x = EDGE + column as f32 * (self.cell + self.gaps[0]) + (self.cell - width) / 2.0;
                items[item] = Area { x, y, width, height };
            }
            y += height + self.gaps[1];
        }
    }
}

impl Track {
    /// The stop of a step, counted without what stands before the first one.
    pub fn step(&self, step: usize) -> Area {
        self.stop_at(step + usize::from(self.has_start))
    }

    pub fn first(&self) -> Area {
        self.stop_at(0)
    }

    pub fn last(&self) -> Area {
        self.stop_at(self.stops.len() - 1)
    }

    fn stop_at(&self, place: usize) -> Area {
        let (Point { x, y }, Size { width, height }) = (self.stops[place], self.stop);
        Area { x, y, width, height }
    }

    /// Whether something stands at a stop when there are so many steps on the track.
    pub fn is_filled(&self, stop: usize, steps: usize) -> bool {
        let before = usize::from(self.has_start);
        stop < before + steps || (self.end.is_some() && stop + 1 == self.stops.len())
    }
}

/// What the stops of a track are laid out with.
struct Shape {
    stop: Size,
    art: f32,
    name_height: f32,
    width: f32,
    top: f32,
    room: f32,
}

type Stops = (Vec<Point>, Vec<Link>, Option<Middle>, f32);

impl Shape {
    /// From one stop to the next, beside it or below it.
    fn link(&self, from: Point, to: Point) -> Vec<Point> {
        let center = |stop: Point| stop.x + self.stop.width / 2.0;
        let edge = if to.y > from.y {
            [from.y + self.stop.height + 3.0, to.y - 6.0]
        } else {
            [from.y - 6.0, to.y + self.stop.height + 3.0]
        };
        if (from.x - to.x).abs() < 1.0 {
            return edge.map(|y| at(center(from), y)).to_vec();
        }
        let (half, eye) = if self.art > 0.0 {
            (self.art / 2.0, self.art * TALL / 2.0)
        } else {
            (self.stop.width / 2.0, self.name_height / 2.0)
        };
        let way = (to.x - from.x).signum();
        let begins = at(center(from) + way * (half + 6.0), from.y + eye);
        if (from.y - to.y).abs() < 1.0 {
            return vec![begins, at(center(to) - way * (half + 8.0), begins.y)];
        }
        vec![begins, at(center(to), begins.y), at(center(to), edge[1])]
    }

    /// In rows. Every second one runs back, so that each stop is next to the one before.
    fn line(&self, count: usize, columns: usize) -> Stops {
        let stop = |place: usize| {
            let (row, column) = (place / columns, place % columns);
            let column = if row % 2 == 1 { columns - 1 - column } else { column };
            at(EDGE + column as f32 * (self.stop.width + GAP), self.top + row as f32 * (self.stop.height + 30.0))
        };
        let stops: Vec<_> = (0..count).map(stop).collect();
        let link =
            |(place, pair): (usize, &[Point])| Link { ends: [place, place + 1], line: self.link(pair[0], pair[1]) };
        let links = stops.windows(2).enumerate().map(link).collect();
        let bottom = stop(count - 1).y + self.stop.height;
        (stops, links, None, bottom)
    }

    /// A loop for a narrow board: down on the right, and up on the left.
    fn two_columns(&self, count: usize, center: Option<&End>, window: &Window, cx: &App) -> Stops {
        let lines = center.map_or_else(Vec::new, |center| END.set(&center.label, self.room - 60.0, cx));
        let above = LEADING * lines.len().saturating_sub(1) as f32;
        let top = self.top + above + if lines.is_empty() { 0.0 } else { 26.0 };
        let (rows, step) = (count.div_ceil(2), self.stop.height + 34.0);
        let stop = |place: usize| {
            if place < rows {
                at(self.width - EDGE - self.stop.width, top + place as f32 * step)
            } else {
                at(EDGE, top + (count - 1 - place) as f32 * step)
            }
        };
        let stops: Vec<_> = (0..count).map(stop).collect();
        let link = |place: usize| {
            let next = (place + 1) % count;
            Link { ends: [place, next], line: self.link(stops[place], stops[next]) }
        };
        let links = (0..count).map(link).collect();
        let middle = center.map(|center| {
            let art = if center.art.is_some() { 30.0 } else { 0.0 };
            let longest = lines.iter().map(|line| END.width(line, window, cx)).fold(0.0, f32::max);
            let x = self.width / 2.0 + art / 2.0 + 3.0;
            let y = self.top - 4.0;
            let art = Area { x: x - longest / 2.0 - art - 6.0, y, width: art, height: art * TALL };
            Middle { art, words: at(x, self.top + 13.0), lines }
        });
        (stops, links, middle, top + rows as f32 * step - 34.0)
    }

    /// A loop as a ring, with the first stop at the top.
    fn ring(&self, count: usize, center: Option<&End>, cx: &App) -> Stops {
        let across = ((self.room - self.stop.width) / 2.0).min(200.0);
        let half = self.stop.height / 2.0;
        let down = (across * 0.66).max(half + 58.0);
        let eye = at(self.width / 2.0, self.top + down + half);
        let part = TAU / count as f32;
        let on_ring = |turn: f32| at(eye.x + across * turn.sin(), eye.y - down * turn.cos());
        let stop = |place: usize| {
            let spot = on_ring(place as f32 * part);
            at(spot.x - self.stop.width / 2.0, spot.y - half)
        };
        let stops: Vec<_> = (0..count).map(stop).collect();
        let is_free = |spot: &Point| {
            let area = |stop: &Point| Area { x: stop.x, y: stop.y, width: self.stop.width, height: self.stop.height };
            stops.iter().all(|stop| outside(area(stop), *spot) > 6.0)
        };
        let link = |place: usize| {
            // Only the part of the ring that lies between two stops can be seen.
            let spots = (0..=80).map(|step| on_ring((place as f32 + step as f32 / 80.0) * part));
            let line: Vec<_> = spots.skip_while(|spot| !is_free(spot)).take_while(is_free).collect();
            (line.len() >= 4).then(|| Link { ends: [place, (place + 1) % count], line })
        };
        let links = (0..count).filter_map(link).collect();
        let middle = center.map(|center| {
            let width = (across * 1.2 - self.stop.width / 2.0).clamp(70.0, 150.0);
            let lines = END.set(&center.label, width, cx);
            let art = if center.art.is_some() { (across * 0.6).min(64.0) } else { 0.0 };
            let y = if art > 0.0 { art * 0.4 + 2.0 } else { 4.0 - LEADING / 2.0 * (lines.len() as f32 - 1.0) };
            let corner = at(eye.x - art / 2.0, eye.y - art * 0.4 - 14.0);
            let art = Area { x: corner.x, y: corner.y, width: art, height: art * TALL };
            Middle { art, words: at(eye.x, eye.y + y), lines }
        });
        (stops, links, middle, eye.y + down + half)
    }
}

impl Picture {
    fn new(board: &SortBoard, width: f32, top: f32, slot: Size, is_wide: bool) -> Self {
        let nothing = Self {
            corner: at(0.0, top),
            scale: 1.0,
            slots: vec![],
            spots: vec![],
            markers: vec![],
            radius: if is_wide { 9.5 } else { 9.0 },
            leaders: vec![],
            bottom: top,
        };
        let Layout::Picture { drawing, spots } = &board.layout else { return nothing };
        let (wide, high) = (drawing.width as f32, drawing.height as f32);
        // On a narrow board the picture runs from edge to edge, and the names stand below it.
        let (left, room, tall) = if is_wide {
            let beside = EDGE + slot.width + GAP;
            (beside, width - 2.0 * beside, 360.0)
        } else {
            (6.0, width - 12.0, 300.0)
        };
        let scale = (room / wide).min(tall / high);
        let corner = at(left + (room - wide * scale) / 2.0, top);
        let place = |[x, y]: [f64; 2]| at(corner.x + x as f32 * scale, corner.y + y as f32 * scale);
        let picture = Area { x: corner.x, y: corner.y, width: wide * scale, height: high * scale };
        let radius = nothing.radius;
        let markers = apart(spots.iter().map(|spot| place(spot.pin.unwrap_or(spot.at))).collect(), radius, picture);
        let below = picture.y + picture.height;
        let area = |x: f32, y: f32| Area { x, y, width: slot.width, height: slot.height };

        let mut slots = vec![Area::default(); spots.len()];
        if is_wide {
            for is_left in [true, false] {
                let is_here = |spot: &usize| (markers[*spot].x < middle(picture).x) == is_left;
                let mut side: Vec<_> = (0..spots.len()).filter(is_here).collect();
                side.sort_by(|one, two| markers[*one].y.total_cmp(&markers[*two].y));
                let mut y = picture.y - 6.0;
                for spot in side {
                    y = y.max(markers[spot].y - slot.height / 2.0);
                    slots[spot] = area(if is_left { EDGE } else { width - EDGE - slot.width }, y);
                    y += slot.height + 8.0;
                }
            }
        } else {
            let rows = spots.len().div_ceil(2);
            for (spot, place) in slots.iter_mut().enumerate() {
                let (column, row) = ((spot / rows) as f32, (spot % rows) as f32);
                *place = area(EDGE + column * (slot.width + GAP), below + 22.0 + row * (slot.height + 8.0));
            }
        }
        let leader = |(slot, marker): (&Area, &Point)| {
            let (way, edge) = if slot.x < marker.x { (1.0, slot.x + slot.width) } else { (-1.0, slot.x) };
            let y = slot.y + slot.height - 2.0;
            let end = if y > marker.y { radius } else { -radius };
            vec![at(edge, y), at(edge + way * 8.0, y), at(marker.x - way * radius * 0.7, marker.y + end * 0.7)]
        };
        Self {
            corner,
            scale,
            leaders: if is_wide { slots.iter().zip(&markers).map(leader).collect() } else { vec![] },
            spots: spots.iter().map(|spot| place(spot.at)).collect(),
            markers,
            bottom: slots.iter().map(|slot| slot.y + slot.height).fold(below, f32::max),
            slots,
            ..nothing
        }
    }
}

/// Moves markers apart until each can be read, inside the picture.
fn apart(mut markers: Vec<Point>, radius: f32, picture: Area) -> Vec<Point> {
    let least = 2.0 * radius + 3.0;
    for _ in 0..80 {
        let mut has_moved = false;
        for one in 0..markers.len() {
            for two in one + 1..markers.len() {
                let (from, to) = (markers[one], markers[two]);
                let apart = distance(from, to);
                if apart >= least {
                    continue;
                }
                let turn = if apart < 0.01 { PI / 10.0 } else { (to.y - from.y).atan2(to.x - from.x) };
                let push = (least - apart) / 2.0 + 0.2;
                let by = at(push * turn.cos(), push * turn.sin());
                markers[one] = at(from.x - by.x, from.y - by.y);
                markers[two] = at(to.x + by.x, to.y + by.y);
                has_moved = true;
            }
        }
        for marker in &mut markers {
            marker.x = marker.x.clamp(picture.x - 4.0, picture.x + picture.width + 4.0);
            marker.y = marker.y.clamp(picture.y - 4.0, picture.y + picture.height + 4.0);
        }
        if !has_moved {
            break;
        }
    }
    markers
}
