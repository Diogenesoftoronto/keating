//! Finds something in a course from the keyboard: lessons, sources, artifacts, assignments, cards and notes.

use gpui::{
    AppContext as _, Context, Entity, EventEmitter, IntoElement, KeyDownEvent, Render, Role, SharedString, Window,
    base,
    component::input::{InputEvent, InputState},
    div,
    prelude::*,
    relative,
};
use keating_contracts::course::search::{Found, Kind, search};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, dress, eyebrow, icon, named, rem, search_field, words};

use crate::{
    asks::search_ask,
    desk::Desk,
    reading::{ARTIFACTS, ASSIGNMENTS},
};

/// Where the learner wants to go.
pub enum Chosen {
    Lesson(String),
    Source(String),
    Shelf(&'static str),
    /// Words for Keating.
    Ask(String),
}

pub struct Palette {
    desk: Entity<Desk>,
    course: String,
    query: Entity<InputState>,
    takes_keyboard: bool,
    /// The row that the return key opens.
    at: usize,
}

impl EventEmitter<Chosen> for Palette {}

struct Row {
    glyph: Glyph,
    title: String,
    detail: String,
    kind: &'static str,
    chosen: Box<dyn Fn() -> Chosen>,
}

fn look(kind: Kind) -> (Glyph, &'static str) {
    match kind {
        Kind::Lesson => (Glyph::Book, "Lesson"),
        Kind::Module => (Glyph::Tree, "Module"),
        Kind::Document => (Glyph::Doc, "Document"),
        Kind::Artifact => (Glyph::Shapes, "Artifact"),
        Kind::Assignment => (Glyph::Checklist, "Assignment"),
        Kind::Card => (Glyph::Card, "Card"),
        Kind::Note => (Glyph::Note, "Note"),
    }
}

const MOST: usize = 12;

impl Palette {
    pub fn new(desk: Entity<Desk>, course: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let query =
            cx.new(|cx| InputState::new(window, cx).placeholder("Search lessons, documents, artifacts, cards…"));
        cx.subscribe(&query, |palette, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                palette.at = 0;
                cx.notify();
            }
            InputEvent::PressEnter { .. } => palette.choose(palette.at, cx),
            _ => {}
        })
        .detach();
        Self { desk, course: course.to_owned(), query, takes_keyboard: true, at: 0 }
    }

    fn rows(&self, cx: &Context<Self>) -> Vec<Row> {
        let desk = self.desk.read(cx);
        let Some(view) = desk.view(&self.course) else { return Vec::new() };
        let typed = self.query.read(cx).value().trim().to_owned();
        if typed.is_empty() {
            return view
                .course
                .lessons()
                .take(8)
                .map(|lesson| {
                    let id = lesson.id.clone();
                    Row {
                        glyph: Glyph::Book,
                        title: lesson.title.clone(),
                        detail: lesson.summary.clone(),
                        kind: "Lesson",
                        chosen: Box::new(move || Chosen::Lesson(id.clone())),
                    }
                })
                .collect();
        }
        let found = search(&view.course, &typed, &[], MOST).into_iter().filter_map(|found| {
            let (glyph, kind) = look(found.kind);
            let Found { id, title, detail, lesson_id, .. } = found.clone();
            // A module opens with its first lesson.
            let first = || view.course.modules.iter().find(|module| module.id == id)?.lessons.first();
            let link = view.course.materials.iter().any(|one| one.id == id && one.url.is_some());
            let chosen: Box<dyn Fn() -> Chosen> = match (found.kind, lesson_id) {
                (Kind::Lesson, _) => Box::new(move || Chosen::Lesson(id.clone())),
                (Kind::Module, _) => {
                    let lesson = first()?.id.clone();
                    Box::new(move || Chosen::Lesson(lesson.clone()))
                }
                (Kind::Document, _) if !link => Box::new(move || Chosen::Source(id.clone())),
                (_, Some(lesson)) => Box::new(move || Chosen::Lesson(lesson.clone())),
                (Kind::Artifact, None) => Box::new(|| Chosen::Shelf(ARTIFACTS)),
                (_, None) => Box::new(|| Chosen::Shelf(ASSIGNMENTS)),
            };
            Some(Row { glyph, title, detail, kind, chosen })
        });
        let mut rows: Vec<_> = found.collect();
        let lesson = view.viewer.progress.active_lesson_id.as_deref().and_then(|id| view.course.lesson(id));
        let asks = search_ask(&typed, &view.course.title, lesson);
        rows.push(Row {
            glyph: Glyph::Kmark,
            title: format!("Ask Keating to search for “{typed}”"),
            detail: String::new(),
            kind: "Ask",
            chosen: Box::new(move || Chosen::Ask(asks.clone())),
        });
        rows
    }

    fn choose(&mut self, index: usize, cx: &mut Context<Self>) {
        if let Some(row) = self.rows(cx).get(index) {
            cx.emit((row.chosen)());
        }
    }

    fn hear_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let last = self.rows(cx).len().saturating_sub(1);
        match event.keystroke.key.as_str() {
            "down" => self.at = if self.at >= last { 0 } else { self.at + 1 },
            "up" => self.at = if self.at == 0 { last } else { self.at - 1 },
            _ => return,
        }
        cx.stop_propagation();
        cx.notify();
    }
}

impl Render for Palette {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // The sheet takes focus on its first draw. Hand it to the search field once the sheet is mounted.
        if std::mem::take(&mut self.takes_keyboard) {
            cx.defer_in(window, |palette, window, cx| {
                palette.query.update(cx, |query, cx| query.focus(window, cx));
            });
        }
        let of = cx.colours();
        let is_typed = !self.query.read(cx).value().trim().is_empty();
        let rows = self.rows(cx);
        let count = rows.len().saturating_sub(usize::from(is_typed));
        let title = if is_typed { crate::parts::count(count, "result") } else { "Jump to a lesson".to_owned() };
        let rows = rows.into_iter().enumerate().map(|(index, row)| {
            let is_here = index == self.at;
            base::Button::new(("found", index))
                .accessibility_label(format!("{}, {}", row.title, row.kind))
                .aria_selected(is_here)
                .w_full()
                .flex()
                .items_center()
                .gap(rem(0.45))
                .px(rem(0.45))
                .py(rem(0.3))
                .rounded(rem(0.1923))
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .when(is_here, |this| this.bg(of.wash))
                .on_click(cx.listener(move |palette, _, _, cx| palette.choose(index, cx)))
                .child(icon(row.glyph))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .line_height(relative(1.45))
                        .child(div().font_weight(dress::SEMIBOLD).truncate().child(row.title))
                        .when(!row.detail.trim().is_empty(), |this| {
                            this.child(div().ui(0.55, cx).text_color(of.ink_soft).truncate().child(row.detail))
                        }),
                )
                .child(div().flex_none().mono(0.48, cx).text_color(of.ink_faint).child(row.kind))
        });
        let rows: Vec<_> = rows.collect();
        named("search", Role::Search, SharedString::from("Search"))
            .flex()
            .flex_col()
            .gap(rem(0.45))
            .on_key_down(cx.listener(Self::hear_key))
            .child(search_field("Search this course", &self.query))
            .child(eyebrow(title, cx).text_color(of.ink_soft))
            .when(is_typed && count == 0, |this| this.child(words("Nothing in this course matches yet.")))
            .child(div().flex().flex_col().gap(rem(0.05)).children(rows))
    }
}
