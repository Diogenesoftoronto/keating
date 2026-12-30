//! The map of the repository, and beside it what there is to say about the part in view.

mod blank;
mod data;
mod heat;
mod level;
mod line;
mod zoom;

use std::{cell::Cell, collections::HashMap, rc::Rc, sync::Arc, time::Instant};

use gpui::{
    AnyElement, App, Bounds, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, Pixels, Point, Render, Role,
    ScrollHandle, SharedString, Size, Task, Window, base, div, prelude::*, px, relative,
};
use keating_activities::drawing::at;
use keating_frame::sentence;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, choice, dress as wear, empty, eyebrow, icon, icon_button,
    loading_block, named, rem, segmented, tip::Tip as _, warning,
};
use keating_screen_codebases::{
    Address, Go, Study, StudyEvent,
    blocks::{self, LineOf, Page},
    data::Spot,
    dress::{Reading as _, measure, scrolls, title},
    files::{FilesPage, Lead, goes_on_map},
    inline::plain,
    panes::{is_wide, page},
};
use serde_json::{Value, json};

use blank::Attempt;
use data::{Heat, Level, Mode, Note, Way};
pub(crate) use level::REM;
use level::Shown;
pub(crate) use line::Trace;
use zoom::{REST, box_towards, lasts, poses};

/// The strip along the edge of a level, in the web app's rem. Three are kept free, so every level gets the same space.
const EDGE: f32 = 1.6;
/// So far from an arrow the pointer still means it.
const NEAR: f32 = 6.5;
/// How far a turn of the wheel or a pinch has to go to count as one step, and how long it is then ignored.
const TURN: f32 = 36.0;
const PINCH: f32 = 0.18;
const TURN_RESTS: std::time::Duration = std::time::Duration::from_millis(520);

/// What the learner points at.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Pointed {
    Box(String),
    /// An arrow, by its place in the list.
    Line(usize, String),
    Elsewhere(String),
    Library(String),
    Door(String),
}

impl Pointed {
    /// Its name in the reader's table of what lights up with what.
    fn key(&self) -> String {
        match self {
            Self::Box(id) => format!("box:{id}"),
            Self::Line(_, id) => format!("line:{id}"),
            Self::Elsewhere(id) => format!("elsewhere:{id}"),
            Self::Library(id) => format!("library:{id}"),
            Self::Door(id) => format!("door:{id}"),
        }
    }
}

/// The room that a level gets.
#[derive(Clone, Copy, PartialEq)]
struct Space {
    width: f32,
    height: f32,
    unit: f32,
}

/// The way from one level to another.
struct Moving {
    before: Rc<Shown>,
    heat: Option<Rc<Heat>>,
    way: Option<Way>,
    began: Instant,
    scrolled: f32,
}

pub(crate) struct MapPage {
    study: Entity<Study>,
    go: Go,
    /// Where the study was when this page last followed it.
    here: Option<Address>,
    /// The learner's record as it was drawn last.
    progress: Value,
    space: Option<Space>,
    shown: Option<Rc<Shown>>,
    moving: Option<Moving>,
    trouble: Option<SharedString>,
    /// What the map shows while the learner is not asked for its names.
    mode: Mode,
    heat: Option<Rc<Heat>>,
    /// The step in time, and the clock that moves it on.
    at: Option<usize>,
    playing: Option<Task<()>>,
    reel: FocusHandle,
    blank: Option<Attempt>,
    pointed: Option<Pointed>,
    /// The box that the keyboard comes to first, and one handle for each.
    held: Option<String>,
    handles: HashMap<String, FocusHandle>,
    /// The part of the page in which the keys move over the map.
    ground: FocusHandle,
    way_out: FocusHandle,
    scroll: ScrollHandle,
    scrolls: HashMap<String, Point<Pixels>>,
    place: Rc<Cell<Bounds<Pixels>>>,
    /// The file that is open, which is the deepest level.
    file: Option<Entity<FilesPage>>,
    note: Option<Rc<Note>>,
    /// Why an arrow is there, in place of the note.
    tie: Option<(String, Rc<Note>)>,
    note_trouble: Option<SharedString>,
    turned: f32,
    turned_at: Option<Instant>,
    /// When the way of the course was last shown, so that it draws itself.
    route_since: Option<Instant>,
    _asking: Option<Task<()>>,
    _noting: Option<Task<()>>,
    _tying: Option<Task<()>>,
    _heating: Option<Task<()>>,
}

