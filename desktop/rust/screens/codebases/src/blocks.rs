//! Draws what the reader wrote for a page: a list of blocks, each with its own look. The words, and where they lead,
//! come from there, so every view that asks the reader for blocks can draw them with [`blocks`].

use gpui::{
    AnyElement, App, Div, IntoElement, PathBuilder, Pixels, Role, SharedString, Window, base, canvas, div, point,
    prelude::*, px, relative,
};
use keating_kit::tip::Tip as _;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, exact_prose, icon, meter, named, rem};

use crate::{
    data::{Action, ActionKind, Block, Declared, Fact, Line, Tone},
    dress::{Reading as _, way},
    inline::{first_link, line, plain, spans},
    study::Go,
};

/// Where the blocks stand.
#[derive(Clone)]
pub struct Page {
    /// Its own among everything on the page. What the learner selected or opened is remembered under it.
    pub id: String,
    pub go: Go,
    /// How wide the place is, in the web app's rem. Things of one kind stand beside each other when they fit.
    pub room: f32,
    /// A note beside the code is set smaller than a page that is read from top to bottom.
    pub is_note: bool,
}

impl Page {
    pub fn new(id: impl Into<String>, go: Go, room: f32) -> Self {
        Self { id: id.into(), go, room, is_note: false }
    }

    pub fn note(self) -> Self {
        Self { is_note: true, ..self }
    }

    fn within(&self, name: impl std::fmt::Display, room: f32) -> Self {
        Self { id: format!("{} {name}", self.id), room, ..self.clone() }
    }
}

/// All of them, from top to bottom.
pub fn blocks(blocks: &[Block], page: &Page, window: &mut Window, cx: &mut App) -> Div {
    let drawn: Vec<_> =
        blocks.iter().enumerate().map(|(index, one)| block(one, &page.within(index, page.room), window, cx)).collect();
    div().flex().flex_col().gap(rem(if page.is_note { 0.43 } else { 0.58 })).w_full().children(drawn)
}

/// A paragraph that can be selected, with links that follow the page.
pub fn text(markdown: &str, page: &Page, cx: &App) -> base::TextView {
    let go = page.go.clone();
    exact_prose(SharedString::from(format!("text {}", page.id)), markdown.to_owned(), cx)
        .on_link_click(move |address, _, window, cx| go(address, window, cx))
}

