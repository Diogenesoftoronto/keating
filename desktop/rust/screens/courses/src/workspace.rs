//! A course that the learner works in: its outline at the left, a lesson in the middle, and at the right how far they
//! are, a source, or Keating.

use std::{collections::HashMap, sync::Arc};

use gpui::{
    AnyElement, App, AppContext as _, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, Render, Role,
    SharedString, Task, WeakEntity, Window, div, prelude::*,
};
use keating_chat::{Chat, ChatEvent, Starter, Welcome};
use keating_contracts::course::{Lesson, Module, View, change::Change};
use keating_frame::{ActiveKeating as _, Place, Subject, day_or_time, everywhere, go, place, profile, stay};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Entry, Glyph, alarm, app_bar, button, choice, dress, icon_button, item,
    loading_block, menu, named, rem, sheet, sub_bar, tabs,
};
use serde_json::json;
use tokio::sync::mpsc::unbounded_channel;

use crate::{
    SCREEN,
    card::role_name,
    desk::Desk,
    exhibit::Exhibit,
    hand::Hand,
    outline::outline,
    palette::{Chosen, Palette},
    paper::{Answer, HandIn, Margin},
    parts,
    review::ReviewPage,
    source::{self, Source},
    step::Step,
};

/// The parts of the page that builds a course.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Section {
    #[default]
    Details,
    Outline,
    Documents,
    Assignments,
    Artifacts,
    Cards,
}

impl Section {
    pub const ALL: [Self; 6] =
        [Self::Details, Self::Outline, Self::Documents, Self::Assignments, Self::Artifacts, Self::Cards];

    pub fn name(self) -> &'static str {
        match self {
            Self::Details => "Details",
            Self::Outline => "Outline",
            Self::Documents => "Documents",
            Self::Assignments => "Assignments",
            Self::Artifacts => "Artifacts",
            Self::Cards => "Cards",
        }
    }

    fn path(self) -> String {
        self.name().to_lowercase()
    }
}

/// What the middle of the course shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Read,
    Review,
    Build(Section),
}

impl Page {
    /// The page and the lesson in what stands behind the name of a course.
    fn read(path: &str) -> Option<(Self, Option<String>)> {
        let (page, rest) = path.split_once('/').unwrap_or((path, ""));
        Some(match page {
            "read" => (Self::Read, (!rest.is_empty()).then(|| rest.to_owned())),
            "review" => (Self::Review, None),
            "build" => {
                (Self::Build(Section::ALL.into_iter().find(|section| section.path() == rest).unwrap_or_default()), None)
            }
            _ => return None,
        })
    }

    fn path(self, lesson: Option<&str>) -> String {
        match self {
            Self::Read => format!("read/{}", lesson.unwrap_or_default()),
            Self::Review => "review".to_owned(),
            Self::Build(section) => format!("build/{}", section.path()),
        }
    }
}

/// What stands at the right of the lesson.
enum Side {
    Progress,
    Keating,
    Source(Entity<Source>),
}

/// What lies over the page.
enum Over {
    Outline,
    Progress,
    Palette(Entity<Palette>),
}

/// So wide the window has to be, in the measure of [`rem`], to show everything side by side.
const ROOMY: f32 = 50.0;
/// Below this there is no room for the outline beside the lesson.
const TIGHT: f32 = 33.0;

pub struct Workspace {
    pub desk: Entity<Desk>,
    pub course: String,
    pub page: Page,
    /// The lesson that the learner is at. It stays while they look at another page of the course.
    pub lesson: Option<String>,
    side: Side,
    over: Option<Over>,
    pub chat: Option<Entity<Chat>>,
    pub answers: HashMap<String, Entity<Answer>>,
    pub margins: HashMap<String, Entity<Margin>>,
    pub works: HashMap<String, Entity<HandIn>>,
    /// With the moment at which it was changed last: another artifact needs another view.
    pub exhibits: HashMap<(String, String), Entity<Exhibit>>,
    pub figures: HashMap<String, Entity<Source>>,
    pub review: Option<Entity<ReviewPage>>,
    /// The parts of the page that the learner opened or closed.
    pub open: HashMap<SharedString, bool>,
    pub focus: FocusHandle,
    _hearing: Option<Task<()>>,
}