impl MapPage {
    pub fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe_in(study, window, |page, _, window, cx| page.follow(window, cx)).detach();
        cx.subscribe_in(study, window, |page, _, event: &StudyEvent, window, cx| match event {
            StudyEvent::Moved => {
                page.forget();
                page.follow(window, cx);
            }
            // Its history is known now, and with it what was changed when.
            StudyEvent::Told => page.look_again(window, cx),
            _ => {}
        })
        .detach();
        let mut page = Self {
            study: study.clone(),
            go: goes_on_map(study),
            here: None,
            progress: study.read(cx).progress().clone(),
            space: None,
            shown: None,
            moving: None,
            trouble: None,
            mode: Mode::Links,
            heat: None,
            at: None,
            playing: None,
            reel: cx.focus_handle().tab_stop(true),
            blank: None,
            pointed: None,
            held: None,
            handles: HashMap::new(),
            ground: cx.focus_handle(),
            way_out: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            scrolls: HashMap::new(),
            place: Rc::default(),
            file: None,
            note: None,
            tie: None,
            note_trouble: None,
            turned: 0.0,
            turned_at: None,
            route_since: None,
            _asking: None,
            _noting: None,
            _tying: None,
            _heating: None,
        };
        page.follow(window, cx);
        page
    }

    /// The code is another one now.
    fn forget(&mut self) {
        (self.here, self.shown, self.moving, self.heat, self.file) = (None, None, None, None, None);
        (self.note, self.tie, self.blank, self.at, self.playing) = (None, None, None, None, None);
        self.scrolls.clear();
    }

    /// The place on the map that an address means. Nothing when another view shows it.
    fn place_of(&self, address: &Address) -> Option<String> {
        match address {
            Address::Part(id) if id == "." => Some(String::new()),
            Address::Part(id) => Some(id.clone()),
            Address::Map(spot) => Some(spot.path.clone()),
            Address::View(path) if path == "map" => {
                Some(self.shown.as_ref().map_or(String::new(), |shown| shown.level.id.clone()))
            }
            _ => None,
        }
    }

    /// Goes where the study is.
    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let here = study.here().clone();
        let Some(id) = self.place_of(&here) else { return };
        let is_new = self.here.as_ref() != Some(&here);
        let has_learned = *study.progress() != self.progress;
        if has_learned {
            self.progress = study.progress().clone();
        }
        if !is_new && !has_learned {
            return;
        }
        self.here = Some(here);
        let is_there = self.shown.as_ref().is_some_and(|shown| shown.level.id == id);
        if is_there {
            self.tell(cx);
        }
        if !is_there || has_learned {
            self.ask_level(id, false, window, cx);
        }
    }

    fn look_again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(id) = self.here.as_ref().and_then(|here| self.place_of(here)) {
            self.ask_level(id, false, window, cx);
        }
    }

    fn params(&self, id: &str, cx: &App) -> Option<Value> {
        let Space { width, height, unit } = self.space?;
        let progress = self.study.read(cx).progress().clone();
        Some(json!({ "id": id, "width": width, "height": height, "unit": unit, "progress": progress }))
    }

    /// Asks for a level. The first answer comes at once; what waits for the course comes after it.
    fn ask_level(&mut self, id: String, waits: bool, window: &mut Window, cx: &mut Context<Self>) {
        // Without its size nothing can be laid out. The first picture of the page finds that out.
        let Some(mut params) = self.params(&id, cx) else { return cx.notify() };
        params["wait"] = waits.into();
        if let Some(shown) = &self.shown {
            params["from"] = shown.level.id.as_str().into();
        }
        let study = self.study.read(cx);
        let unit = self.space.map_or(1.0, |space| space.unit);
        let asking = study.ask::<Level>("code.map", params.clone(), cx);
        let heating = (self.mode == Mode::Heat).then(|| study.ask::<Option<Heat>>("code.map.heat", params, cx));
        self._asking = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            let heat = match heating {
                Some(heating) => heating.await.ok().flatten(),
                None => None,
            };
            this.update_in(cx, |page, window, cx| match answer {
                Ok(level) => page.arrive(level, unit, heat, window, cx),
                Err(failure) => {
                    page.trouble = Some(sentence(failure, "The map could not be drawn. Try again."));
                    cx.notify();
                }
            })
            .ok();
        }));
    }

    fn arrive(&mut self, level: Level, unit: f32, heat: Option<Heat>, window: &mut Window, cx: &mut Context<Self>) {
        self.trouble = None;
        let is_partial = level.is_partial;
        let id = level.id.clone();
        let before = self.shown.take();
        let is_new = before.as_ref().is_none_or(|before| before.level.id != id);
        let shown = Rc::new(Shown::new(level, unit));
        let had = std::mem::replace(&mut self.heat, heat.map(Rc::new));
        let has_time = self.heat.as_ref().is_some_and(|heat| self.at.is_none_or(|at| at < heat.steps));
        if !has_time {
            (self.at, self.playing) = (None, None);
        }
        let level = &shown.level;
        if !level.modes.contains(&self.mode) {
            self.mode = Mode::Links;
        }
        if is_new {
            (self.blank, self.tie, self.pointed) = (None, None, None);
            let is_mine = self.is_mine(window, cx);
            let handles = level.boxes.iter().map(|one| (one.id.clone(), cx.focus_handle()));
            self.handles = handles.collect();
            let way = level.way.clone().filter(|way| way.picture.is_some());
            let is_out = way.as_ref().is_some_and(|way| !way.is_inward);
            self.held = way.as_ref().filter(|_| is_out).map(|way| way.through.clone());
            let was = self.scroll.offset();
            if let Some(before) = &before {
                self.scrolls.insert(before.level.id.clone(), was);
            }
            let now = is_out.then(|| self.scrolls.get(&id).copied()).flatten().unwrap_or_default();
            self.scroll.set_offset(now);
            // Whoever moved through the map keeps their place in it: the first box inside, or the box they came out of.
            if is_mine {
                let held = self.held.clone().or_else(|| level.boxes.first().map(|one| one.id.clone()));
                let handle = held.and_then(|held| self.handles.get(&held)).unwrap_or(&self.ground);
                handle.focus(window, cx);
            }
            self.moving = before.filter(|_| !cx.reduce_motion()).map(|before| Moving {
                before,
                heat: had,
                way,
                began: cx.background_executor().now(),
                scrolled: f32::from(was.y - now.y),
            });
        }
        if level.kind == "file" {
            if self.file.is_none() || is_new {
                self.open_file(&level.path, window, cx);
            }
        } else {
            self.file = None;
        }
        self.shown = Some(shown);
        if self.mode == Mode::Heat && self.heat.is_none() {
            self.ask_heat(cx);
        }
        self.tell(cx);
        self.ask_note(!is_partial, cx);
        if is_partial {
            self.ask_level(id, true, window, cx);
        }
        cx.notify();
    }

    /// Whether the keyboard is on the map, or nowhere.
    fn is_mine(&self, window: &Window, cx: &App) -> bool {
        let has = |one: &FocusHandle| one.contains_focused(window, cx);
        window.focused(cx).is_none() || has(&self.ground) || has(&self.way_out)
    }

    fn open_file(&mut self, path: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !matches!(&self.here, Some(Address::Map(spot)) if spot.path == path) {
            let address = Address::Map(Spot { path: path.to_owned(), ..Spot::default() });
            self.here = Some(address.clone());
            self.study.update(cx, |study, cx| study.settle(address, cx));
        }
        let page = cx.weak_entity();
        let lead: Lead = Rc::new(move |_, cx| {
            page.update(cx, |page, cx| page.trail(cx))
                .map_or_else(|_| div().into_any_element(), IntoElement::into_any_element)
        });
        let study = self.study.clone();
        self.file = Some(cx.new(|cx| FilesPage::on_map(&study, lead, window, cx)));
    }

    fn ask_heat(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.shown.as_ref().map(|shown| shown.level.id.clone()) else { return };
        let Some(params) = self.params(&id, cx) else { return };
        let asking = self.study.read(cx).ask::<Option<Heat>>("code.map.heat", params, cx);
        self._heating = Some(cx.spawn(async move |this, cx| {
            let heat = asking.await.ok().flatten();
            this.update(cx, |page, cx| {
                page.heat = heat.map(Rc::new);
                page.tell(cx);
                cx.notify();
            })
            .ok();
        }));
    }

    fn ask_note(&mut self, waits: bool, cx: &mut Context<Self>) {
        let Some(shown) = self.shown.as_ref().filter(|shown| shown.level.kind != "file") else { return };
        let progress = self.study.read(cx).progress().clone();
        let params = json!({ "id": shown.level.id, "progress": progress, "wait": waits });
        let asking = self.study.read(cx).ask::<Note>("code.map.note", params, cx);
        self._noting = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |page, cx| {
                match answer {
                    Ok(note) => (page.note, page.note_trouble) = (Some(Rc::new(note)), None),
                    Err(failure) => {
                        page.note_trouble = Some(sentence(failure, "What is known about this part could not be read."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// Looks up why two parts are linked. `what` is what the reader calls it: `uses`, `usedBy` or `pair`.
    fn ask_why(&mut self, what: String, cx: &mut Context<Self>) {
        let Some(shown) = &self.shown else { return };
        let params = json!({ "id": shown.level.id, "what": what });
        let asking = self.study.read(cx).ask::<Option<Note>>("code.map.why", params, cx);
        self._tying = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |page, cx| {
                match answer {
                    Ok(note) => page.tie = note.map(|note| (what, Rc::new(note))),
                    Err(failure) => {
                        page.note_trouble = Some(sentence(failure, "The lines behind this arrow could not be read."));
                    }
                }
                page.tell(cx);
                cx.notify();
            })
            .ok();
        }));
    }

    /* Where the learner goes */

    /// Looks into a part.
    fn enter(&mut self, id: &str, cx: &mut Context<Self>) {
        let is_file = self.shown.as_ref().and_then(|shown| shown.part(id)).is_some_and(|part| part.kind == "file");
        let address = match is_file {
            true => Address::Map(Spot { path: id.to_owned(), ..Spot::default() }),
            false => Address::Part(id.to_owned()),
        };
        self.study.update(cx, |study, cx| study.go(address, cx));
    }

    /// Zooms out by one level. False when this is the whole repository.
    fn leave(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(parent) = self.shown.as_ref().and_then(|shown| shown.level.parent.clone()) else { return false };
        self.enter(&parent, cx);
        true
    }

    fn open_stop(&mut self, id: &str, cx: &mut Context<Self>) {
        // Without the course the reader has the lines of the stop in the note, so its place on the map is enough.
        let has_course = keating_screen_codebases::views().iter().any(|view| view.shows.contains(&"stop"));
        let id = id.to_owned();
        if has_course {
            return self.study.update(cx, |study, cx| study.go(Address::Stop(id), cx));
        }
        let asking = self.study.read(cx).ask::<Value>("code.document", json!({ "name": "tour" }), cx);
        self._tying = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |page, cx| match answer {
                Ok(tour) => {
                    if let Some(spot) = spot_of(&tour, &id) {
                        page.study.update(cx, |study, cx| study.go(Address::Map(spot), cx));
                    }
                }
                Err(failure) => {
                    page.note_trouble = Some(sentence(failure, "The course could not be read. Try again."));
                    cx.notify();
                }
            })
            .ok();
        }));
    }

    fn show(&mut self, mode: Mode, cx: &mut Context<Self>) {
        (self.at, self.playing, self.tie, self.pointed) = (None, None, None, None);
        if mode == Mode::Blank {
            let told = self.blank.as_ref().is_some_and(|blank| blank.was_told);
            self.blank = Some(Attempt { was_told: told, ..Attempt::default() });
        } else {
            self.mode = mode;
            if let Some(blank) = &mut self.blank {
                blank.is_open = false;
            }
        }
        if mode == Mode::Route {
            self.route_since = Some(cx.background_executor().now());
        }
        if mode == Mode::Heat && self.heat.is_none() {
            self.ask_heat(cx);
        }
        self.tell(cx);
        cx.notify();
    }

    fn is_blank(&self) -> bool {
        self.blank.as_ref().is_some_and(|blank| blank.is_open)
    }

    /// What the map shows now. Where the work went comes when it is known.
    fn mode_shown(&self) -> Mode {
        match self.mode {
            _ if self.is_blank() => Mode::Blank,
            Mode::Heat if self.heat.is_none() => Mode::Links,
            mode => mode,
        }
    }

    /* What the learner points at */

    fn unit(&self, window: &Window) -> f32 {
        window.rem_size() / px(16.0)
    }

    /// What the pointer is on, or the box that the keyboard has reached.
    fn pointed_now(&self, window: &Window) -> Option<Pointed> {
        if self.pointed.is_some() || !window.last_input_was_keyboard() {
            return self.pointed.clone();
        }
        self.handles.iter().find(|(_, handle)| handle.is_focused(window)).map(|(id, _)| Pointed::Box(id.clone()))
    }

    fn point(&mut self, pointed: Option<Pointed>, cx: &mut Context<Self>) {
        if self.pointed != pointed {
            self.pointed = pointed;
            cx.notify();
        }
    }

    /// What lies on the level at this place of the window.
    fn found(&self, position: Point<Pixels>, window: &Window) -> Option<Pointed> {
        let shown = self.shown.as_ref()?;
        let spot = position - self.place.get().origin;
        let spot = at(f32::from(spot.x), f32::from(spot.y));
        let is_in = |place: &data::Rect| {
            (place.x..place.x + place.width).contains(&spot.x) && (place.y..place.y + place.height).contains(&spot.y)
        };
        if let Some(part) = shown.level.boxes.iter().find(|part| is_in(&part.place)) {
            return Some(Pointed::Box(part.id.clone()));
        }
        let lit = self.pointed_now(window).and_then(|pointed| shown.level.lit.get(&pointed.key()));
        let lines = shown.level.lines.iter().zip(&shown.traces).enumerate();
        let near = lines
            .filter(|(index, (line, _))| level::is_drawn(*index, line, lit))
            .map(|(index, (line, trace))| (index, line, trace.from(spot)))
            .filter(|(_, _, far)| *far <= NEAR)
            .min_by(|one, other| one.2.total_cmp(&other.2))?;
        Some(Pointed::Line(near.0, format!("{}\n{}", near.1.above, near.1.below)))
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        if event.keystroke.modifiers.modified() {
            return;
        }
        if key == "escape" {
            if self.leave(cx) {
                cx.stop_propagation();
            }
            return;
        }
        let Some(shown) = self.shown.clone().filter(|_| !self.is_blank()) else { return };
        let from = self.handles.iter().find(|(_, handle)| handle.is_focused(window)).map(|(id, _)| id.clone());
        let Some(from) = from else { return };
        let boxes: Vec<_> = shown.level.boxes.iter().map(|part| (part.id.as_str(), part.place)).collect();
        if let Some(next) = box_towards(&boxes, &from, key) {
            self.held = Some(next.to_owned());
            if let Some(handle) = self.handles.get(next) {
                handle.focus(window, cx);
            }
            cx.stop_propagation();
            cx.notify();
        }
    }

    /// Turning the wheel with the control key held, or a pinch: in where the pointer is, or out.
    fn turn(&mut self, is_in: bool, position: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        self.turned = 0.0;
        self.turned_at = Some(cx.background_executor().now());
        if self.is_blank() {
            return;
        }
        if !is_in {
            self.leave(cx);
        } else if let Some(Pointed::Box(id)) = self.found(position, window) {
            self.enter(&id, cx);
        }
    }

    fn may_turn(&self, cx: &App) -> bool {
        self.moving.is_none()
            && self.turned_at.is_none_or(|before| cx.background_executor().now() - before > TURN_RESTS)
    }

    /// Tells the tutor what is in front of the learner.
    fn tell(&self, cx: &mut Context<Self>) {
        let Some(shown) = self.shown.as_ref().filter(|shown| shown.level.kind != "file") else { return };
        let level = &shown.level;
        let mut inside: Vec<String> = Vec::new();
        match (&self.blank, self.mode_shown()) {
            (Some(attempt), Mode::Blank) => inside.push(attempt.says(level)),
            (_, Mode::Heat) => {
                if let Some(heat) = &self.heat {
                    inside.push(format!("The map shows what was being changed in {}.", heat.when[self.step(heat)]));
                }
            }
            (_, Mode::Route) => inside.push("The map shows the places the course reads.".into()),
            _ => {}
        }
        if let Some((_, tie)) = &self.tie {
            inside.push(format!("They picked an arrow: {}.", tie.says));
        }
        let part = json!({ "kind": level.kind, "name": level.name, "path": level.path, "purpose": level.purpose });
        let sight = json!({ "view": "map", "part": part, "inside": inside });
        self.study.update(cx, |study, _| study.see(sight));
    }

    /* What is on the page */

    /// Where the learner is on the map, from the whole to this part.
    fn trail(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let level = self.shown.as_ref().map(|shown| shown.level.clone()).unwrap_or_default();
        let out = match level.trail.last() {
            Some(above) => format!("Zoom out to {}", above.name),
            None => "This is the whole repository".to_owned(),
        };
        let back = icon_button("out", Glyph::Left, out).small().disabled(level.trail.is_empty()).on_click(cx.listener(
            |page, _, _, cx| {
                page.leave(cx);
            },
        ));
        let step = |(index, step): (usize, &data::Step)| {
            let id = step.id.clone();
            let link = base::Button::new(("above", index))
                .accessibility_label(step.name.clone())
                .role(Role::Link)
                .cursor_pointer()
                .underline()
                .text_decoration_color(of.line)
                .hover(|style| style.text_color(of.green_deep))
                .focus_visible(|style| style.focus_line(cx))
                .on_click(cx.listener(move |page, _, _, cx| page.enter(&id, cx)))
                .child(step.name.clone());
            div().flex().child(link).child(div().px(rem(0.34)).text_color(of.ink_faint).child("›"))
        };
        named("trail", Role::Navigation, "Where you are on the map")
            .track_focus(&self.way_out)
            .flex()
            .items_center()
            .gap(rem(0.24))
            .min_w_0()
            .child(back)
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .min_w_0()
                    .mono(0.625, cx)
                    .line_height(relative(1.5))
                    .children(level.trail.iter().enumerate().map(step))
                    .child(
                        named("now", Role::Label, level.name.clone())
                            .font_weight(wear::BOLD)
                            .min_w_0()
                            .child(level.name.clone()),
                    ),
            )
    }

    fn head(&self, level: &Level, is_narrow: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let mode = self.mode_shown();
        let caption = match (mode, &self.heat) {
            (Mode::Heat, Some(heat)) if self.playing.is_some() => heat.playing.clone(),
            (Mode::Heat, Some(heat)) => heat.captions[self.step(heat)].clone(),
            (Mode::Route, _) => level.captions.route.clone(),
            (Mode::Blank, _) => level.captions.blank.clone(),
            _ => level.caption.clone(),
        };
        let names = level.modes.iter().map(|mode| {
            let name = match mode {
                Mode::Links => "What uses what",
                Mode::Heat => "What is changing",
                Mode::Route => "The course",
                Mode::Blank => "Name the parts",
            };
            choice(*mode, name)
        });
        let names: Vec<_> = names.collect();
        let page = cx.weak_entity();
        let modes = (names.len() > 1).then(|| {
            let show = move |mode, _: &mut Window, cx: &mut App| {
                page.update(cx, |page, cx| page.show(mode, cx)).ok();
            };
            // What is asked for is chosen at once, also while it is still being read.
            let chosen = if self.is_blank() { Mode::Blank } else { self.mode };
            segmented("map shows", "What the map shows", names, chosen, show).small()
        });
        let says = plain(&caption);
        let top = div()
            .flex()
            .gap_x(rem(1.0))
            .gap_y(rem(0.29))
            .when(is_narrow, |this| this.flex_col().items_start())
            .when(!is_narrow, |this| this.items_center())
            .child(div().flex_1().min_w_0().child(self.trail(cx)))
            .children(modes);
        div()
            .flex_none()
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .pl(rem(0.48))
            .pr(rem(0.82))
            .py(rem(0.34))
            .border_b_1()
            .border_color(of.line_soft)
            .child(top)
            .child(
                named("caption", Role::Label, says)
                    .pl(rem(0.34))
                    .reading(0.649, cx)
                    .line_height(relative(1.5))
                    .text_color(of.ink_soft)
                    .child(LineOf(caption)),
            )
    }

    /// A small round label for something that lies beyond the boxes.
    fn chip(&self, pointed: Pointed, is_lit: bool, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let of = cx.colours();
        let id = SharedString::from(format!("chip {}", pointed.key()));
        div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.24))
            .h(rem(1.1058))
            .px(rem(0.38))
            .border_1()
            .border_color(if is_lit { of.ink } else { of.line })
            .rounded(rem(0.5529))
            .bg(if is_lit { of.ink } else { of.card })
            .text_color(if is_lit { of.paper } else { of.ink })
            .code(0.5288, cx)
            .on_hover(cx.listener(move |page, is_over: &bool, _, cx| {
                page.point(is_over.then(|| pointed.clone()), cx);
            }))
    }

    /// The same as a button that leads there.
    fn way_chip(&self, pointed: Pointed, id: &str, name: String, is_lit: bool, cx: &mut Context<Self>) -> base::Button {
        let of = cx.colours();
        let id = id.to_owned();
        base::Button::new(SharedString::from(format!("way {}", pointed.key())))
            .accessibility_label(name)
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.24))
            .h(rem(1.1058))
            .px(rem(0.38))
            .border_1()
            .border_color(if is_lit { of.ink } else { of.line })
            .rounded(rem(0.5529))
            .bg(if is_lit { of.ink } else { of.card })
            .text_color(if is_lit { of.paper } else { of.ink })
            .code(0.5288, cx)
            .cursor_pointer()
            .hover(|style| style.bg(of.ink).border_color(of.ink).text_color(of.paper))
            .focus_visible(|style| style.inner_focus_line(of.green_deep).border_color(of.green_deep))
            .on_hover(cx.listener(move |page, is_over: &bool, _, cx| {
                page.point(is_over.then(|| pointed.clone()), cx);
            }))
            .on_click(cx.listener(move |page, _, _, cx| page.enter(&id, cx)))
    }

    fn edge(id: &'static str, cx: &App) -> gpui::Stateful<gpui::Div> {
        div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.29))
            .h(rem(EDGE))
            .px(rem(0.82))
            .overflow_x_scroll()
            .whitespace_nowrap()
            .mono(0.5048, cx)
            .text_color(cx.colours().ink_faint)
    }

    fn says(words: &'static str, is_first: bool) -> gpui::Div {
        div().flex_none().mr(rem(0.1)).when(!is_first, |this| this.ml(rem(0.7))).child(words)
    }

    /// What comes into this level from the rest of the repository: who uses it, and how the program is entered.
    fn edge_above(&self, level: &Level, lit: Option<&data::Lit>, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let hides = self.blank.as_ref().is_some_and(|blank| blank.is_open && !blank.is_graded);
        let of = cx.colours();
        let mut row = Self::edge("edge above", cx);
        let doors: Vec<_> = if hides { Vec::new() } else { level.doors.clone() };
        let has_doors = !doors.is_empty();
        if has_doors {
            row = row.child(Self::says(
                if level.doors_say.starts_with("Its") { "Its users import" } else { "Starts from" },
                true,
            ));
        }
        for door in doors {
            let chip = self.chip(Pointed::Door(door.part.clone()), false, cx);
            let chip = chip.child(icon(Glyph::Play).size(10.0)).child(door.name.clone());
            let file = (!door.file.is_empty())
                .then(|| div().mono(0.4808, cx).text_color(of.ink_faint).child(door.file.clone()));
            row = row.child(chip.children(file).tip(door.tip.clone()));
        }
        if !level.used_by.is_empty() {
            row = row.child(Self::says("Used by", !has_doors));
        }
        for one in &level.used_by {
            row = row.child(self.neighbour(one, lit, cx));
        }
        row
    }

    fn neighbour(&self, one: &data::Neighbour, lit: Option<&data::Lit>, cx: &mut Context<Self>) -> base::Button {
        let is_lit = lit.is_some_and(|lit| lit.elsewhere.contains(&one.id));
        let pointed = Pointed::Elsewhere(one.id.clone());
        let count = div().mono(0.4808, cx).opacity(0.75).child(one.count.to_string());
        self.way_chip(pointed, &one.id, one.tip.clone(), is_lit, cx)
            .child(one.name.clone())
            .child(count)
            .tip(one.tip.clone())
    }

    /// What stands beside the code here, and what the level leans on elsewhere.
    fn edges_below(
        &self,
        level: &Level,
        lit: Option<&data::Lit>,
        cx: &mut Context<Self>,
    ) -> [gpui::Stateful<gpui::Div>; 2] {
        let of = cx.colours();
        let hides = self.blank.as_ref().is_some_and(|blank| blank.is_open && !blank.is_graded);
        let mut beside = Self::edge("edge beside", cx);
        let mode = self.mode_shown();
        let heat = self.heat.clone().filter(|_| mode == Mode::Heat).map(|heat| (self.step(&heat), heat));
        let here: &[_] = if hides { &[] } else { &level.beside };
        if !here.is_empty() {
            beside = beside.child(Self::says("Also here", true));
        }
        for one in here {
            let is_lit = lit.is_some_and(|lit| lit.boxes.contains(&one.id));
            let (says, mark, count) = match &heat {
                Some((step, heat)) => {
                    let edits = heat.edits(&one.id, *step);
                    let shade = crate::paint::warmth(heat.shade(&one.id, *step), cx);
                    let mark = div().border_1().border_color(crate::paint::ink(0.38, cx)).bg(shade);
                    (format!("{} in {}", heat.says(&one.id, *step), heat.when[*step]), mark, Some(edits))
                }
                None => (one.size.clone(), state_mark(one.state, cx), (one.count > 0).then_some(one.count)),
            };
            let mark = mark.flex_none().w(rem(0.7212)).h(rem(0.5288)).rounded(px(2.0));
            let count = count.map(|count| {
                div().mono(0.4808, cx).opacity(0.75).child(keating_screen_codebases::number(count as f32))
            });
            let stops = one.stops.iter().filter(|_| mode == Mode::Route).map(|stop| {
                div()
                    .flex()
                    .items_center()
                    .justify_center()
                    .min_w(rem(0.8173))
                    .h(rem(0.8173))
                    .border(px(1.5))
                    .border_color(of.green_deep)
                    .rounded_full()
                    .text_color(of.green_deep)
                    .mono(0.4808, cx)
                    .font_weight(wear::BOLD)
                    .child(stop.number.to_string())
            });
            let stops: Vec<_> = stops.collect();
            let chip = self
                .way_chip(Pointed::Box(one.id.clone()), &one.id, format!("{}, {says}", one.name), is_lit, cx)
                .child(mark)
                .child(one.name.clone())
                .children(count)
                .children(stops)
                .tip(one.tip.clone());
            beside = beside.child(chip);
        }
        let mut out = Self::edge("edge out", cx);
        if !level.uses.is_empty() {
            out = out.child(Self::says("Uses", true));
        }
        for one in &level.uses {
            out = out.child(self.neighbour(one, lit, cx));
        }
        if !level.libraries.is_empty() {
            out = out.child(Self::says("From outside", level.uses.is_empty()));
        }
        for library in &level.libraries {
            let is_lit = lit.is_some_and(|lit| lit.libraries.contains(&library.name));
            let chip = self.chip(Pointed::Library(library.name.clone()), is_lit, cx);
            out = out.child(chip.child(library.name.clone()).tip(library.tip.clone()));
        }
        [beside, out]
    }

    /// The window onto the map.
    fn view(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let unit = self.unit(window);
        let page = cx.weak_entity();
        let is_measured = self.space;
        let measured = measure(move |size: Size<Pixels>, window, cx| {
            let height = f32::from(size.height) - EDGE * 3.0 * REM * unit;
            let space = Space { width: f32::from(size.width).floor(), height: height.floor(), unit };
            if is_measured != Some(space) {
                let page = page.clone();
                window.defer(cx, move |window, cx| {
                    page.update(cx, |page, cx| page.resize(space, window, cx)).ok();
                });
            }
        });
        let Some(shown) = self.shown.clone() else {
            let body = match &self.trouble {
                Some(trouble) => {
                    let again = button("again", "Try again").glyph(Glyph::Refresh);
                    let again = again.on_click(cx.listener(|page, _, window, cx| page.look_again(window, cx)));
                    empty("The map could not be drawn").sentence(trouble.clone()).child(again).into_any_element()
                }
                None => loading_block("Drawing the map", cx).into_any_element(),
            };
            return div().relative().flex_1().min_h_0().child(measured).child(body).into_any_element();
        };
        let now = cx.background_executor().now();
        let way = self.moving.as_ref().map(|moving| {
            let along = (now - moving.began).as_secs_f32() / lasts(moving.way.as_ref()).as_secs_f32();
            (moving.before.clone(), poses(moving.way.as_ref(), along.min(1.0), moving.scrolled), along >= 1.0)
        });
        let way = match way {
            Some((.., true)) => {
                self.moving = None;
                None
            }
            Some((before, poses, false)) => {
                window.request_animation_frame();
                Some((before, poses))
            }
            None => None,
        };
        let is_file = shown.level.kind == "file";
        let mut levels = Vec::new();
        let coming = way.as_ref().map_or(REST, |(_, [_, coming])| *coming);
        if let Some((before, [leaving, _])) = &way
            && before.level.kind != "file"
        {
            levels.push(self.level(before, *leaving, true, None, window, cx));
        }
        if is_file {
            let file = self.file.clone();
            return div()
                .relative()
                .flex_1()
                .min_h_0()
                .overflow_hidden()
                .child(measured)
                .child(div().absolute().top(rem(EDGE)).left_0().right_0().bottom_0().children(levels))
                .child(div().absolute().inset_0().opacity(coming.opacity).children(file))
                .into_any_element();
        }
        levels.push(self.level(&shown, coming, false, Some(self.place.clone()), window, cx));
        let level = &shown.level;
        let lit = self.pointed_now(window).filter(|_| way.is_none());
        let lit = lit.and_then(|pointed| level.lit.get(&pointed.key()));
        let is_on_line = matches!(self.pointed, Some(Pointed::Line(..)));
        let stage = div()
            .id("stage")
            .relative()
            .flex_none()
            .w_full()
            .h(px(level.height))
            .when(way.is_some(), |this| this.overflow_hidden())
            .when(is_on_line, |this| this.cursor_pointer())
            .on_mouse_move(cx.listener(|page, event: &gpui::MouseMoveEvent, window, cx| {
                if page.moving.is_none() {
                    let found = page.found(event.position, window);
                    page.point(found, cx);
                }
            }))
            .on_click(cx.listener(|page, event: &gpui::ClickEvent, window, cx| {
                if let Some(Pointed::Line(_, pair)) = page.found(event.position(), window) {
                    page.ask_why(format!("pair {pair}"), cx);
                }
            }))
            .on_scroll(cx.listener(|page, event: &gpui::ScrollEvent, window, cx| {
                if !event.modifiers.control && !event.modifiers.platform {
                    return;
                }
                cx.stop_propagation();
                if page.may_turn(cx) {
                    page.turned += f32::from(event.delta.pixel_delta(px(TURN)).y);
                    if page.turned.abs() >= TURN {
                        page.turn(page.turned > 0.0, event.position, window, cx);
                    }
                }
            }))
            .on_pinch(cx.listener(|page, event: &gpui::PinchEvent, window, cx| {
                cx.stop_propagation();
                if page.may_turn(cx) {
                    page.turned += event.delta;
                    if page.turned.abs() >= PINCH {
                        page.turn(page.turned > 0.0, event.position, window, cx);
                    }
                }
            }))
            .children(levels);
        let above = self.edge_above(level, lit, cx);
        let below = self.edges_below(level, lit, cx);
        let body = scrolls("map scroll").track_scroll(&self.scroll).child(above).child(stage).children(below).on_hover(
            cx.listener(|page, is_over: &bool, _, cx| {
                if !is_over {
                    page.point(None, cx);
                }
            }),
        );
        let trouble = self.trouble.clone().map(|trouble| div().p(rem(0.5)).child(warning(trouble, cx)));
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .track_focus(&self.ground)
            .on_key_down(cx.listener(Self::press))
            .child(measured)
            .child(body)
            .children(trouble)
            .into_any_element()
    }

    /// The window or the learner's text has another size now. The same level is laid out anew, without a move.
    fn resize(&mut self, space: Space, window: &mut Window, cx: &mut Context<Self>) {
        if self.space == Some(space) {
            return;
        }
        self.space = Some(space);
        self.look_again(window, cx);
    }

    /// What the boxes and the arrows mean.
    fn legend(&self, level: &Level, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let states = level.meanings.iter().map(|one| {
            let mark = state_mark(one.state, cx).flex_none().w(rem(0.7212)).h(rem(0.5288)).rounded(px(2.0));
            named(
                SharedString::from(format!("state {}", one.name)),
                Role::Label,
                format!("{}: {}", one.name, one.means),
            )
            .flex()
            .items_center()
            .gap(rem(0.3))
            .tip(one.means.clone())
            .child(mark)
            .child(one.name.clone())
        });
        let states: Vec<_> = states.collect();
        let arrow = |is_circle: bool, words: &'static str| {
            let colour = if is_circle { of.amber } else { of.ink_faint };
            let drawn = keating_activities::drawing::picture(cx.look().scale(), move |pen| {
                use keating_activities::drawing::{outline, stroke};
                let line = if is_circle { "M7 4H19" } else { "M0 4H19" };
                pen.outline(&outline(line), None, Some(stroke(colour, 1.25)));
                pen.outline(&outline("M18 .8L26 4L18 7.2z"), Some(colour), None);
                if is_circle {
                    pen.outline(&outline("M8 .8L0 4L8 7.2z"), Some(colour), None);
                }
            });
            div()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .child(div().relative().flex_none().w(rem(26.0 / REM)).h(rem(8.0 / REM)).child(drawn))
                .child(words)
        };
        div()
            .flex()
            .flex_none()
            .flex_wrap()
            .justify_between()
            .gap_x(rem(1.0))
            .gap_y(rem(0.1))
            .px(rem(0.82))
            .py(rem(0.29))
            .border_t_1()
            .border_color(of.line_soft)
            .mono(0.5048, cx)
            .line_height(relative(1.4))
            .text_color(of.ink_soft)
            .child(div().flex().flex_wrap().gap_x(rem(0.8)).children(states))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_x(rem(0.8))
                    .child(arrow(false, "uses"))
                    .when(level.has_circles, |this| this.child(arrow(true, "each other, or in a circle"))),
            )
    }

    /// The note beside the map: about the part, about an arrow, or about the names to put back.
    fn margin(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let level = &self.shown.as_ref()?.level;
        if level.kind == "file" {
            return None;
        }
        let body = |id: String, label: SharedString, cx: &App| {
            scrolls(SharedString::from(id))
                .role(Role::Article)
                .aria_label(label)
                .bg(of.paper)
                .px(rem(0.82))
                .pt(rem(0.77))
                .pb(rem(2.0))
                .children(self.note_trouble.clone().map(|trouble| warning(trouble, cx)))
        };
        if let Some(attempt) = self.blank.as_ref().filter(|blank| blank.is_open) {
            let note = self.blank_note(level, attempt, cx);
            return Some(body("names".into(), "Name the parts".into(), cx).child(note).into_any_element());
        }
        let page = cx.weak_entity();
        let follow = self.go.clone();
        let go: Go = Arc::new(move |address, window, cx| {
            if address == "map:blank" {
                page.update(cx, |page, cx| page.show(Mode::Blank, cx)).ok();
            } else if let Some(what) = address.strip_prefix("tie:") {
                let what = keating_screen_codebases::address::decode(what);
                page.update(cx, |page, cx| what.into_iter().for_each(|what| page.ask_why(what, cx))).ok();
            } else {
                follow(address, window, cx);
            }
        });
        if let Some((what, tie)) = &self.tie {
            let close = icon_button("close-tie", Glyph::X, "Close").small().on_click(cx.listener(|page, _, _, cx| {
                page.tie = None;
                page.tell(cx);
                cx.notify();
            }));
            let head =
                div().flex().items_center().justify_between().child(eyebrow(tie.eyebrow.clone(), cx)).child(close);
            let page = Page::new(format!("tie {what}"), go, 15.0).note();
            let drawn = blocks::blocks(&tie.blocks, &page, window, cx);
            let note = div().flex().flex_col().gap(rem(0.5)).child(head).child(drawn);
            return Some(
                body(format!("tie {what}"), "Why these two are linked".into(), cx).child(note).into_any_element(),
            );
        }
        let Some(note) = &self.note else {
            return Some(
                body("note".into(), "About this part".into(), cx)
                    .child(loading_block("Looking at it", cx))
                    .into_any_element(),
            );
        };
        let page = Page::new(format!("note {}", level.id), go, 15.0).note();
        let drawn = blocks::blocks(&note.blocks, &page, window, cx);
        let text = div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .child(eyebrow(note.eyebrow.clone(), cx))
            .child(title(3, note.title.clone(), 0.9135, cx))
            .child(drawn);
        Some(
            body(format!("note {}", level.id), format!("About {}", note.title).into(), cx)
                .child(text)
                .into_any_element(),
        )
    }

    /// How long ago the way of the course appeared, as long as it still draws itself.
    fn route_drawn(&self, window: &mut Window, cx: &App) -> Option<f32> {
        let since = self.route_since.filter(|_| !cx.reduce_motion())?;
        let time = (cx.background_executor().now() - since).as_secs_f32();
        let tracks = self.shown.as_ref().map_or(0, |shown| shown.tracks.len());
        if time > tracks as f32 * 0.11 + 0.42 {
            return None;
        }
        window.request_animation_frame();
        Some(time)
    }
}

