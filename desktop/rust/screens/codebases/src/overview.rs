//! The first page of a repository: what it is and why it exists, how it came to be this way, who makes it, and where
//! it is going. Every claim leads to where it is written.

use std::{cell::Cell, collections::HashMap, rc::Rc};

use gpui::{
    AnyElement, App, Context, Entity, FocusHandle, IntoElement, ListAlignment, ListOffset, ListState, Pixels, Render,
    Role, SharedString, Task, Window, base, div, list, prelude::*, px, relative,
};
use keating_frame::sentence;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, eyebrow, icon, loading, loading_block, named, rem, warning,
    words,
};
use serde_json::json;

use crate::{
    Address, Study, StudyEvent,
    blocks::{self, Page},
    data::{Block, Era, Moment, Overview, Section},
    dress::{Reading as _, measure, title, way},
    inline::plain,
    panes::{is_wide, panes},
    study::Go,
    timeline::{Timeline, TimelineEvent, following},
};

/// The page never gets wider than this, in the web app's rem.
const WIDEST: f32 = 56.0;
const SIDE: f32 = 1.6;
/// Under so many the facts of a chapter stand under it.
const NARROW: f32 = 44.0;

/// The parts of the page from top to bottom. Only those near the window are drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    Beginning,
    /// The title of the history, with the drawing.
    Time,
    Unread,
    Era(usize),
    Coverage,
    Section(usize),
}

pub(crate) struct OverviewPage {
    study: Entity<Study>,
    go: Go,
    overview: Option<Rc<Overview>>,
    trouble: Option<SharedString>,
    parts: Rc<Vec<Part>>,
    list: ListState,
    timeline: Option<Entity<Timeline>>,
    /// The turning points that are open, the last one at the end.
    opened: Vec<String>,
    followed: Option<String>,
    /// Where the learner wants to be, until the page has got there.
    wanted: Option<String>,
    /// The part that they read, by its id.
    current: String,
    room: f32,
    is_side_open: bool,
    /// Gets the keyboard when the learner chooses a turning point on the timeline.
    moments: HashMap<String, FocusHandle>,
    /// Where the one with the keyboard was drawn last.
    focused_top: Rc<Cell<Option<Pixels>>>,
    _asking: Option<Task<()>>,
}

impl OverviewPage {
    pub(crate) fn new(study: &Entity<Study>, _: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.subscribe(study, |page, _, event: &StudyEvent, cx| {
            if matches!(event, StudyEvent::Moved | StudyEvent::Told) {
                page.look(cx);
            }
        })
        .detach();
        cx.observe(study, |page, _, cx| {
            page.arrive(cx);
            cx.notify();
        })
        .detach();
        let list = ListState::new(1, ListAlignment::Top, px(600.0));
        let view = cx.weak_entity();
        list.set_scroll_handler(move |_, window, cx| {
            let view = view.clone();
            window.defer(cx, move |_, cx| {
                view.update(cx, |page, cx| page.notice(cx)).ok();
            });
        });
        let mut page = Self {
            study: study.clone(),
            go: Study::goes(study),
            overview: None,
            trouble: None,
            parts: Rc::new(vec![Part::Beginning]),
            list,
            timeline: None,
            opened: Vec::new(),
            followed: None,
            wanted: None,
            current: "what".to_owned(),
            room: 40.0,
            is_side_open: false,
            moments: HashMap::new(),
            focused_top: Rc::default(),
            _asking: None,
        };
        page.look(cx);
        page.arrive(cx);
        page
    }

