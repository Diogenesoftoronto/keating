//! Charts of what was counted: bars, days, parts of a whole, lessons along a line of time.
//!
//! Every chart has a reading, the sentence that a screen reader says of it, and offers its numbers as a table.
//! The numbers stand beside the marks as text, so that nothing depends on a colour.

use std::rc::Rc;

use gpui::{
    AnyElement, App, Div, ElementId, Hsla, IntoElement, KeyDownEvent, RenderOnce, Rgba, Role, SharedString, Window,
    base, div, prelude::*, px, relative,
};

use crate::{
    ActiveLook as _,
    button::button,
    dress::{BOLD, Dress as _, SEMIBOLD},
    look::rem,
    tip::Tip as _,
    words::named,
};

type OnSelect = Rc<dyn Fn(usize, &mut Window, &mut App)>;

/// One amount with its name, and the amount as it is written beside the mark.
#[derive(Clone, Debug, PartialEq)]
pub struct Amount {
    pub label: SharedString,
    pub value: f64,
    pub shown: SharedString,
}

pub fn amount(label: impl Into<SharedString>, value: f64, shown: impl Into<SharedString>) -> Amount {
    Amount { label: label.into(), value, shown: shown.into() }
}

fn part(id: &SharedString, name: &str) -> ElementId {
    ElementId::Name(format!("{id} {name}").into())
}

/// The numbers of a chart, behind a button below it.
#[derive(IntoElement)]
pub struct Numbers {
    id: SharedString,
    /// What the table shows, when several stand on one page.
    about: SharedString,
    columns: Vec<SharedString>,
    rows: Vec<Vec<SharedString>>,
}

impl RenderOnce for Numbers {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let open = window.use_keyed_state(part(&self.id, "table is open"), cx, |_, _| false);
        let is_open = *open.read(cx);
        let toggle = button(part(&self.id, "table button"), if is_open { "Hide the table" } else { "View as table" })
            .named(format!("{} as a table", self.about))
            .ghost()
            .small()
            .expanded(is_open)
            .on_click(move |_, _, cx| open.update(cx, |open, cx| (*open = !*open, cx.notify()).1));
        div()
            .flex()
            .flex_col()
            .items_start()
            .min_w_0()
            .gap(rem(0.2))
            // The words of a button without a frame begin where the chart begins.
            .child(div().ml(rem(-0.3846)).child(toggle))
            .children(is_open.then(|| table(self.id, self.about, self.columns, self.rows, cx)))
    }
}

/// A table whose first column names the rows. It scrolls when it is long.
pub fn table(
    id: SharedString,
    about: impl Into<SharedString>,
    columns: Vec<SharedString>,
    rows: Vec<Vec<SharedString>>,
    cx: &App,
) -> impl IntoElement {
    let of = cx.colours();
    let line = |cells: Vec<SharedString>| {
        let cells = cells.into_iter().enumerate().map(|(column, cell)| {
            let cell = div().min_w_0().child(cell);
            if column == 0 { cell.flex_grow(2.0).flex_basis(px(0.0)) } else { cell.flex_1().text_right() }
        });
        cells.collect::<Vec<_>>()
    };
    let dress = |row: crate::Named| {
        row.flex().gap(rem(0.4)).py(rem(0.2)).border_b_1().border_color(of.line_soft).line_height(relative(1.35))
    };
    let head = dress(named(part(&id, "head"), Role::Row, columns.join(", "))).text_color(of.ink_soft);
    let rows = rows.into_iter().enumerate().map(|(index, cells)| {
        let row = ElementId::NamedInteger(format!("{id} row").into(), index as u64);
        dress(named(row, Role::Row, cells.join(", "))).children(line(cells))
    });
    named(part(&id, "table"), Role::Table, about)
        .w_full()
        .min_w_0()
        .mono(0.5288, cx)
        .child(head.children(line(columns)))
        .child(div().id(part(&id, "rows")).max_h(rem(13.0)).overflow_y_scroll().children(rows))
}

/// What all charts share: the reading, the marks and the table.
fn plot(id: &SharedString, reading: &SharedString, marks: impl IntoElement, numbers: Numbers, cx: &App) -> AnyElement {
    named(id.clone(), Role::Figure, reading.clone())
        .flex()
        .flex_col()
        .min_w_0()
        .gap(rem(0.38))
        .mono(0.57, cx)
        .line_height(relative(1.4))
        .text_color(cx.colours().ink)
        .child(marks)
        .child(numbers)
        .into_any_element()
}

