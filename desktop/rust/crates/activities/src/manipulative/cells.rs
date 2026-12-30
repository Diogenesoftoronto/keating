//! Spaces to fill, parts to shade and objects to count. Each group of them is one stop of the Tab key, and the arrow
//! keys go from one to the next.

use gpui::{
    AnyElement, App, BoxShadow, Context, Div, IntoElement, KeyDownEvent, Role, Window, base, div, point, prelude::*,
    px, relative,
};
use keating_contracts::document::manipulative::{Bar, Group, Symbol};
use keating_kit::{ActiveLook as _, Colours, Dress as _, Named, dress, named, rem};

use super::ManipulativeView;
use crate::{
    aloud::aloud_if,
    parts::fact,
    pen::{Face, face},
};

/// Every row of a frame has so many spaces, and a frame has two rows.
const FIVE: usize = 5;
/// The gap between two spaces or parts, and around all of them.
const GAP: f32 = 2.0;
const LABEL: Face = face(10.4).mono();

/// One ten frame or two of them, of which the tutor filled the first spaces.
pub(super) fn frames(view: &ManipulativeView, given: u64, cx: &mut Context<ManipulativeView>) -> AnyElement {
    let (of, group) = (cx.colours(), view.given.groups(&view.state).remove(0));
    let space = |place: usize| {
        let colour = if place as u64 >= given { of.green_deep } else { of.ink };
        let counter = group.cells[place].count.map(|_| div().size(rem(1.3)).rounded_full().bg(colour));
        spot().size(rem(2.0)).bg(of.paper_deep).children(view.toggle(&group, 0, place, cx)).children(counter)
    };
    let spaces = group.cells.len();
    let frame = |first: usize| {
        let rows = [first, first + FIVE].map(|row| div().flex().gap(px(GAP)).children((row..row + FIVE).map(space)));
        ground(of).flex_col().children(rows)
    };
    let frames = div().flex().flex_col().items_start().gap(rem(0.34));
    let frames = frames.children((0..spaces).step_by(2 * FIVE).map(frame));
    let count = fact(format!("{} of {spaces}", marked(&group)), cx);
    let spaces = view.group(&group, 0, FIVE, frames, cx);
    div().flex().flex_col().items_start().gap(rem(0.34)).child(spaces).child(count).into_any_element()
}

/// Fraction bars. They begin at the same place, so that they can be compared.
pub(super) fn bars(
    view: &ManipulativeView,
    bars: &[Bar],
    window: &Window,
    cx: &mut Context<ManipulativeView>,
) -> AnyElement {
    let of = cx.colours();
    let label = |bar: &Bar| bar.label.clone().filter(|label| !label.is_empty());
    let widths = bars.iter().filter_map(label).map(|label| LABEL.width(&label, window, cx));
    // The sizes of the style sheets count in 20.8 pixels.
    let side = widths.reduce(f32::max).map(|width| rem((width.ceil() + 1.0) / 20.8));
    let groups = view.given.groups(&view.state);
    let rows = groups.iter().zip(bars).enumerate().map(|(index, (group, bar))| {
        let parts = group.cells.iter().enumerate().map(|(part, cell)| {
            let colour = if cell.count.is_some() { of.green_deep } else { of.paper_deep };
            spot().flex_1().min_w_0().h(rem(1.6)).bg(colour).children(view.toggle(group, index, part, cx))
        });
        let parts = ground(of).children(parts);
        let label = side.map(|side| {
            let label = label(bar).map(|label| fact(label, cx).line_height(relative(1.4)));
            div().flex_none().w(side).max_w(relative(0.35)).children(label)
        });
        let count = fact(format!("{}/{}", marked(group), bar.parts), cx);
        div()
            .flex()
            .items_center()
            .gap(rem(0.34))
            .children(label)
            .child(div().flex_1().min_w_0().child(view.group(group, index, group.cells.len(), parts, cx)))
            .child(div().flex_none().w(rem(1.8)).flex().justify_end().child(count))
    });
    div().flex().flex_col().gap(rem(0.3)).children(rows.collect::<Vec<_>>()).into_any_element()
}