    /// Asks for the page, with as much of its history as is known.
    fn look(&mut self, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let asking = study.ask::<Overview>("code.overview", json!({ "progress": study.progress() }), cx);
        self._asking = Some(cx.spawn(async move |this, cx| {
            let overview = asking.await;
            this.update(cx, |page, cx| {
                match overview {
                    Ok(overview) => page.show(Rc::new(overview), cx),
                    Err(failure) => {
                        page.trouble = Some(sentence(failure, "This page could not be put together. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn show(&mut self, overview: Rc<Overview>, cx: &mut Context<Self>) {
        self.trouble = None;
        if self.overview.as_ref() == Some(&overview) {
            return;
        }
        let mut parts = vec![Part::Beginning, Part::Time];
        if overview.eras.is_empty() && overview.coverage.is_empty() {
            parts.push(Part::Unread);
        }
        parts.extend((0..overview.eras.len()).map(Part::Era));
        if !overview.coverage.is_empty() {
            parts.push(Part::Coverage);
        }
        let more = overview.sections.iter().enumerate().filter(|(_, section)| !["what", "time"].contains(&&*section.id));
        parts.extend(more.map(|(index, _)| Part::Section(index)));
        let was = self.list.logical_scroll_top();
        self.list.reset(parts.len());
        self.list.scroll_to(was);
        self.parts = Rc::new(parts);
        self.timeline = overview.time.is_some().then(|| {
            let timeline = cx.new(|cx| Timeline::new(overview.clone(), self.go.clone(), cx));
            cx.subscribe(&timeline, Self::hear_timeline).detach();
            timeline
        });
        self.overview = Some(overview);
        self.tell(cx);
    }

    fn hear_timeline(&mut self, _: Entity<Timeline>, event: &TimelineEvent, cx: &mut Context<Self>) {
        match event {
            TimelineEvent::Chapter(id) | TimelineEvent::Moment(id) => {
                let address = Address::At(id.clone());
                self.study.update(cx, |study, cx| study.go(address, cx));
            }
            TimelineEvent::Follow(part) => self.follow(part.clone(), cx),
        }
    }

    fn follow(&mut self, part: Option<String>, cx: &mut Context<Self>) {
        self.followed = part;
        // The chapters below list only what changed it.
        self.list.remeasure();
        self.tell(cx);
        cx.notify();
    }

    /// The learner came here for a chapter, a section or a turning point.
    fn arrive(&mut self, cx: &mut Context<Self>) {
        if let Address::At(id) = self.study.read(cx).here()
            && self.wanted.as_ref() != Some(id)
        {
            self.wanted = Some(id.clone());
        }
    }

    /// Where an id stands: the part of the page, and whether it is a turning point in it.
    fn place(&self, id: &str) -> Option<(usize, bool)> {
        let overview = self.overview.as_ref()?;
        let find = |wanted: Part| self.parts.iter().position(|part| *part == wanted);
        if let Some(era) = overview.eras.iter().position(|era| era.id == id) {
            return Some((find(Part::Era(era))?, false));
        }
        if let Some(era) = overview.eras.iter().position(|era| era.moments.iter().any(|moment| moment == id)) {
            return Some((find(Part::Era(era))?, true));
        }
        match id {
            "what" => Some((0, false)),
            "time" => Some((1, false)),
            _ => {
                let section = overview.sections.iter().position(|section| section.id == id)?;
                Some((find(Part::Section(section))?, false))
            }
        }
    }

    /// Goes to what is wanted, once there is a page.
    fn settle(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.wanted.clone() else { return };
        if self.overview.is_none() {
            return;
        }
        self.wanted = None;
        let Some((item, is_moment)) = self.place(&id) else { return };
        if is_moment {
            // One that did not change the followed part is not in the list.
            let changed = self.followed.as_ref().is_none_or(|part| self.has_changed(&id, part));
            if !changed {
                self.followed = None;
            }
            self.opened.retain(|open| *open != id);
            self.opened.push(id.clone());
            self.tell(cx);
        }
        self.list.remeasure();
        self.list.scroll_to(ListOffset { item_ix: item, offset_in_item: px(0.0) });
        self.current = self.id_of(item);
        if is_moment {
            let focus = self.moments.entry(id).or_insert_with(|| cx.focus_handle().tab_stop(true)).clone();
            window.focus(&focus, cx);
            // The page knows where it stands once it has drawn the chapter.
            let list = self.list.clone();
            let seen = self.focused_top.clone();
            let view = cx.weak_entity();
            window.on_next_frame(move |window, _| {
                window.on_next_frame(move |_, cx| {
                    let top = list.viewport_bounds().top();
                    if let Some(there) = seen.get() {
                        list.scroll_by(there - top - px(72.0));
                    }
                    view.update(cx, |_, cx| cx.notify()).ok();
                });
            });
        }
        cx.notify();
    }

    fn has_changed(&self, moment: &str, part: &str) -> bool {
        let time = self.overview.as_ref().and_then(|overview| overview.time.as_ref());
        let pin = time.and_then(|time| time.pins.iter().find(|pin| pin.id == moment));
        pin.is_none_or(|pin| pin.boxes.iter().any(|one| one == part))
    }

    fn id_of(&self, item: usize) -> String {
        let overview = self.overview.as_ref();
        let id = match self.parts.get(item) {
            Some(Part::Era(era)) => overview.and_then(|overview| Some(overview.eras.get(*era)?.id.clone())),
            Some(Part::Section(section)) => {
                overview.and_then(|overview| Some(overview.sections.get(*section)?.id.clone()))
            }
            Some(Part::Time | Part::Unread | Part::Coverage) => Some("time".to_owned()),
            _ => None,
        };
        id.unwrap_or_else(|| "what".to_owned())
    }

    /// The part that fills most of the top of the page is the one being read.
    fn notice(&mut self, cx: &mut Context<Self>) {
        let window = self.list.viewport_bounds();
        let line = window.top() + window.size.height * 0.3;
        let first = self.list.logical_scroll_top().item_ix;
        let items = first..self.parts.len();
        let reading = items.take_while(|item| self.list.bounds_for_item(*item).is_some_and(|at| at.top() <= line)).last();
        let id = self.id_of(reading.unwrap_or(first));
        if id != self.current {
            self.current = id;
            self.tell(cx);
            cx.notify();
        }
    }

    /// Tells the tutor what is in front of the learner, as the web app does.
    fn tell(&mut self, cx: &mut Context<Self>) {
        let Some(overview) = &self.overview else { return };
        let era = overview.eras.iter().position(|era| era.id == self.current);
        let reading = match era.map(|index| (index, &overview.eras[index])) {
            Some((index, era)) => format!("chapter {} of its history, “{}” [{}]", index + 1, era.title, era.id),
            None => {
                let section = overview.sections.iter().find(|section| section.id == self.current);
                format!("“{}”", section.map_or("What it is", |section| &section.name))
            }
        };
        let mut notes = vec![format!("They are reading {reading}.")];
        if overview.eras.is_empty() {
            notes.push("Its history has not been read yet.".to_owned());
        }
        if let Some(id) = self.opened.last()
            && let Some(moment) = overview.moments.iter().find(|moment| moment.id == *id)
        {
            notes.push(format!("The turning point they opened last is “{}” [{id}].", moment.title));
        }
        if let Some(part) = &self.followed {
            notes.push(format!("They follow one part through its history: {part}."));
        }
        let sight = json!({ "view": "overview", "inside": notes });
        self.study.update(cx, |study, _| study.see(sight));
    }

    fn toggle(&mut self, id: &str, item: usize, cx: &mut Context<Self>) {
        if self.opened.iter().any(|open| open == id) {
            self.opened.retain(|open| open != id);
        } else {
            self.opened.push(id.to_owned());
        }
        self.list.remeasure_items(item..item + 1);
        self.tell(cx);
        cx.notify();
    }

    fn contents(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let entry = |id: &str, index: usize, name: &str, mark: AnyElement, is_deep: bool, cx: &mut Context<Self>| {
            let is_current = self.current == id;
            let address = Address::At(id.to_owned());
            way(("contents", index), name.to_owned(), cx)
                .selected(is_current)
                .flex()
                .items_start()
                .w_full()
                .gap(rem(0.43))
                .pl(rem(if is_deep { 1.3 } else { 0.58 }))
                .pr(rem(0.58))
                .py(rem(0.36))
                .when(is_current, |this| this.bg(of.wash))
                .on_click(cx.listener(move |page, _, _, cx| {
                    page.is_side_open = false;
                    page.study.update(cx, |study, cx| study.go(address.clone(), cx));
                }))
                .child(mark)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .ui(0.601, cx)
                        .line_height(relative(1.35))
                        .font_weight(if is_current { dress::BOLD } else { dress::MEDIUM })
                        .child(name.to_owned()),
                )
        };
        let mut entries = Vec::new();
        let mut index = 0;
        for section in self.overview.iter().flat_map(|overview| &overview.sections) {
            let is_current = self.current == section.id;
            let glyph = Glyph::named(&section.glyph).unwrap_or(Glyph::Book);
            let mark = div()
                .flex()
                .flex_none()
                .size(rem(1.0))
                .items_center()
                .justify_center()
                .text_color(if is_current { of.ink } else { of.ink_soft })
                .child(icon(glyph).size(14.0));
            entries.push(entry(&section.id, index, &section.name, mark.into_any_element(), false, cx).into_any_element());
            index += 1;
            if section.id != "time" {
                continue;
            }
            for (number, era) in self.overview.iter().flat_map(|overview| &overview.eras).enumerate() {
                let is_current = self.current == era.id;
                let mark = numbered(number + 1, is_current, cx);
                entries.push(entry(&era.id, index, &era.title, mark, true, cx).into_any_element());
                index += 1;
            }
        }
        named("contents", Role::Navigation, "On this page")
            .size_full()
            .overflow_y_scroll()
            .py(rem(0.77))
            .children(entries)
    }

    fn part(&mut self, item: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(overview) = self.overview.clone() else { return div().into_any_element() };
        let Some(part) = self.parts.get(item).copied() else { return div().into_any_element() };
        let of = cx.colours();
        let room = self.room;
        let section_top = |this: gpui::Div| {
            this.child(div().h(px(1.5)).w_full().mb(rem(1.35)).bg(of.line_strong)).pt(rem(2.6))
        };
        let content = match part {
            Part::Beginning => div().pt(rem(1.6)).child(self.beginning(&overview, window, cx)),
            Part::Time => section_top(div())
                .child(title(2, "How it got here", 1.202, cx).pb(rem(0.9)))
                .children(self.timeline.clone())
                .children(self.following(&overview, window, cx)),
            Part::Unread => div().child(self.unread(&overview, window, cx)),
            Part::Era(era) => div()
                .pt(rem(if era == 0 { 0.9 } else { 0.4 }))
                .child(self.era(&overview, era, item, window, cx)),
            Part::Coverage => {
                let page = Page::new("coverage", self.go.clone(), room).note();
                div()
                    .mt(rem(0.9))
                    .pt(rem(0.6))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .child(blocks::blocks(&overview.coverage, &page, window, cx))
                    .when(self.study.read(cx).is_reading_story(), |this| {
                        this.child(div().flex().pt(rem(0.4)).child(loading("Reading it again", cx)))
                    })
            }
            Part::Section(section) => section_top(div()).child(self.section(&overview.sections[section], window, cx)),
        };
        div()
            .flex()
            .w_full()
            .justify_center()
            .px(rem(SIDE))
            .when(item + 1 == self.parts.len(), |this| this.pb(rem(5.0)))
            .child(div().w_full().max_w(rem(WIDEST - 2.0 * SIDE)).child(content))
            .into_any_element()
    }

    fn beginning(&self, overview: &Overview, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let page = Page::new("beginning", self.go.clone(), self.room);
        let about = blocks::text(&overview.says, &page, cx).reading(0.7692, cx).line_height(relative(1.6));
        let doors = blocks::actions(&overview.actions, &page, false);
        let purpose = (!overview.purpose.is_empty()).then(|| {
            div()
                .w_full()
                .mt(rem(1.0))
                .flex()
                .flex_col()
                .gap(rem(0.6))
                .child(keating_kit::heading(3, "Why it exists", cx).ui(0.673, cx))
                .child(self.purpose(&overview.purpose, window, cx))
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.58))
            .child(eyebrow(overview.eyebrow.clone(), cx))
            .child(title(1, overview.title.clone(), 1.7308, cx).line_height(relative(1.12)))
            .when(!overview.says.is_empty(), |this| this.child(div().max_w(rem(28.0)).child(about)))
            .child(doors)
            .children(purpose)
    }

    /// The first words are set large, because they answer the first question that anyone has.
    fn purpose(&self, purpose: &[Block], window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (first, others) = purpose.split_at(1);
        let large = match &first[0] {
            Block::Quote { md, by, title, go, date } => {
                let page = Page::new("purpose first", self.go.clone(), self.room);
                let words = blocks::text(&format!("“{md}”"), &page, cx).reading(0.9615, cx).line_height(relative(1.5));
                let source = Block::Links {
                    rows: vec![crate::data::Line {
                        md: [by.clone(), title.clone()].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                        note: date.clone(),
                        go: go.clone(),
                    }],
                };
                div()
                    .max_w(rem(33.0))
                    .pl(rem(0.58))
                    .border_l(px(3.0))
                    .border_color(of.green)
                    .child(words)
                    .child(
                        div()
                            .mt(rem(0.2))
                            .text_color(of.green_deep)
                            .child(blocks::blocks(&[source], &page.clone().note(), window, cx)),
                    )
                    .into_any_element()
            }
            _ => blocks::blocks(first, &Page::new("purpose first", self.go.clone(), self.room), window, cx)
                .into_any_element(),
        };
        let columns = ((self.room + 1.6) / 16.6).floor().clamp(1.0, 3.0) as u16;
        let page = |index: usize| Page::new(format!("purpose {index}"), self.go.clone(), self.room / f32::from(columns));
        let others: Vec<_> = others
            .iter()
            .enumerate()
            .map(|(index, one)| div().min_w_0().child(blocks::blocks(std::slice::from_ref(one), &page(index), window, cx)))
            .collect();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.8))
            .child(large)
            .child(div().grid().grid_cols(columns).gap_x(rem(1.6)).gap_y(rem(0.8)).children(others))
    }

    /// The part being followed, in a few words, and the way to it.
    fn following(&self, overview: &Overview, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let part = self.followed.as_ref()?;
        let words = following(overview.time.as_ref()?, part);
        let page = Page::new(format!("following {part}"), self.go.clone(), self.room).note();
        let leave = button("follow-all", "Follow everything")
            .small()
            .ghost()
            .on_click(cx.listener(|page, _, _, cx| page.follow(None, cx)));
        Some(
            named("following", Role::Status, format!("Following {part}"))
                .mt(rem(0.9))
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.3))
                .px(rem(0.72))
                .py(rem(0.53))
                .border_l(px(3.0))
                .border_color(of.green_deep)
                .bg(of.paper_deep)
                .child(blocks::blocks(&words, &page, window, cx))
                .child(leave)
                .into_any_element(),
        )
    }

    fn unread(&self, overview: &Overview, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        if self.study.read(cx).is_reading_story() {
            let of = cx.colours();
            let about = self.study.read(cx).about();
            let from = match (&about.folder, &*about.forge.name) {
                (Some(_), _) => "Keating is reading its commits from this folder.".to_owned(),
                (None, forge) => format!("Keating is asking {forge} for its commits, releases and issues."),
            };
            return div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.6))
                .child(loading("Reading its history", cx))
                .child(words(from).reading(0.7212, cx).text_color(of.ink_soft))
                .into_any_element();
        }
        let page = Page::new("unread", self.go.clone(), self.room);
        div().max_w(rem(36.0)).child(blocks::blocks(&overview.unread, &page, window, cx)).into_any_element()
    }

    /// A stretch of the history with one character: what it was about, its turning points, and beside them the facts.
    fn era(
        &mut self,
        overview: &Overview,
        index: usize,
        item: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let look = cx.look();
        let pen = look.fonts.margin.clone();
        let Era { id, title: name, when, says, moments, beside } = &overview.eras[index];
        let is_narrow = self.room < NARROW;
        let shown: Vec<_> = moments
            .iter()
            .filter(|moment| self.followed.as_ref().is_none_or(|part| self.has_changed(moment, part)))
            .filter_map(|id| overview.moments.iter().find(|moment| moment.id == *id))
            .collect();
        let hidden = moments.len() - shown.len();
        let room = if is_narrow { self.room - 2.1 } else { self.room - 2.1 - 15.5 };
        let count = shown.len();
        let shown: Vec<_> = shown
            .into_iter()
            .enumerate()
            .map(|(at, moment)| self.moment(moment, item, at + 1 == count, room, window, cx))
            .collect();
        let head = div()
            .flex()
            .items_start()
            .gap(rem(0.72))
            .child(
                div()
                    .flex_none()
                    .w(rem(1.3462))
                    .font_family(pen)
                    .text_size(rem(2.1))
                    .line_height(relative(0.82))
                    .text_center()
                    .text_color(of.green_deep)
                    .child((index + 1).to_string()),
            )
            .child(
                div()
                    .min_w_0()
                    .child(title(3, name.clone(), 0.9615, cx))
                    .child(words(when.clone()).mono(0.5288, cx).line_height(relative(1.5)).text_color(of.ink_faint)),
            );
        let page = Page::new(format!("era {id}"), self.go.clone(), room);
        let hidden = (hidden > 0).then(|| {
            let says = format!(
                "{hidden} turning point{} here did not change the part you are following.",
                if hidden == 1 { "" } else { "s" }
            );
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .child(words(says).ui(0.5769, cx).text_color(of.ink_faint))
                .child(
                    button(("everything", index), "Show everything")
                        .small()
                        .ghost()
                        .on_click(cx.listener(|page, _, _, cx| page.follow(None, cx))),
                )
        });
        let main = div()
            .flex()
            .flex_col()
            .gap(rem(0.72))
            .pl(rem(2.0673))
            .when(!says.is_empty(), |this| {
                this.child(blocks::text(says, &page, cx).reading(0.7212, cx).line_height(relative(1.6)))
            })
            .child(named(("moments", index), Role::List, "Turning points").flex().flex_col().children(shown))
            .children(hidden);
        let aside = Page::new(format!("beside {id}"), self.go.clone(), if is_narrow { 20.0 } else { 13.5 }).note();
        let aside = blocks::blocks(beside, &aside, window, cx).gap(rem(0.8));
        let frame = named(("era", index), Role::Region, format!("Chapter {}: {name}", index + 1))
            .pt(rem(1.2))
            .pb(rem(0.4))
            .when(index > 0, |this| this.border_t_1().border_color(of.line_soft));
        if is_narrow {
            frame
                .flex()
                .flex_col()
                .gap(rem(0.5))
                .child(head)
                .child(main)
                .child(div().pl(rem(2.0673)).child(aside))
                .into_any_element()
        } else {
            frame
                .flex()
                .gap(rem(2.0))
                .child(div().flex_1().min_w_0().flex().flex_col().gap(rem(0.5)).child(head).child(main))
                .child(div().flex_none().w(rem(13.5)).pt(rem(0.2)).child(aside))
                .into_any_element()
        }
    }

    /// A turning point: the problem, what was decided and why, what was turned down, and what it did to the code.
    fn moment(
        &mut self,
        moment: &Moment,
        item: usize,
        is_last: bool,
        room: f32,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let of = cx.colours();
        let is_open = self.opened.contains(&moment.id);
        let focus = self.moments.entry(moment.id.clone()).or_insert_with(|| cx.focus_handle().tab_stop(true)).clone();
        let glyph = Glyph::named(&moment.glyph).unwrap_or(Glyph::Flag);
        let mark = div()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(rem(1.25))
            .rounded_full()
            .border(px(1.5))
            .border_color(of.ink)
            .when(moment.is_wrong, |this| this.border_dashed())
            .map(|this| if is_open { this.bg(of.ink).text_color(of.paper) } else { this.bg(of.paper) })
            .child(icon(glyph).size(13.0).inverse(is_open));
        let id = moment.id.clone();
        let name = moment.title.replace('`', "");
        let is_wanted = focus.is_focused(window);
        let top = self.focused_top.clone();
        let head = base::Button::new(SharedString::from(format!("moment {}", moment.id)))
            .accessibility_label(name)
            .aria_expanded(is_open)
            .track_focus(&focus)
            .flex()
            .items_start()
            .justify_start()
            .gap(rem(0.25))
            .max_w_full()
            .text_left()
            .ui(0.6971, cx)
            .line_height(relative(1.4))
            .font_weight(dress::SEMIBOLD)
            .cursor_pointer()
            .hover(|style| style.text_color(of.green_deep))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(cx.listener(move |page, _, _, cx| page.toggle(&id, item, cx)))
            .child(div().min_w_0().child(blocks::LineOf(spans(&moment.title))))
            .child(
                div()
                    .flex_none()
                    .pt(rem(0.15))
                    .text_color(of.ink_faint)
                    .child(icon(if is_open { Glyph::Chevu } else { Glyph::Chev }).size(13.0)),
            );
        let page = Page::new(format!("moment {}", moment.id), self.go.clone(), room - 1.9);
        let body = if is_open {
            div()
                .mt(rem(0.5))
                .pb(rem(0.4))
                .child(blocks::blocks(&moment.body, &page, window, cx).gap(rem(0.48)))
                .into_any_element()
        } else {
            div()
                .mt(rem(0.2))
                .max_w(rem(40.0))
                .reading(0.6731, cx)
                .line_height(relative(1.55))
                .text_color(of.ink_soft)
                .line_clamp(2)
                .child(plain(&moment.short))
                .into_any_element()
        };
        div()
            .relative()
            .flex()
            .gap(rem(0.58))
            .pb(rem(0.9))
            .when(is_wanted, |this| {
                this.child(gpui::canvas(move |bounds, _, _| top.set(Some(bounds.top())), |_, (), _, _| ()).absolute().size_full())
            })
            .when(!is_last, |this| {
                this.child(
                    div().absolute().left(rem(0.6)).top(rem(1.35)).bottom(rem(0.1)).w(px(1.0)).bg(of.line),
                )
            })
            .child(mark)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(div().flex().child(head))
                    .child(
                        words(format!("{} · {}", moment.kind, moment.day))
                            .mono(0.5288, cx)
                            .line_height(relative(1.5))
                            .text_color(of.ink_faint),
                    )
                    .child(body),
            )
            .into_any_element()
    }

    fn section(&self, section: &Section, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let page = Page::new(format!("section {}", section.id), self.go.clone(), self.room);
        named(SharedString::from(format!("section {}", section.id)), Role::Region, section.name.clone())
            .flex()
            .flex_col()
            .gap(rem(0.9))
            .child(title(2, section.name.clone(), 1.202, cx))
            .children(section.note.clone().map(|note| {
                words(note).max_w(rem(40.0)).mt(rem(-0.6)).ui(0.673, cx).line_height(relative(1.5)).text_color(of.ink_soft)
            }))
            .child(blocks::blocks(&section.blocks, &page, window, cx))
    }
}

/// A title in which code stands between backticks, as Markdown of one line.
fn spans(title: &str) -> String {
    let text = |part: &str| {
        part.chars().fold(String::new(), |mut line, letter| {
            if letter.is_ascii_punctuation() {
                line.push('\\');
            }
            line.push(letter);
            line
        })
    };
    let parts: Vec<_> = title.split('`').collect();
    if parts.len().is_multiple_of(2) {
        return text(title);
    }
    let part = |(index, part): (usize, &&str)| if index % 2 == 1 { format!("`{part}`") } else { text(part) };
    parts.iter().enumerate().map(part).collect()
}

/// A number in a circle: a chapter, or a place in the course.
pub(crate) fn numbered(number: usize, is_current: bool, cx: &App) -> AnyElement {
    let of = cx.colours();
    let (fill, ink, edge) = if is_current { (of.ink, of.paper, of.ink) } else { (of.paper, of.ink_soft, of.line) };
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(rem(1.0))
        .rounded_full()
        .border_1()
        .border_color(edge)
        .bg(fill)
        .text_color(ink)
        .mono(0.4808, cx)
        .font_weight(dress::SEMIBOLD)
        .child(number.to_string())
        .into_any_element()
}

impl Render for OverviewPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.settle(window, cx);
        if let Some(timeline) = &self.timeline {
            let is_era = |overview: &Rc<Overview>| overview.eras.iter().any(|era| era.id == self.current);
            let chapter = self.overview.as_ref().filter(|overview| is_era(overview)).map(|_| self.current.clone());
            let followed = self.followed.clone();
            timeline.update(cx, |timeline, cx| timeline.set_place(chapter, followed, cx));
        }
        let view = cx.weak_entity();
        let measured = measure(move |size, window, cx| {
            let view = view.clone();
            let room = size.width / rem(1.0).to_pixels(window.rem_size());
            let room = (room - 2.0 * SIDE).min(WIDEST - 2.0 * SIDE);
            if view.upgrade().is_some_and(|view| (view.read(cx).room - room).abs() > 0.05) {
                window.defer(cx, move |_, cx| {
                    view.update(cx, |page, cx| {
                        page.room = room;
                        page.list.remeasure();
                        cx.notify();
                    })
                    .ok();
                });
            }
        });
        let main = div().size_full().relative().child(measured).child(match (&self.overview, &self.trouble) {
            (_, Some(trouble)) => div()
                .p(rem(SIDE))
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.5))
                .child(warning(trouble.clone(), cx))
                .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(|page, _, _, cx| {
                    page.trouble = None;
                    page.look(cx);
                    cx.notify();
                })))
                .into_any_element(),
            (None, None) => div().p(rem(SIDE)).child(loading_block("Putting the page together", cx)).into_any_element(),
            (Some(_), None) => {
                let parts = cx.processor(|page, item: usize, window, cx| page.part(item, window, cx));
                list(self.list.clone(), parts).size_full().into_any_element()
            }
        });
        let is_open = self.is_side_open && !is_wide(window);
        let side = self.contents(cx);
        panes("On this page", side, main, is_open, {
            let view = cx.weak_entity();
            move |is_open, _, cx| {
                view.update(cx, |page, cx| {
                    page.is_side_open = is_open;
                    cx.notify();
                })
                .ok();
            }
        })
    }
}