/// The way from a part of the course to Keating beside it.
#[derive(Clone)]
pub struct Talk(pub WeakEntity<Workspace>);

impl Talk {
    /// Puts words into the field beside the course. The learner reads them first, and sends them.
    pub fn propose(&self, words: &str, window: &mut Window, cx: &mut App) {
        self.0.update(cx, |workspace, cx| workspace.propose(words, window, cx)).ok();
    }
}

impl Workspace {
    /// Opens a course, or goes on in it when it is open already.
    pub fn open(desk: &Entity<Desk>, detail: &str, window: &mut Window, cx: &mut App) -> Entity<Self> {
        let (path, chat) = place::split(detail);
        let (id, path) = path.split_once('/').unwrap_or((path, ""));
        let open = desk.read(cx).workspace.clone().filter(|open| open.read(cx).course == id);
        let is_new = open.is_none();
        let workspace = open.unwrap_or_else(|| cx.new(|cx| Self::new(desk, id, cx)));
        desk.update(cx, |desk, cx| {
            desk.workspace = Some(workspace.clone());
            desk.read_course(id, cx);
        });
        workspace.update(cx, |workspace, cx| {
            workspace.over = None;
            if let Some((page, lesson)) = Page::read(path) {
                workspace.page = page;
                workspace.lesson = lesson.or(workspace.lesson.take());
            } else if is_new {
                workspace.page = Page::Read;
            }
            // What had the keyboard on the page before is gone.
            window.focus(&workspace.focus, cx);
            if let Some(chat) = chat {
                workspace.show_keating(Some(chat), window, cx);
            }
            workspace.settle(cx);
        });
        workspace
    }

    fn new(desk: &Entity<Desk>, id: &str, cx: &mut Context<Self>) -> Self {
        cx.observe(desk, |workspace, _, cx| {
            workspace.settle(cx);
            cx.notify();
        })
        .detach();
        Self {
            desk: desk.clone(),
            course: id.to_owned(),
            page: Page::Read,
            lesson: None,
            side: Side::Progress,
            over: None,
            chat: None,
            answers: HashMap::new(),
            margins: HashMap::new(),
            works: HashMap::new(),
            exhibits: HashMap::new(),
            figures: HashMap::new(),
            review: None,
            open: HashMap::new(),
            focus: cx.focus_handle(),
            _hearing: None,
        }
    }

    /// Finds the lesson to show when the learner did not name one: where they were last, else the first that is not
    /// done. Also when the one they were at was taken out of the course.
    fn settle(&mut self, cx: &mut Context<Self>) {
        let desk = self.desk.read(cx);
        let Some(view) = desk.view(&self.course) else { return };
        let is_there = |id: &str| view.course.lesson(id).is_some();
        if self.lesson.as_deref().is_some_and(is_there) {
            // A lesson opened from a link should resume just like one chosen in the outline.
            if desk.draft(&self.course, "at").and_then(|at| at.as_str()) != self.lesson.as_deref() {
                self.remember(cx);
            }
            return;
        }
        let last = desk.draft(&self.course, "at").and_then(|at| at.as_str()).map(str::to_owned);
        let active = view.viewer.progress.active_lesson_id.clone();
        let open = || view.course.lessons().find(|lesson| !view.is_done(&lesson.id)).map(|lesson| lesson.id.clone());
        let first = || view.course.lessons().next().map(|lesson| lesson.id.clone());
        self.lesson = last.filter(|id| is_there(id)).or(active.filter(|id| is_there(id))).or_else(open).or_else(first);
        cx.notify();
    }