fn block(one: &Block, page: &Page, window: &mut Window, cx: &mut App) -> AnyElement {
    let of = cx.colours();
    match one {
        Block::Text { md, tone, glyph } => {
            let mut words = text(md, page, cx);
            words = match tone {
                Some(Tone::Lede) => words.reading(0.7692, cx).line_height(relative(1.6)),
                Some(Tone::Soft) => words.text_size(rem(0.601)).line_height(relative(1.5)).text_color(of.ink_soft),
                Some(Tone::Faint) => words.text_size(rem(0.5529)).line_height(relative(1.5)).text_color(of.ink_faint),
                Some(Tone::When) => words.mono(0.5288, cx).line_height(relative(1.5)).text_color(of.ink_faint),
                Some(Tone::Alert) => words.text_size(rem(0.601)).line_height(relative(1.5)).text_color(of.red),
                None if page.is_note => words.text_size(rem(0.625)).line_height(relative(1.5)),
                None => words.reading(0.6731, cx).line_height(relative(1.55)),
            };
            let words = div().flex_1().min_w_0().max_w(rem(40.0)).child(words);
            let glyph = glyph
                .as_deref()
                .and_then(Glyph::named)
                .map(|glyph| div().flex_none().pt(rem(0.12)).text_color(of.ink_faint).child(icon(glyph).size(13.0)));
            let row = div().flex().gap(rem(0.34)).children(glyph).child(words);
            if *tone == Some(Tone::Alert) {
                named(SharedString::from(format!("alert {}", page.id)), Role::Alert, plain(md))
                    .child(row)
                    .into_any_element()
            } else {
                row.into_any_element()
            }
        }
        Block::Title { md, count, level } => {
            let level = level.unwrap_or(5);
            let words = plain(md);
            let row = div()
                .flex()
                .items_baseline()
                .gap(rem(0.3))
                .map(|this| match level {
                    ..=3 => this.ui(0.673, cx).line_height(relative(1.4)),
                    _ => this.mono(0.5048, cx).line_height(relative(1.5)).text_color(of.ink_soft).pt(rem(0.2)),
                })
                .font_weight(dress::SEMIBOLD);
            let count = count.clone().map(|count| div().font_weight(gpui::FontWeight::NORMAL).child(count));
            let id = SharedString::from(format!("title {}", page.id));
            match first_link(md) {
                Some(go) => row.child(follow(id, words, go, page, cx).child(LineOf(md.clone()))).children(count),
                None => row
                    .child(named(id, Role::Heading, words).aria_level(level.into()).child(LineOf(md.clone())))
                    .children(count),
            }
            .into_any_element()
        }
        Block::Quote { md, by, title, go, date } => quote(md, [by, title, go, date], page, cx),
        Block::Links { rows } => links(rows, page, cx),
        Block::Fold { title, blocks: inside, open } => {
            let id = SharedString::from(format!("fold {}", page.id));
            let is_open = *open;
            let state = window.use_keyed_state(id.clone(), cx, |_, _| is_open);
            let is_open = *state.read(cx);
            let head = base::Button::new(id)
                .accessibility_label(title.clone())
                .aria_expanded(is_open)
                .flex()
                .items_center()
                .gap(rem(0.24))
                .py(rem(0.17))
                .ui(0.5529, cx)
                .text_color(of.green_deep)
                .cursor_pointer()
                .focus_visible(|style| style.focus_line(cx))
                .on_click(move |_, _, cx| {
                    state.update(cx, |is_open, cx| {
                        *is_open = !*is_open;
                        cx.notify();
                    })
                })
                .child(icon(if is_open { Glyph::Chev } else { Glyph::Chevr }).size(11.0))
                .child(title.clone());
            let inside = is_open.then(|| blocks(inside, &page.within("in", page.room), window, cx));
            div().flex().flex_col().items_start().gap(rem(0.3)).child(head).children(inside).into_any_element()
        }
        Block::Actions { actions: all } => actions(all, page, true).into_any_element(),
        Block::Facts { rows } => facts(rows, page, cx),
        Block::List { items } => {
            // As many beside each other as there is room for.
            let columns = if page.is_note { 1 } else { ((page.room + 1.8) / 17.8).floor().clamp(1.0, 3.0) as u16 };
            let room = (page.room - 1.8 * f32::from(columns - 1)) / f32::from(columns);
            let drawn: Vec<_> = items
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    div()
                        .min_w_0()
                        .pt(rem(0.48))
                        .border_t_1()
                        .border_color(of.line_soft)
                        .child(blocks(item, &page.within(index, room), window, cx).gap(rem(0.2)))
                })
                .collect();
            div().grid().grid_cols(columns).gap_x(rem(1.8)).gap_y(rem(0.9)).children(drawn).into_any_element()
        }
        Block::Outline { rows } => outline(rows, page, cx),
        Block::Spark { name, go, counts, md } => {
            let from = counts.iter().position(|count| *count > 0.0).unwrap_or(0);
            let most = counts.iter().copied().fold(1.0, f32::max);
            let quiet = quiet(cx);
            let id = SharedString::from(format!("spark {}", page.id));
            let name = follow(id, name.clone(), go.clone(), page, cx)
                .code(0.5769, cx)
                .child(div().truncate().child(name.clone()));
            let drawn = stream(counts.clone(), from, most, quiet).h(rem(1.1)).w_full();
            let is_narrow = page.room < 32.0;
            let words = text(md, &page.within("why", page.room), cx).text_size(rem(0.625)).line_height(relative(1.5));
            let row = div().flex().items_center().gap(rem(1.1)).py(rem(0.43)).border_t_1().border_color(of.line_soft);
            if is_narrow {
                row.flex_col()
                    .items_stretch()
                    .gap(rem(0.2))
                    .child(
                        div()
                            .flex()
                            .gap(rem(1.1))
                            .child(div().flex_1().min_w_0().child(name))
                            .child(div().w(rem(5.0)).child(drawn)),
                    )
                    .child(words)
                    .into_any_element()
            } else {
                row.child(div().w(rem(11.0)).flex_none().min_w_0().child(name))
                    .child(div().w(rem(7.0)).flex_none().child(drawn))
                    .child(div().flex_1().min_w_0().child(words))
                    .into_any_element()
            }
        }
        Block::Meter { label, value, max } => {
            let of = cx.colours();
            let says = format!("{label}: {value} of {max}");
            div()
                .flex()
                .flex_col()
                .gap(rem(0.2))
                .max_w(rem(20.0))
                .child(
                    div()
                        .flex()
                        .justify_between()
                        .ui(0.5529, cx)
                        .line_height(relative(1.45))
                        .text_color(of.ink_soft)
                        .child(label.clone())
                        .child(div().mono(0.5288, cx).child(format!("{value} of {max}"))),
                )
                .child(div().flex().child(meter(says, *value, *max, of.green_deep, cx)))
                .into_any_element()
        }
        Block::Table { head, rows } => table(head, rows, page, cx),
    }
}

