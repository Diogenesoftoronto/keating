//! All courses of the learner, and the ways to a new one.

use gpui::{
    AnyElement, App, AppContext as _, Context, Entity, IntoElement, Render, SharedString, Window,
    component::input::{InputEvent, InputState},
    div,
    prelude::*,
    relative,
};
use keating_contracts::course::ListItem;
use keating_frame::{ActiveKeating as _, Place, everywhere, go};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, alarm, app_bar, button, button::Button, chip, empty, eyebrow, heading, icon,
    loading_block, named, rem, search_field, warning, words,
};

use crate::{
    NEW,
    card::course_card,
    desk::{Desk, Filter},
    parts,
    screen::show,
};

/// What a course can be made of, for somebody who has none.
const BLOCKS: [&str; 6] = [
    "Blank modules and lessons",
    "Study plans from saved chats",
    "Selected plan sections",
    "Saved flashcard decks",
    "Quizzes, visuals, documents, and images",
    "Editable questions, assignments, and cards",
];

pub struct CourseList {
    desk: Entity<Desk>,
    search: Entity<InputState>,
}

impl CourseList {
    pub fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        desk.update(cx, |desk, cx| desk.read_again(cx));
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let query = desk.read(cx).query.clone();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Find a course…").default_value(query));
        cx.subscribe(&search, |list, search, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let typed = search.read(cx).value();
                list.desk.update(cx, |desk, cx| {
                    desk.query = typed;
                    cx.notify();
                });
            }
        })
        .detach();
        Self { desk, search }
    }

    fn by_hand(&self, id: &'static str, label: &'static str) -> Button {
        let desk = self.desk.clone();
        button(id, label).on_click(move |_, window, cx| desk.update(cx, |desk, cx| desk.assemble(window, cx)))
    }

    fn welcome(&self, courses: &[ListItem], cx: &App) -> impl IntoElement + use<> {
        let (of, desk) = (cx.colours(), self.desk.read(cx));
        let chosen = desk.filter;
        let filters = [(Filter::All, "All"), (Filter::Learning, "Learning"), (Filter::Teaching, "Teaching")];
        let filters = filters.map(|(filter, name)| {
            let desk = self.desk.clone();
            chip(name, name)
                .count(courses.iter().filter(|course| belongs(course, filter)).count())
                .chosen(chosen == filter)
                .on_change(move |_, _, cx| {
                    desk.update(cx, |desk, cx| {
                        desk.filter = filter;
                        cx.notify();
                    });
                })
        });
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.8))
            .pb(rem(1.0))
            .border_b_1()
            .border_color(of.line)
            .child(
                div()
                    .flex_1()
                    .min_w(rem(16.0))
                    .child(heading(2, "What’s next to learn?", cx).text_size(rem(1.15)))
                    .child(
                        words("Pick up where you left off, or build something new with Keating.")
                            .mono(0.625, cx)
                            .line_height(relative(1.45))
                            .text_color(of.ink_soft),
                    ),
            )
            .child(named("filters", gpui::Role::Group, "Which courses to show").flex().gap(rem(0.38)).children(filters))
    }

    fn nothing_yet(&self, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let blocks = BLOCKS.map(|block| words(block).ui(0.625, cx).line_height(relative(1.5)));
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.68))
            .child(
                div().flex_1().min_w(rem(14.0)).child(
                    empty("Bring your first big question.")
                        .sentence(
                            "What would you love to understand? Tell Keating what you want to learn and bring any \
                             notes or readings. You’ll shape the outline together before building your first course.",
                        )
                        .child(plan_with_keating())
                        .child(self.by_hand("by-hand", "Or assemble manually").ghost()),
                ),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(rem(14.0))
                    .p(rem(0.72))
                    .text_color(of.ink)
                    .child(eyebrow("Your building blocks", cx))
                    .children(blocks),
            )
    }

    /// `width` is that of the window, in the measure of [`rem`].
    fn cards(&self, courses: &[ListItem], width: f32, cx: &App) -> AnyElement {
        let desk = self.desk.read(cx);
        let shown: Vec<_> =
            courses.iter().filter(|course| belongs(course, desk.filter) && finds(course, &desk.query)).collect();
        if shown.is_empty() {
            return empty("No courses match this filter.").glyph(Glyph::Search).into_any_element();
        }
        let columns = match width {
            ..30.0 => 1,
            30.0..52.0 => 2,
            _ => 3,
        };
        named("courses", gpui::Role::Group, "Your courses")
            .grid()
            .grid_cols(columns)
            .gap(rem(0.68))
            .children(shown.iter().enumerate().map(|(index, course)| course_card(course, index, cx)))
            .into_any_element()
    }
}

fn plan_with_keating() -> Button {
    button("plan", "Plan with Keating").primary().glyph(Glyph::Spark).on_click(|_, window, cx| show(NEW, window, cx))
}