    pub fn view<'a>(&self, cx: &'a App) -> Option<&'a std::rc::Rc<View>> {
        self.desk.read(cx).view(&self.course)
    }

    /// Shows another page of the course. The way back leads to this one.
    pub fn turn_to(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        self.over = None;
        let detail = format!("{}/{}", self.course, page.path(self.lesson.as_deref()));
        go(Place::new(SCREEN.path, detail), window, cx);
        cx.notify();
    }

    /// Opens a lesson on the page where the learner is: to read it, or to change it.
    pub fn show_lesson(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.lesson = Some(id.to_owned());
        self.remember(cx);
        match self.page {
            Page::Build(_) => {
                self.page = Page::Build(Section::Outline);
                self.over = None;
                cx.notify();
            }
            _ => self.turn_to(Page::Read, window, cx),
        }
    }

    fn remember(&self, cx: &mut Context<Self>) {
        let (course, at) = (self.course.clone(), self.lesson.clone().map(|lesson| json!(lesson)));
        // The desk may be the one who is asking.
        let desk = self.desk.clone();
        cx.defer(move |cx| desk.update(cx, |desk, cx| desk.keep_draft(&course, "at", at, cx)));
    }

    pub fn show_source(&mut self, id: &str, _: &mut Window, cx: &mut Context<Self>) {
        self.over = None;
        if matches!(&self.side, Side::Source(open) if open.read(cx).material.id == id) {
            self.side = Side::Progress;
        } else if let Some(material) = source::material(&self.desk, &self.course, id, cx) {
            let course = self.course.clone();
            self.side = Side::Source(cx.new(|cx| Source::new(&course, material, cx)));
        }
        cx.notify();
    }

    pub fn open_source(&self, cx: &App) -> Option<String> {
        match &self.side {
            Side::Source(open) => Some(open.read(cx).material.id.clone()),
            _ => None,
        }
    }

    fn close_side(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.side = Side::Progress;
        window.focus(&self.focus, cx);
        let detail = self.detail();
        stay(detail, cx);
        cx.notify();
    }

    fn detail(&self) -> String {
        format!("{}/{}", self.course, self.page.path(self.lesson.as_deref()))
    }

    /// The conversation about this course. With an id it is that one, else the last one.
    pub fn show_keating(&mut self, chat: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        self.over = None;
        self.side = Side::Keating;
        if let Some(open) = &self.chat {
            if let Some(id) = chat {
                open.update(cx, |open, cx| open.open(id.to_owned(), window, cx));
            }
            return cx.notify();
        }
        let title = self.view(cx).map(|view| view.course.title.clone()).unwrap_or_default();
        let (news, mut heard) = unbounded_channel();
        let learner = profile(cx).text("preferredName").to_owned();
        let subject = Subject {
            about: format!("course:{}", self.course),
            name: if title.is_empty() { "A course".to_owned() } else { title },
            place: Place::new(SCREEN.path, self.course.clone()),
            tutor: Arc::new(Hand {
                store: cx.keating().store.clone(),
                course: Some(self.course.clone()),
                learner,
                news,
            }),
            citations: None,
        };
        let welcome = Welcome {
            title: "Work on this course with Keating".into(),
            description: "Ask about a lesson, or shape the course together. Keating asks before it changes anything, \
                          and you can take back each change."
                .into(),
            starters: vec![
                Starter::new(
                    "Inspect",
                    "Inspect this course with me. Identify the most important gap, then ask before changing anything.",
                    "What matters most now",
                ),
                Starter::new(
                    "Revise",
                    "Help me revise this course's sequence, prerequisites, and pacing. Start by showing me what is \
                     there now.",
                    "Order and pace",
                ),
                Starter::new(
                    "Add",
                    "Help me add the right quiz, artifact, or assignment to this course. Ask what it should assess \
                     first.",
                    "Something to practise with",
                ),
            ],
        };
        let open = cx.new(|cx| Chat::beside(subject, welcome, chat, window, cx));
        cx.subscribe(&open, |workspace, _, event: &ChatEvent, cx| {
            if let ChatEvent::Opened(Some(id)) = event
                && matches!(workspace.side, Side::Keating)
            {
                stay(format!("{}?chat={id}", workspace.detail()), cx);
            }
        })
        .detach();
        self.chat = Some(open);
        // The store tells the desk of every change, so there is nothing more to do here.
        self._hearing = Some(cx.spawn(async move |_, _| while heard.recv().await.is_some() {}));
        cx.notify();
    }

    pub fn propose(&mut self, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.show_keating(None, window, cx);
        if let Some(chat) = &self.chat {
            chat.update(cx, |chat, cx| chat.propose(words, window, cx));
        }
    }

    pub fn change(&self, make: impl Fn(&View) -> Option<Change> + 'static, cx: &mut Context<Self>) -> Task<bool> {
        self.desk.update(cx, |desk, cx| desk.change(&self.course, make, cx))
    }

    pub fn take(&self, step: Step, cx: &mut Context<Self>) -> Task<bool> {
        self.desk.update(cx, |desk, cx| desk.take(&self.course, step, cx))
    }

    fn step_back(&self, is_back: bool, cx: &mut Context<Self>) {
        let way = self.desk.read(cx).course(&self.course).map(|course| course.way.clone()).unwrap_or_default();
        let step = match (is_back, way.back, way.forth) {
            (true, Some(_), _) => Step::Undo,
            (false, _, Some(_)) => Step::Redo,
            _ => return,
        };
        self.take(step, cx).detach();
    }

    /// The lesson so many places on from this one.
    fn neighbour(&self, by: isize, cx: &App) -> Option<Lesson> {
        let view = self.view(cx)?;
        let here = view.course.lessons().position(|lesson| Some(&lesson.id) == self.lesson.as_ref())?;
        view.course.lessons().nth(here.checked_add_signed(by)?).cloned()
    }

    fn walk(&mut self, by: isize, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(next) = self.neighbour(by, cx) {
            self.show_lesson(&next.id, window, cx);
        }
    }

    pub fn search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (desk, course) = (self.desk.clone(), self.course.clone());
        let palette = cx.new(|cx| Palette::new(desk, &course, window, cx));
        cx.subscribe_in(&palette, window, |workspace, _, chosen: &Chosen, window, cx| {
            workspace.over = None;
            match chosen {
                Chosen::Lesson(id) => {
                    workspace.page = Page::Read;
                    workspace.show_lesson(id, window, cx);
                }
                Chosen::Source(id) => workspace.show_source(id, window, cx),
                Chosen::Shelf(shelf) => {
                    workspace.open.insert((*shelf).into(), true);
                    workspace.turn_to(Page::Read, window, cx);
                }
                Chosen::Ask(words) => workspace.propose(words, window, cx),
            }
            cx.notify();
        })
        .detach();
        self.over = Some(Over::Palette(palette));
        cx.notify();
    }

    fn hear_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let (key, held) = (event.keystroke.key.as_str(), event.keystroke.modifiers);
        let is_ours = match key {
            "k" if held.secondary(cx) => {
                self.search(window, cx);
                true
            }
            "z" if held.secondary(cx) => {
                self.step_back(!held.shift, cx);
                true
            }
            "up" if held.alt => {
                self.walk(-1, window, cx);
                true
            }
            "down" if held.alt => {
                self.walk(1, window, cx);
                true
            }
            _ => false,
        };
        if is_ours {
            cx.stop_propagation();
        }
    }

    /// The module of the lesson, with both their places.
    fn place(&self, view: &View) -> Option<(usize, usize, Module)> {
        let mut number = 0;
        for (index, module) in view.course.modules.iter().enumerate() {
            for lesson in &module.lessons {
                number += 1;
                if Some(&lesson.id) == self.lesson.as_ref() {
                    return Some((index + 1, number, module.clone()));
                }
            }
        }
        None
    }

    fn bar(&self, view: &View, width: f32, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let back = icon_button("back", Glyph::Left, "Back to courses")
            .on_click(|_, window, cx| go(Place::at(SCREEN.path), window, cx));
        let shelf = self.desk.read(cx).shelf.as_ref();
        let courses = shelf.map(|shelf| shelf.courses.as_slice()).unwrap_or_default();
        let entries = courses.iter().map(|course| {
            let id = course.id.clone();
            let about = format!(
                "{} · {} done · {}",
                parts::count(course.lesson_count, "lesson"),
                course.completed_lessons,
                role_name(course.role)
            );
            let entry = item(course.title.clone(), move |window, cx| crate::screen::show(id.clone(), window, cx));
            Entry::from(entry.description(about).glyph(Glyph::Book).chosen(course.id == self.course))
        });
        let switch = menu(
            "switch",
            "Switch course",
            icon_button("switch-button", Glyph::Chev, "Switch course").small(),
            entries.collect::<Vec<_>>(),
        );
        let search = cx.listener(|workspace, _, window, cx| workspace.search(window, cx));
        let search: AnyElement = if width < ROOMY {
            icon_button("search", Glyph::Search, "Search this course").on_click(search).into_any_element()
        } else {
            button("search", "Search this course").line().glyph(Glyph::Search).on_click(search).into_any_element()
        };
        let is_open = matches!(self.side, Side::Keating);
        let keating = button("keating", "Keating")
            .line()
            .glyph(Glyph::Kmark)
            .named("Work on this course with Keating")
            .expanded(is_open)
            .on_click(cx.listener(move |workspace, _, window, cx| {
                if is_open {
                    workspace.close_side(window, cx);
                } else {
                    workspace.show_keating(None, window, cx);
                    if let Some(chat) = &workspace.chat {
                        chat.update(cx, |chat, cx| chat.focus(window, cx));
                    }
                }
            }));
        app_bar(view.course.title.clone())
            .subtitle(role_name(view.viewer.role))
            .start(back)
            .start(switch)
            .child(search)
            .child(keating)
            .child(everywhere(cx))
    }

    fn sub(&self, view: &View, width: f32, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        #[derive(Clone, Copy, PartialEq)]
        enum Tab {
            Read,
            Review,
        }
        let mut choices = vec![choice(Tab::Read, "Read").glyph(Glyph::Book)];
        let teaches_others = view.course.members.len() > 1;
        if view.permissions.can_review && teaches_others {
            choices.push(choice(Tab::Review, "Review").glyph(Glyph::Checklist));
        }
        let here = match self.page {
            Page::Review => Tab::Review,
            _ => Tab::Read,
        };
        let this = cx.weak_entity();
        let views = tabs("views", "Course views", choices, here, move |tab, window, cx| {
            let page = match tab {
                Tab::Read => Page::Read,
                Tab::Review => Page::Review,
            };
            this.update(cx, |workspace, cx| workspace.turn_to(page, window, cx)).ok();
        });
        let all = view.course.lessons().count();
        let place = self.place(view).filter(|_| self.page != Page::Review).map(|(module, number, _)| {
            let place = format!("Module {module} · Lesson {number} of {all}");
            let step = |id: &'static str, glyph, label: &'static str, by: isize, is_there: bool| {
                icon_button(id, glyph, label)
                    .small()
                    .disabled(!is_there)
                    .on_click(cx.listener(move |workspace, _, window, cx| workspace.walk(by, window, cx)))
            };
            div()
                .flex()
                .items_center()
                .gap(rem(0.25))
                .child(step("previous", Glyph::Left, "Previous lesson", -1, number > 1))
                .child(
                    named("place", Role::Status, place.clone())
                        .mono(0.53, cx)
                        .text_color(of.ink_soft)
                        .whitespace_nowrap()
                        .child(place),
                )
                .child(step("next", Glyph::Right, "Next lesson", 1, number < all))
        });
        let course = self.desk.read(cx).course(&self.course);
        let stands = course.map(|course| match course.saved_at {
            _ if course.saving > 0 => "Saving…".to_owned(),
            Some(at) => {
                let at = keating_contracts::time::format(at).unwrap_or_default();
                format!("Saved {}", day_or_time(&at))
            }
            None => String::new(),
        });
        let stands = stands.filter(|stands| !stands.is_empty());
        let way = course.map(|course| course.way.clone()).unwrap_or_default();
        let step = |id: &'static str, glyph, name: String, is_back: bool| {
            icon_button(id, glyph, name)
                .small()
                .on_click(cx.listener(move |workspace, _, _, cx| workspace.step_back(is_back, cx)))
        };
        let undo = way.back.map(|what| step("undo", Glyph::Undo, format!("Undo: {what}"), true));
        let redo = way.forth.map(|what| step("redo", Glyph::Refresh, format!("Do again: {what}"), false));
        let over = |id: &'static str, label: &'static str, glyph, over: fn() -> Over| {
            button(id, label).ghost().small().glyph(glyph).on_click(cx.listener(move |workspace, _, _, cx| {
                workspace.over = Some(over());
                cx.notify();
            }))
        };
        sub_bar(cx)
            .child(views)
            .when(width < TIGHT, |this| this.child(over("outline", "Outline", Glyph::Tree, || Over::Outline)))
            .children(place)
            .child(div().flex_1())
            .children(stands.map(|stands| {
                named("stands", Role::Status, stands.clone())
                    .mono(0.5, cx)
                    .text_color(of.ink_soft)
                    .whitespace_nowrap()
                    .child(stands)
                    .aloud()
            }))
            .children(undo)
            .children(redo)
            .when(width < ROOMY, |this| this.child(over("progress", "Progress", Glyph::Trend, || Over::Progress)))
    }

    /// The part beside the lesson, under a head of its own.
    fn pane(&mut self, has_way_back: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let (title, more, body): (SharedString, Option<AnyElement>, AnyElement) = match &self.side {
            Side::Progress => return None,
            Side::Keating => {
                let chat = self.chat.clone()?;
                let others = chat.update(cx, |chat, cx| chat.others("this course", cx));
                (
                    "Keating".into(),
                    others.map(IntoElement::into_any_element),
                    div().flex_1().min_h_0().child(chat).into_any_element(),
                )
            }
            Side::Source(open) => (
                open.read(cx).material.title.clone().into(),
                None,
                div()
                    .id("source-page")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .p(rem(0.8))
                    .child(open.clone())
                    .into_any_element(),
            ),
        };
        let close = if has_way_back {
            button("close-side", "Back to the lesson")
                .ghost()
                .small()
                .glyph(Glyph::Left)
                .on_click(cx.listener(|workspace, _, window, cx| workspace.close_side(window, cx)))
                .into_any_element()
        } else {
            icon_button("close-side", Glyph::X, "Close")
                .small()
                .on_click(cx.listener(|workspace, _, window, cx| workspace.close_side(window, cx)))
                .into_any_element()
        };
        let head = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.4))
            .h(rem(1.7))
            .px(rem(0.6))
            .border_b_1()
            .border_color(of.line)
            .when(has_way_back, |this| this.flex_row_reverse().justify_end())
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .ui(0.625, cx)
                    .font_weight(dress::SEMIBOLD)
                    .line_height(gpui::relative(1.45))
                    .truncate()
                    .child(title.clone()),
            )
            .children(more)
            .child(close);
        Some(
            named("side", Role::Complementary, title)
                .size_full()
                .flex()
                .flex_col()
                .bg(of.paper)
                .child(head)
                .child(body)
                .into_any_element(),
        )
    }

    fn over(&mut self, view: &View, cx: &mut Context<Self>) -> Option<AnyElement> {
        let this = cx.weak_entity();
        let close = move |_: &mut Window, cx: &mut App| {
            this.update(cx, |workspace, cx| {
                workspace.over = None;
                cx.notify();
            })
            .ok();
        };
        let part = match self.over.as_ref()? {
            Over::Outline => {
                let outline = outline(view, self.lesson.as_deref(), &self.page, &cx.weak_entity(), cx);
                sheet("outline-sheet", "Outline", close).right().width(14.0).child(outline).into_any_element()
            }
            Over::Progress => {
                let rail = self.rail(view, cx);
                sheet("progress-sheet", "Progress", close).right().width(14.0).child(rail).into_any_element()
            }
            Over::Palette(palette) => {
                sheet("palette", "Search this course", close).width(26.0).child(palette.clone()).into_any_element()
            }
        };
        Some(part)
    }

    /// Nothing can be shown yet, or at all.
    fn nothing(&self, cx: &mut Context<Self>) -> AnyElement {
        let desk = self.desk.read(cx);
        let course = desk.course(&self.course);
        let failure = course.and_then(|course| course.failure.clone());
        let is_missing = course.is_some_and(|course| course.is_missing);
        let (desk, id) = (self.desk.clone(), self.course.clone());
        let body: AnyElement = match failure {
            Some(failure) => div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.5))
                .child(alarm(failure, cx))
                .child(button("again", "Read it again").glyph(Glyph::Refresh).on_click(move |_, _, cx| {
                    desk.update(cx, |desk, cx| desk.read_course(&id, cx));
                }))
                .into_any_element(),
            None if is_missing => keating_kit::empty("This course is not on this computer.")
                .sentence("It may have been removed, or it is kept in the web app.")
                .child(button("back-to-courses", "Back to courses").on_click(|_, window, cx| {
                    go(Place::at(SCREEN.path), window, cx);
                }))
                .into_any_element(),
            None => loading_block("Opening the course…", cx).into_any_element(),
        };
        let back = icon_button("back", Glyph::Left, "Back to courses")
            .on_click(|_, window, cx| go(Place::at(SCREEN.path), window, cx));
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar("Course").start(back).child(everywhere(cx)))
            .child(div().p(rem(1.7)).child(body))
            .into_any_element()
    }
}