/// Amounts to compare, one bar for each. They stay in the order they are given.
#[derive(IntoElement)]
pub struct BarList {
    id: SharedString,
    reading: SharedString,
    /// What the bars are, and what is counted.
    columns: [SharedString; 2],
    bars: Vec<Amount>,
    on_select: Option<OnSelect>,
}

pub fn bar_list(
    id: impl Into<SharedString>,
    reading: impl Into<SharedString>,
    columns: [&'static str; 2],
    bars: Vec<Amount>,
) -> BarList {
    BarList { id: id.into(), reading: reading.into(), columns: columns.map(Into::into), bars, on_select: None }
}

impl BarList {
    /// Makes a button of each bar and says which one was pressed.
    pub fn on_select(mut self, act: impl Fn(usize, &mut Window, &mut App) + 'static) -> Self {
        self.on_select = Some(Rc::new(act));
        self
    }
}

impl RenderOnce for BarList {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let most = self.bars.iter().map(|bar| bar.value).fold(0.0, f64::max);
        let rows: Vec<_> = self.bars.iter().map(|bar| vec![bar.label.clone(), bar.shown.clone()]).collect();
        let bars = self.bars.into_iter().enumerate().map(|(index, bar)| {
            let share = if most > 0.0 { (bar.value / most) as f32 } else { 0.0 };
            let id = ElementId::NamedInteger(format!("{} bar", self.id).into(), index as u64);
            let name = format!("{}: {}", bar.label, bar.shown);
            let content = [
                div().flex_1().min_w_0().truncate().child(bar.label).into_any_element(),
                div()
                    .flex_grow(2.0)
                    .flex_basis(px(0.0))
                    .min_w_0()
                    .h(rem(0.2885))
                    .bg(of.paper_deep)
                    .child(div().h_full().w(relative(share)).bg(of.series[0]))
                    .into_any_element(),
                div().flex_none().min_w(rem(1.25)).text_right().font_weight(BOLD).child(bar.shown).into_any_element(),
            ];
            match &self.on_select {
                Some(act) => {
                    let act = act.clone();
                    base::Button::new(id)
                        .accessibility_label(name)
                        .w_full()
                        .line_height(relative(1.4))
                        .justify_start()
                        .gap(rem(0.38))
                        .py(rem(0.12))
                        .rounded(px(2.0))
                        .cursor_pointer()
                        .hover(|style| style.bg(of.wash))
                        .focus_visible(|style| style.focus_line(cx))
                        .on_click(move |_, window, cx| act(index, window, cx))
                        .children(content)
                        .into_any_element()
                }
                None => named(id, Role::Label, name)
                    .flex()
                    .items_center()
                    .gap(rem(0.38))
                    .py(rem(0.12))
                    .children(content)
                    .into_any_element(),
            }
        });
        let marks = div().flex().flex_col().min_w_0().children(bars.collect::<Vec<_>>());
        let numbers =
            Numbers { id: self.id.clone(), about: self.reading.clone(), columns: self.columns.to_vec(), rows };
        plot(&self.id, &self.reading, marks, numbers, cx)
    }
}

fn mixed(over: Hsla, share: f32, under: Hsla) -> Hsla {
    let (over, under) = (Rgba::from(over), Rgba::from(under));
    let part = |over: f32, under: f32| over * share + under * (1.0 - share);
    Rgba { r: part(over.r, under.r), g: part(over.g, under.g), b: part(over.b, under.b), a: 1.0 }.into()
}

/// Which of four steps an amount has. Nothing has none.
fn step(value: f64, most: f64) -> usize {
    if most > 0.0 { (4.0 * value / most).ceil() as usize } else { 0 }
}

/// Days as a calendar has them, a week in each column. The stronger the colour, the more there was.
#[derive(IntoElement)]
pub struct Calendar {
    id: SharedString,
    reading: SharedString,
    columns: [SharedString; 2],
    days: Vec<Amount>,
    /// The place of the first day in its week.
    weekday: usize,
    chosen: Option<usize>,
    on_select: OnSelect,
}