/// Buttons for what can be done here. The small ones stand under something else.
pub fn actions(actions: &[Action], page: &Page, is_small: bool) -> Div {
    div().flex().flex_wrap().items_center().gap(rem(0.3846)).children(actions.iter().enumerate().map(
        |(index, action)| {
            let (go, address) = (page.go.clone(), action.go.clone());
            let mut button = button(SharedString::from(format!("action {} {index}", page.id)), action.label.clone())
                .on_click(move |_, window, cx| go(&address, window, cx));
            if let Some(glyph) = action.glyph.as_deref().and_then(Glyph::named) {
                button = button.glyph(glyph);
            }
            if is_small {
                button = button.small();
            }
            match action.kind {
                Some(ActionKind::Primary) => button.primary(),
                Some(ActionKind::Ghost) => button.ghost(),
                None => button,
            }
        },
    ))
}

/// Words that lead somewhere, as one control.
fn follow(id: SharedString, name: impl Into<SharedString>, address: String, page: &Page, cx: &App) -> base::Button {
    let (of, go) = (cx.colours(), page.go.clone());
    base::Button::new(id)
        .accessibility_label(name)
        .role(Role::Link)
        .flex()
        .justify_start()
        .min_w_0()
        .max_w_full()
        .text_left()
        .line_height(relative(1.45))
        .underline()
        .text_decoration_color(of.line)
        .cursor_pointer()
        .hover(|style| style.text_color(of.green_deep).text_decoration_color(of.green_deep))
        .focus_visible(|style| style.focus_line(cx))
        .on_click(move |_, window, cx| go(&address, window, cx))
}

/// Draws a line of Markdown in the text style of its place, which is only known when it is drawn.
#[derive(IntoElement)]
pub struct LineOf(pub String);

impl RenderOnce for LineOf {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        line(&self.0, window, cx)
    }
}

/// The same in at most so many rows, with an ellipsis for the rest.
#[derive(IntoElement)]
pub struct RowsOf {
    pub markdown: String,
    pub rows: usize,
    pub width: Pixels,
}

impl RenderOnce for RowsOf {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        crate::inline::cut(&self.markdown, self.rows, self.width, window, cx)
    }
}

fn quote(md: &str, [by, title, go, date]: [&Option<String>; 4], page: &Page, cx: &App) -> AnyElement {
    let of = cx.colours();
    let words = text(&format!("“{md}”"), page, cx).reading(if page.is_note { 0.625 } else { 0.673 }, cx);
    let source = title.as_ref().map(|title| match go {
        Some(go) => follow(format!("source {}", page.id).into(), title.clone(), go.clone(), page, cx)
            .text_color(of.green_deep)
            .child(div().min_w_0().child(LineOf(spans(title))))
            .into_any_element(),
        None => div().child(LineOf(spans(title))).into_any_element(),
    });
    let from = div()
        .flex()
        .flex_wrap()
        .items_baseline()
        .gap_x(rem(0.48))
        .gap_y(rem(0.1))
        .ui(0.5529, cx)
        .line_height(relative(1.45))
        .text_color(of.ink_soft)
        .children(by.clone().map(|by| div().text_color(of.ink).font_weight(dress::SEMIBOLD).child(by)))
        .children(source)
        .children(date.clone());
    div()
        .flex()
        .flex_col()
        .gap(rem(0.24))
        .max_w(rem(40.0))
        .pl(rem(0.58))
        .py(rem(0.1))
        .border_l_2()
        .border_color(of.line_strong)
        .child(words.line_height(relative(1.55)))
        .child(from)
        .into_any_element()
}