impl Render for Workspace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let page = div()
            .size_full()
            .relative()
            .flex()
            .flex_col()
            .bg(of.paper)
            .text_color(of.ink)
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::hear_key));
        let Some(view) = self.view(cx).cloned() else {
            return page.child(self.nothing(cx));
        };
        let width = window.viewport_size().width / (window.rem_size() * 1.3);
        let has_side = !matches!(self.side, Side::Progress);
        let covers = has_side && width < ROOMY;
        let has_outline = width >= TIGHT;
        let left = has_outline.then(|| {
            let outline = outline(&view, self.lesson.as_deref(), &self.page, &cx.weak_entity(), cx);
            div()
                .id("outline-page")
                .flex_none()
                .w(rem(if width < ROOMY { 9.0 } else { 10.5 }))
                .h_full()
                .overflow_y_scroll()
                .border_r_1()
                .border_color(of.line)
                .px(rem(0.4))
                .py(rem(0.7))
                .child(outline)
        });
        let middle = (!covers).then(|| {
            let body = match self.page {
                Page::Read | Page::Build(_) => self.reading(&view, window, cx),
                Page::Review => {
                    let review = self.review.get_or_insert_with(|| {
                        let (desk, course) = (self.desk.clone(), self.course.clone());
                        cx.new(|cx| ReviewPage::new(desk, &course, cx))
                    });
                    review.clone().into_any_element()
                }
            };
            let name = match self.page {
                Page::Read => format!("{}/{}", self.course, self.lesson.as_deref().unwrap_or_default()),
                _ => self.detail(),
            };
            let scroll = self.desk.update(cx, |desk, _| desk.scroll(&name));
            div()
                .id(SharedString::from(name))
                .flex_1()
                .min_w_0()
                .h_full()
                .overflow_y_scroll()
                .track_scroll(&scroll)
                .child(
                    div()
                        .w_full()
                        .max_w(rem(38.0))
                        .mx_auto()
                        .px(rem(if width < ROOMY { 0.9 } else { 1.4 }))
                        .py(rem(1.1))
                        .child(body),
                )
        });
        let right = match self.pane(covers, cx) {
            Some(pane) if covers => Some(div().flex_1().min_w_0().h_full().child(pane)),
            Some(pane) => Some(div().flex_none().w(rem(18.5)).h_full().border_l_1().border_color(of.line).child(pane)),
            None if width >= ROOMY => {
                let rail = self.rail(&view, cx);
                let rail = div().id("rail-page").size_full().overflow_y_scroll().p(rem(0.8)).child(rail);
                Some(div().flex_none().w(rem(12.0)).h_full().border_l_1().border_color(of.line).child(rail))
            }
            None => None,
        };
        let over = self.over(&view, cx);
        page.child(self.bar(&view, width, cx))
            .child(self.sub(&view, width, cx))
            .child(div().flex_1().min_h_0().w_full().flex().children(left).children(middle).children(right))
            .children(parts::notice(&self.desk, cx))
            .children(over)
    }
}

impl Workspace {
    /// How far the learner is, what is due, what Keating can do, and what happened last.
    fn rail(&self, view: &View, cx: &mut Context<Self>) -> AnyElement {
        crate::rail::rail(self, view, cx)
    }
}