/// The keyboard goes through the days with the arrow keys.
pub fn calendar(
    id: impl Into<SharedString>,
    reading: impl Into<SharedString>,
    columns: [&'static str; 2],
    days: Vec<Amount>,
    weekday: usize,
    chosen: Option<usize>,
    on_select: impl Fn(usize, &mut Window, &mut App) + 'static,
) -> Calendar {
    let columns = columns.map(Into::into);
    Calendar { id: id.into(), reading: reading.into(), columns, days, weekday, chosen, on_select: Rc::new(on_select) }
}

impl RenderOnce for Calendar {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let place = window.use_keyed_state(part(&self.id, "keyboard"), cx, |_, cx| cx.focus_handle());
        let focus = place.read(cx).clone();
        let of = cx.colours();
        let most = self.days.iter().map(|day| day.value).fold(0.0, f64::max);
        let shade = |step: usize| match step {
            0 => of.paper_deep,
            4.. => of.series[0],
            step => mixed(of.series[0], [0.28, 0.52, 0.76][step - 1], of.paper_deep),
        };
        let count = self.days.len();
        let weeks = (count + self.weekday).div_ceil(7);
        let cell = |place: usize| -> AnyElement {
            let blank = || div().w_full().aspect_square();
            let Some(index) = place.checked_sub(self.weekday) else { return blank().into_any_element() };
            let Some(day) = self.days.get(index) else { return blank().into_any_element() };
            let name = format!("{}: {}", day.label, day.shown);
            let act = self.on_select.clone();
            named(
                ElementId::NamedInteger(format!("{} day", self.id).into(), index as u64),
                Role::GridCell,
                name.clone(),
            )
            .aria_selected(self.chosen == Some(index))
            .w_full()
            .aspect_square()
            .bg(shade(step(day.value, most)))
            .when(self.chosen == Some(index), |this| this.border(px(2.0)).border_color(of.ink))
            .cursor_pointer()
            .tip(name)
            .on_click(move |_, window, cx| act(index, window, cx))
            .into_any_element()
        };
        let columns = (0..weeks).map(|week| {
            let days = (week * 7..week * 7 + 7).map(&cell).collect::<Vec<_>>();
            div().flex().flex_col().flex_1().min_w_0().max_w(rem(0.96)).gap(rem(0.13)).children(days)
        });
        let columns: Vec<_> = columns.collect();
        let (act, chosen) = (self.on_select.clone(), self.chosen);
        let press = move |event: &KeyDownEvent, window: &mut Window, cx: &mut App| {
            let (last, now) = (count.saturating_sub(1), chosen.unwrap_or(count.saturating_sub(1)));
            let next = match event.keystroke.key.as_str() {
                "up" => now.saturating_sub(1),
                "down" => (now + 1).min(last),
                "left" => now.saturating_sub(7),
                "right" => (now + 7).min(last),
                "home" => 0,
                "end" => last,
                _ => return,
            };
            cx.stop_propagation();
            act(next, window, cx);
        };
        let day = chosen.and_then(|index| self.days.get(index));
        let name = day.map_or_else(|| "Days".to_owned(), |day| format!("Days. Chosen: {}, {}", day.label, day.shown));
        let grid = named(part(&self.id, "days"), Role::Grid, name)
            .flex()
            .gap(rem(0.13))
            .p(px(3.0))
            .rounded(px(2.0))
            .track_focus(&focus.tab_index(0).tab_stop(true))
            .on_key_down(press)
            .focus_visible(|style| style.focus_line(cx))
            .children(columns);
        let ramp = (1..=4).map(|step| div().size(rem(0.4327)).bg(shade(step)));
        let ramp = div()
            .flex()
            .items_center()
            .gap(rem(0.24))
            .text_color(of.ink_soft)
            .child("Less")
            .children(ramp)
            .child("More");
        let marks = div().flex().flex_col().min_w_0().gap(rem(0.38)).child(grid).child(ramp);
        let rows = self.days.iter().map(|day| vec![day.label.clone(), day.shown.clone()]).collect();
        let numbers =
            Numbers { id: self.id.clone(), about: self.reading.clone(), columns: self.columns.to_vec(), rows };
        plot(&self.id, &self.reading, marks, numbers, cx)
    }
}