/// The lines that a stop of the course is about.
fn spot_of(tour: &Value, id: &str) -> Option<Spot> {
    let stop = tour["stops"].as_array()?.iter().find(|stop| stop["id"] == id)?;
    let line = |name: &str| stop[name].as_u64().and_then(|line| u32::try_from(line).ok());
    Some(Spot {
        path: stop["path"].as_str()?.to_owned(),
        start_line: line("startLine"),
        end_line: line("endLine"),
        is_missing: false,
    })
}

/// The small box that stands for what the learner has shown.
fn state_mark(state: data::State, cx: &App) -> gpui::Div {
    let of = cx.colours();
    match state {
        data::State::Untouched => div().border_1().border_dashed().border_color(of.ink_faint).bg(of.card),
        data::State::Started => div().border(px(1.5)).border_color(of.ink).bg(of.card),
        data::State::Checked => {
            let ground = keating_activities::drawing::mix(of.green, 0.3, of.card);
            div().border(px(1.5)).border_color(of.green_deep).bg(ground)
        }
    }
}

impl Render for MapPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_narrow = window.viewport_size().width < px(900.0);
        let level = self.shown.as_ref().map(|shown| shown.clone()).filter(|shown| shown.level.kind != "file");
        let view = self.view(window, cx);
        let head = level.as_ref().map(|shown| self.head(&shown.level, is_narrow, cx));
        let foot = level.as_ref().map(|shown| match (self.mode_shown(), self.heat.clone()) {
            (Mode::Heat, Some(heat)) => self.reel(&heat, window, cx),
            _ => self.legend(&shown.level, cx).into_any_element(),
        });
        // In a wide window the conversation takes its place.
        let has_room = !(self.study.read(cx).is_asking() && is_wide(window));
        let margin = if has_room { self.margin(window, cx) } else { None };
        let main = named("map", Role::Region, "Map of the repository")
            .size_full()
            .flex()
            .flex_col()
            .bg(cx.colours().paper)
            .children(head)
            .child(view)
            .children(foot);
        page("Map", main).margin(margin)
    }
}