/// Objects in rows. Those that were counted have their number.
pub(super) fn objects(
    view: &ManipulativeView,
    columns: usize,
    symbol: Symbol,
    cx: &mut Context<ManipulativeView>,
) -> AnyElement {
    let (of, group) = (cx.colours(), view.given.groups(&view.state).remove(0));
    let object = |place: usize| {
        let count = group.cells[place].count;
        let number = count.map(|count| {
            div()
                .absolute()
                .top(rem(-0.1))
                .right(rem(-0.1))
                .flex()
                .items_center()
                .justify_center()
                .h(rem(0.8))
                .min_w(rem(0.8))
                .px(rem(0.12))
                .rounded(rem(0.4))
                .bg(of.ink)
                .text_color(of.paper)
                .mono(0.45, cx)
                .font_weight(dress::BOLD)
                .line_height(relative(1.0))
                .child(count.to_string())
        });
        spot()
            .flex_1()
            .max_w(rem(2.0))
            .rounded_full()
            .when(count.is_some(), |this| this.bg(of.wash))
            .children(view.toggle(&group, 0, place, cx).map(|toggle| toggle.rounded_full()))
            // It makes the place as high as it is wide. `aspect_square` does nothing where a row shares out its width.
            .child(div().pt(relative(1.0)))
            .child(drawn(symbol, count.is_some(), cx))
            .children(number)
    };
    let gap = rem(if columns > 8 { 0.1 } else { 0.2 });
    let row = |first: usize| div().flex().gap(gap).children((first..first + columns).map(object));
    let rows = (0..group.cells.len()).step_by(columns).map(row);
    let rows = div().flex().flex_col().gap(gap).children(rows);
    let count = view.is_task().then(|| {
        let count = format!("Counted {}", marked(&group));
        aloud_if(view.has_begun, fact(count, cx).role(Role::Status))
    });
    let objects = view.group(&group, 0, columns, rows, cx);
    div().flex().flex_col().gap(rem(0.34)).child(objects).children(count).into_any_element()
}

fn drawn(symbol: Symbol, is_counted: bool, cx: &App) -> Div {
    let of = cx.colours();
    let shape = || div().size(rem(0.96)).bg(if is_counted { of.green_deep } else { of.ink });
    let emoji = match symbol {
        Symbol::Dot => return shape().rounded_full(),
        Symbol::Square => return shape().rounded(rem(0.12)),
        Symbol::Star => "⭐",
        Symbol::Apple => "🍎",
        Symbol::Ball => "⚽",
        Symbol::Fish => "🐟",
        Symbol::Flower => "🌼",
        Symbol::Car => "🚗",
        Symbol::Heart => "❤️",
        Symbol::Bug => "🐞",
    };
    div().ui(1.15, cx).line_height(relative(1.0)).when(is_counted, |this| this.opacity(0.55)).child(emoji)
}

fn marked(group: &Group) -> usize {
    group.cells.iter().filter(|cell| cell.count.is_some()).count()
}

/// A place for one thing, in its middle.
fn spot() -> Div {
    div().relative().flex().items_center().justify_center()
}

/// What shows between places that stand close together.
fn ground(of: Colours) -> Div {
    div().flex().p(px(GAP)).gap(px(GAP)).rounded(rem(0.1923)).bg(of.line_soft)
}

impl ManipulativeView {
    /// All places of a group, with so many of them in a row. Without a task they are a picture.
    fn group(&self, group: &Group, index: usize, columns: usize, places: Div, cx: &Context<Self>) -> Named {
        if !self.is_task() {
            return named(("group", index), Role::Image, group.name.clone()).child(places);
        }
        // The toolkit goes to the left and to the right.
        let go = cx.listener(move |view, event: &KeyDownEvent, window, cx| {
            let cells = &view.cells[index];
            let Some(place) = cells.iter().position(|cell| cell.is_focused(window)) else { return };
            let next = match event.keystroke.key.as_str() {
                "up" => place.checked_sub(columns),
                "down" => Some(place + columns),
                _ => None,
            };
            if let Some(next) = next.and_then(|place| cells.get(place)) {
                window.focus(next, cx);
                cx.stop_propagation();
            }
        });
        named(("group", index), Role::Group, group.name.clone())
            .on_key_down(go)
            .child(base::ToggleGroup::new("places").child(places))
    }

    /// The control of a place, which lies below what the place shows. A picture has none.
    fn toggle(&self, group: &Group, index: usize, place: usize, cx: &Context<Self>) -> Option<base::Toggle> {
        let (of, view, cell) = (cx.colours(), cx.entity(), &group.cells[place]);
        let toggle = base::Toggle::new(("place", place))
            .accessibility_label(cell.name.clone())
            .pressed(cell.count.is_some())
            .disabled(!self.is_open)
            .track_focus(&self.cells[index][place])
            .on_change(move |_, _, _, cx| {
                view.update(cx, |view, cx| view.change(|state| state.press(index, place as u64), cx));
            })
            .absolute()
            .inset_0()
            .when(self.is_open, |this| this.cursor_pointer().hover(|style| style.bg(of.line_soft)))
            .focus_visible(|style| style.shadow(focus_lines(of)));
        self.is_task().then_some(toggle)
    }
}

/// Two lines inside of the edge. One of them can be seen on every colour that a place has.
fn focus_lines(of: Colours) -> Vec<BoxShadow> {
    let line = |color, width: f32| BoxShadow {
        color,
        offset: point(px(0.0), px(0.0)),
        blur_radius: px(0.0),
        spread_radius: px(width),
        inset: true,
    };
    vec![line(of.paper, 4.0), line(of.green_deep, 2.0)]
}