/// How amounts divide a whole: at most three, each with its own colour and its number.
#[derive(IntoElement)]
pub struct StackBar {
    id: SharedString,
    reading: SharedString,
    columns: [SharedString; 2],
    parts: Vec<Amount>,
    chosen: Option<usize>,
    on_select: Option<OnSelect>,
}

pub fn stack_bar(
    id: impl Into<SharedString>,
    reading: impl Into<SharedString>,
    columns: [&'static str; 2],
    parts: Vec<Amount>,
) -> StackBar {
    let columns = columns.map(Into::into);
    debug_assert!(parts.len() <= 3, "there are three colours that can be told apart");
    StackBar { id: id.into(), reading: reading.into(), columns, parts, chosen: None, on_select: None }
}

impl StackBar {
    /// Makes a button of each part and says which one was pressed.
    pub fn on_select(mut self, chosen: Option<usize>, act: impl Fn(usize, &mut Window, &mut App) + 'static) -> Self {
        self.chosen = chosen;
        self.on_select = Some(Rc::new(act));
        self
    }
}

impl RenderOnce for StackBar {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let whole: f64 = self.parts.iter().map(|part| part.value).sum();
        let coloured = || self.parts.iter().zip(of.series);
        let bar = coloured().filter(|(part, _)| part.value > 0.0).map(|(part, colour)| {
            div().h_full().min_w(px(2.0)).flex_grow((part.value / whole) as f32).flex_basis(px(0.0)).bg(colour)
        });
        let bar =
            div().flex().gap(px(2.0)).h(rem(0.6731)).when(whole == 0.0, |this| this.bg(of.paper_deep)).children(bar);
        let legend = coloured().enumerate().map(|(index, (amount, colour))| {
            let id = ElementId::NamedInteger(format!("{} part", self.id).into(), index as u64);
            let name = format!("{}: {}", amount.label, amount.shown);
            let content = [
                div().flex_none().size(rem(0.4327)).bg(colour).into_any_element(),
                div().child(amount.label.clone()).into_any_element(),
                div().font_weight(BOLD).child(amount.shown.clone()).into_any_element(),
            ];
            let dress = |this: Div| this.flex().items_center().gap(rem(0.24)).px(rem(0.15)).children(content);
            match &self.on_select {
                Some(act) => {
                    let (act, is_chosen) = (act.clone(), self.chosen == Some(index));
                    base::Toggle::new(id)
                        .accessibility_label(name)
                        .pressed(is_chosen)
                        .cursor_pointer()
                        .rounded(px(2.0))
                        .border(px(1.5))
                        .border_color(if is_chosen { of.ink } else { Hsla::transparent_black() })
                        .focus_visible(|style| style.focus_line(cx))
                        .on_change(move |_, _, window, cx| act(index, window, cx))
                        .child(dress(div()))
                        .into_any_element()
                }
                None => named(id, Role::Label, name).child(dress(div())).into_any_element(),
            }
        });
        let legend = div().flex().flex_wrap().gap_x(rem(0.5)).gap_y(rem(0.28)).children(legend.collect::<Vec<_>>());
        let rows = self.parts.iter().map(|part| vec![part.label.clone(), part.shown.clone()]).collect();
        let marks = div().flex().flex_col().min_w_0().gap(rem(0.38)).child(bar).child(legend);
        let numbers =
            Numbers { id: self.id.clone(), about: self.reading.clone(), columns: self.columns.to_vec(), rows };
        plot(&self.id, &self.reading, marks, numbers, cx)
    }
}

/// Something that lasted from one moment to another.
#[derive(Clone, Debug)]
pub struct Span {
    pub label: SharedString,
    pub start: f64,
    pub end: f64,
    /// The moments as the table and the tip have them.
    pub shown: SharedString,
}

/// Spans of time under each other, on one scale.
#[derive(IntoElement)]
pub struct Timeline {
    id: SharedString,
    reading: SharedString,
    columns: [SharedString; 2],
    spans: Vec<Span>,
    /// What stands at the two ends of the scale.
    ends: [SharedString; 2],
    on_select: Option<OnSelect>,
}