fn links(rows: &[Line], page: &Page, cx: &App) -> AnyElement {
    let of = cx.colours();
    let content = |line: &Line| {
        div()
            .flex()
            .flex_wrap()
            .items_baseline()
            .gap_x(rem(0.5))
            .w_full()
            .ui(0.577, cx)
            .line_height(relative(1.45))
            .child(div().min_w_0().child(LineOf(line.md.clone())))
            .children(line.note.clone().map(|note| div().text_size(rem(0.5048)).text_color(of.ink_faint).child(note)))
            .children(
                line.says
                    .clone()
                    .map(|says| div().w_full().text_size(rem(0.5288)).text_color(of.ink_faint).child(LineOf(says))),
            )
    };
    let row = |(index, line): (usize, &Line)| {
        let says = line.says.as_deref().map(plain);
        let name =
            [Some(plain(&line.md)), line.note.clone(), says].into_iter().flatten().collect::<Vec<_>>().join(", ");
        let id = SharedString::from(format!("link {} {index}", page.id));
        match line.go.clone() {
            Some(address) => {
                let go = page.go.clone();
                way(id, name, cx)
                    .flex()
                    .w_full()
                    .px(rem(0.24))
                    .py(rem(0.17))
                    .rounded(px(2.0))
                    .on_click(move |_, window, cx| go(&address, window, cx))
                    .child(content(line))
                    .into_any_element()
            }
            None => named(id, Role::Label, name).px(rem(0.24)).py(rem(0.17)).child(content(line)).into_any_element(),
        }
    };
    div().flex().flex_col().mx(rem(-0.24)).children(rows.iter().enumerate().map(row)).into_any_element()
}

fn facts(rows: &[Fact], page: &Page, cx: &App) -> AnyElement {
    let of = cx.colours();
    // Beside an answer the names are short.
    let (least, names) = if page.is_note { (18.0, 4.4) } else { (24.0, 14.0) };
    let is_wide = page.room > least;
    let row = |(index, fact): (usize, &Fact)| {
        let name = div()
            .mono(0.5048, cx)
            .line_height(relative(1.5))
            .font_weight(dress::SEMIBOLD)
            .text_color(of.ink_soft)
            .child(fact.name.clone());
        let what = text(&fact.md, &page.within(index, page.room), cx).text_size(rem(0.5769)).line_height(relative(1.5));
        if is_wide {
            let row = div().flex().gap(rem(1.0)).py(rem(0.24)).border_t_1().border_color(of.line_soft);
            row.child(name.w(rem(names)).flex_none()).child(div().flex_1().min_w_0().child(what))
        } else {
            div().flex().flex_col().child(name).child(what)
        }
    };
    let gap = if is_wide { 0.0 } else { 0.5 };
    div().flex().flex_col().gap(rem(gap)).children(rows.iter().enumerate().map(row)).into_any_element()
}

fn outline(rows: &[Declared], page: &Page, cx: &App) -> AnyElement {
    let of = cx.colours();
    let row = |(index, one): (usize, &Declared)| {
        let (go, address) = (page.go.clone(), one.go.clone());
        way(
            SharedString::from(format!("outline {} {index}", page.id)),
            format!("{} {}, line {}", one.kind, one.name, one.line),
            cx,
        )
        .flex()
        .items_center()
        .gap(rem(0.34))
        .w_full()
        .pl(rem(0.24 + 0.7 * one.depth))
        .pr(rem(0.24))
        .py(rem(0.12))
        .rounded(px(2.0))
        .when(one.here, |this| this.bg(of.wash))
        .on_click(move |_, window, cx| go(&address, window, cx))
        .when_some(one.tip.clone(), |this, tip| this.tip(tip))
        .child(div().flex_none().w(rem(0.9)).mono(0.4808, cx).text_color(of.ink_faint).child(one.mark.clone()))
        .child(div().flex_1().min_w_0().truncate().code(0.5529, cx).line_height(relative(1.5)).child(one.name.clone()))
        .child(div().flex_none().mono(0.4808, cx).text_color(of.ink_faint).child(one.line.to_string()))
    };
    div().flex().flex_col().mx(rem(-0.24)).children(rows.iter().enumerate().map(row)).into_any_element()
}