fn belongs(course: &ListItem, filter: Filter) -> bool {
    match filter {
        Filter::All => true,
        Filter::Learning => !course.role.can_teach(),
        Filter::Teaching => course.role.can_teach(),
    }
}

/// Whether what was typed is in the title or the description, like the web's list finds it.
fn finds(course: &ListItem, query: &SharedString) -> bool {
    let query = query.trim().to_lowercase();
    course.title.to_lowercase().contains(&query) || course.description.to_lowercase().contains(&query)
}

impl Render for CourseList {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (of, width) = (cx.colours(), window.viewport_size().width / (window.rem_size() * 1.3));
        let scroll = self.desk.update(cx, |desk, _| desk.scroll("list"));
        let (desk, app) = (self.desk.read(cx), &*cx);
        let courses = desk.shelf.as_ref().map(|shelf| shelf.courses.as_slice()).unwrap_or_default();
        let unreadable = desk.shelf.as_ref().map_or(0, |shelf| shelf.unreadable);
        let is_empty = desk.shelf.is_some() && courses.is_empty() && desk.assembler.is_none();
        let by_hand = match &desk.assembler {
            Some(_) => {
                let desk = self.desk.clone();
                button("close-assembler", "Close assembler").line().expanded(true).on_click(move |_, _, cx| {
                    desk.update(cx, |desk, cx| {
                        desk.assembler = None;
                        cx.notify();
                    });
                })
            }
            None => self.by_hand("assemble", "Assemble manually").line().expanded(false),
        };
        let bar = app_bar("Courses")
            .subtitle("Local workspace")
            .child(
                div().w(rem(if width < 48.0 { 8.0 } else { 10.0 })).child(search_field("Find a course", &self.search)),
            )
            .when(!is_empty, |this| this.child(by_hand).child(plan_with_keating()))
            .child(everywhere(app));
        let body: AnyElement = match (&desk.failure, &desk.shelf) {
            (Some(failure), _) => {
                let desk = self.desk.clone();
                let again = button("again", "Read them again").glyph(Glyph::Refresh).on_click(move |_, _, cx| {
                    desk.update(cx, |desk, cx| desk.read_again(cx));
                });
                let part = div().flex().flex_col().items_start().gap(rem(0.5));
                part.child(alarm(failure.clone(), app)).child(again).into_any_element()
            }
            (None, None) => loading_block("Opening your library…", app).into_any_element(),
            (None, Some(_)) if is_empty => self.nothing_yet(app).into_any_element(),
            (None, Some(_)) if courses.is_empty() => div().into_any_element(),
            (None, Some(_)) => self.cards(courses, width, app),
        };
        let left_out = (unreadable > 0).then(|| {
            let them = if unreadable == 1 { "One course" } else { "Some courses" };
            let sentence = format!(
                "{them} cannot be read here: {} damaged or made by a newer version of Keating. Nothing in {} was \
                 changed.",
                if unreadable == 1 { "its file is" } else { "their files are" },
                if unreadable == 1 { "it" } else { "them" },
            );
            warning(sentence, app)
        });
        let foot = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.7))
            .pt(rem(0.7))
            .border_t_1()
            .border_color(of.line)
            .children(elsewhere(app))
            .child(
                words("Courses keep lessons, sources, notes, cards and teacher review together")
                    .ml_auto()
                    .mono(0.4808, app)
                    .text_color(of.ink_soft),
            );
        let page = div()
            .w_full()
            .max_w(rem(62.0))
            .mx_auto()
            .flex()
            .flex_col()
            .gap(rem(1.0))
            .px(rem(if width < 48.0 { 0.7 } else { 1.7 }))
            .py(rem(0.88))
            .ui(0.625, app)
            .line_height(relative(1.45))
            .child(self.welcome(courses, app))
            .children(desk.assembler.clone())
            .children(left_out)
            .child(body)
            .child(foot);
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(of.paper)
            .text_color(of.ink)
            .child(bar)
            .child(div().id("courses-page").flex_1().min_h_0().overflow_y_scroll().track_scroll(&scroll).child(page))
            .children(parts::notice(&self.desk, app))
    }
}

/// Where else in the app one can learn from something whole. Only what is there.
fn elsewhere(cx: &App) -> impl Iterator<Item = AnyElement> + use<> {
    let screens = cx.keating().screens;
    let doors = [
        ("learn", Glyph::Book, "Just one paper or topic?", "Study it at your own pace"),
        ("code", Glyph::Code, "A whole repository?", "Learn its code"),
    ];
    doors.into_iter().filter(move |door| screens.iter().any(|screen| screen.path == door.0)).map(
        |(path, glyph, asks, label)| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.38))
                .child(icon(glyph))
                .child(words(asks))
                .child(
                    button(path, label).ghost().small().on_click(move |_, window, cx| go(Place::at(path), window, cx)),
                )
                .into_any_element()
        },
    )
}