pub fn timeline(
    id: impl Into<SharedString>,
    reading: impl Into<SharedString>,
    columns: [&'static str; 2],
    spans: Vec<Span>,
    ends: [SharedString; 2],
) -> Timeline {
    let columns = columns.map(Into::into);
    Timeline { id: id.into(), reading: reading.into(), columns, spans, ends, on_select: None }
}

impl Timeline {
    /// Makes a button of each span and says which one was pressed.
    pub fn on_select(mut self, act: impl Fn(usize, &mut Window, &mut App) + 'static) -> Self {
        self.on_select = Some(Rc::new(act));
        self
    }
}

impl RenderOnce for Timeline {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let start = self.spans.iter().map(|span| span.start).fold(f64::INFINITY, f64::min);
        let end = self.spans.iter().map(|span| span.end).fold(f64::NEG_INFINITY, f64::max);
        let place = |at: f64| if end > start { ((at - start) / (end - start)) as f32 } else { 0.0 };
        let rows = self.spans.iter().map(|span| vec![span.label.clone(), span.shown.clone()]).collect();
        let lanes = self.spans.iter().enumerate().map(|(index, span)| {
            let (from, to) = (place(span.start), place(span.end));
            let band = div()
                .absolute()
                .top_0()
                .bottom_0()
                // The shortest lesson is still a mark, also at the end of the scale.
                .left(relative(from.min(0.985)))
                .w(relative((to - from).max(0.015)))
                .bg(of.series[0]);
            let content = [
                div().flex_1().min_w_0().truncate().child(span.label.clone()).into_any_element(),
                div()
                    .relative()
                    .flex_grow(3.0)
                    .flex_basis(px(0.0))
                    .min_w_0()
                    .h(rem(0.45))
                    .bg(of.paper_deep)
                    .child(band)
                    .into_any_element(),
            ];
            let id = ElementId::NamedInteger(format!("{} lane", self.id).into(), index as u64);
            let name = format!("{}: {}", span.label, span.shown);
            match &self.on_select {
                Some(act) => {
                    let act = act.clone();
                    base::Button::new(id)
                        .accessibility_label(name)
                        .w_full()
                        .line_height(relative(1.4))
                        .justify_start()
                        .gap(rem(0.38))
                        .py(rem(0.1))
                        .rounded(px(2.0))
                        .cursor_pointer()
                        .hover(|style| style.bg(of.wash))
                        .focus_visible(|style| style.focus_line(cx))
                        .on_click(move |_, window, cx| act(index, window, cx))
                        .children(content)
                        .into_any_element()
                }
                None => named(id, Role::Label, name)
                    .flex()
                    .items_center()
                    .gap(rem(0.38))
                    .py(rem(0.1))
                    .children(content)
                    .into_any_element(),
            }
        });
        let [first, last] = self.ends;
        let scale = div()
            .flex()
            .gap(rem(0.38))
            .text_color(of.ink_soft)
            .child(div().flex_1())
            .child(div().flex_grow(3.0).flex_basis(px(0.0)).flex().justify_between().child(first).child(last));
        let marks = div().flex().flex_col().min_w_0().children(lanes.collect::<Vec<_>>()).child(scale);
        let numbers =
            Numbers { id: self.id.clone(), about: self.reading.clone(), columns: self.columns.to_vec(), rows };
        plot(&self.id, &self.reading, marks, numbers, cx)
    }
}

/// One number that says most, with what it is and what belongs to it.
pub fn stat(
    label: impl Into<SharedString>,
    value: impl Into<SharedString>,
    support: impl Into<SharedString>,
    cx: &App,
) -> crate::Named {
    let (label, value, support, of) = (label.into(), value.into(), support.into(), cx.colours());
    let name = format!("{label}: {value}. {support}");
    named(ElementId::Name(format!("stat {label}").into()), Role::Label, name)
        .flex()
        .flex_col()
        .min_w_0()
        .gap(rem(0.05))
        .child(div().mono(0.4808, cx).text_color(of.ink_faint).child(label))
        .child(div().mono(1.1538, cx).font_weight(BOLD).line_height(relative(1.15)).child(value))
        .child(div().ui(0.5288, cx).text_color(of.ink_soft).child(support))
}

/// The name of a chart above it.
pub fn chart_title(title: impl Into<SharedString>, cx: &App) -> crate::Named {
    crate::heading(2, title, cx).ui(0.625, cx).font_weight(SEMIBOLD).line_height(relative(1.35))
}