fn table(head: &[String], rows: &[Vec<String>], page: &Page, cx: &App) -> AnyElement {
    let of = cx.colours();
    let columns = head.len();
    // Columns are as wide as the widest entry. A letter of this typeface is six tenths of its size.
    let width = |column: usize| {
        let longest = |row: &Vec<String>| row.get(column).map_or(0, |cell| cell.chars().count());
        let letters = rows.iter().map(longest).max().unwrap_or(0).max(head[column].chars().count());
        rem(letters as f32 * 0.5288 * 0.602 + 0.8)
    };
    let row = |cells: &[String], is_head: bool| {
        div()
            .flex()
            .when(!is_head, |this| this.border_t_1().border_color(of.line_soft))
            .when(is_head, |this| this.text_color(of.ink_faint))
            .children(cells.iter().take(columns).enumerate().map(|(column, cell)| {
                let cell = div().flex_none().w(width(column)).px(rem(0.38)).py(rem(0.17)).child(cell.clone());
                if column == 0 { cell } else { cell.text_right() }
            }))
    };
    let says = |row: &Vec<String>| {
        head.iter().zip(row).map(|(name, cell)| format!("{name} {cell}")).collect::<Vec<_>>().join(", ")
    };
    named(SharedString::from(format!("table {}", page.id)), Role::Table, "The numbers")
        .overflow_x_scroll()
        .max_w_full()
        .mono(0.5288, cx)
        .line_height(relative(1.4))
        .whitespace_nowrap()
        .child(row(head, true))
        .children(rows.iter().enumerate().map(|(index, cells)| {
            named(SharedString::from(format!("row {} {index}", page.id)), Role::Row, says(cells))
                .child(row(cells, false))
        }))
        .into_any_element()
}

/* Streams: how much was changed when, as an outline that runs wide where it was much. */

/// The grey of a stream that nobody has asked about.
pub fn quiet(cx: &App) -> gpui::Hsla {
    let of = cx.colours();
    if cx.look().choices.high_contrast { of.ink } else { of.paper.blend(of.ink_faint.opacity(0.84)) }
}

/// A place in which nothing was changed is still a thread.
const THREAD: f32 = 0.05;

fn width(count: f32, most: f32) -> f32 {
    if count > 0.0 { (count / most).sqrt().max(THREAD) } else { THREAD }
}

/// One side of the outline, in soft curves from point to point.
fn edge(path: &mut PathBuilder, points: &[(Pixels, Pixels)], middle: Pixels, side: f32) {
    for pair in points.windows(2) {
        let ((before, was), (x, wide)) = (pair[0], pair[1]);
        let between = (before + x) / 2.0;
        let (from, to) = (middle + was * side, middle + wide * side);
        path.cubic_bezier_to(point(x, to), point(between, from), point(between, to));
    }
}

/// Draws the outline over the whole of its element. `from` is the first step in which there was something.
pub fn stream(counts: Vec<f32>, from: usize, most: f32, colour: gpui::Hsla) -> gpui::Canvas<()> {
    canvas(
        |_, _, _| (),
        move |bounds, (), window, _| {
            let (steps, middle) = (counts.len() as f32, bounds.center().y);
            if steps == 0.0 {
                return;
            }
            let step: Pixels = bounds.size.width / steps;
            let half = bounds.size.height / 2.0;
            let place = |along: f32, wide: f32| (bounds.left() + step * along, half * wide);
            let mut points = vec![place(from as f32, THREAD)];
            points.extend(
                counts.iter().enumerate().skip(from).map(|(at, count)| place(at as f32 + 0.5, width(*count, most))),
            );
            points.push(place(steps, THREAD));
            let mut path = PathBuilder::fill();
            path.move_to(point(points[0].0, middle - points[0].1));
            edge(&mut path, &points, middle, -1.0);
            points.reverse();
            path.line_to(point(points[0].0, middle + points[0].1));
            edge(&mut path, &points, middle, 1.0);
            path.close();
            if let Ok(path) = path.build() {
                window.paint_path(path, colour);
            }
        },
    )
}
