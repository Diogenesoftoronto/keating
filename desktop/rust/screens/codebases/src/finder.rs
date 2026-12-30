//! Finding a file, a name, a place that is about something, or a line with a text, without leaving the keyboard.

use std::time::Duration;

use gpui::{
    AnyElement, Context, Entity, EventEmitter, IntoElement, Render, Role, ScrollHandle, SharedString, Task, Window,
    base::input::{InputEvent, MoveDown, MoveUp},
    component::input::InputState,
    div,
    prelude::*,
    px, relative,
};
use keating_frame::sentence;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, icon, loading, named, rem, sheet, text_field, warning, words,
};
use serde_json::{Value, json};

use crate::{
    Study,
    blocks::LineOf,
    data::{Found, Place},
    dress::Reading as _,
    inline::{plain, spans},
    study::Go,
    timeline::number,
};

/// Looking through the files takes longer than a key press, so it waits until the typing stops.
const PAUSE: Duration = Duration::from_millis(130);
const LABEL: &str = "Find a file, a name or text, or ask a question";

pub(crate) enum FinderEvent {
    Close,
}

pub(crate) struct Finder {
    study: Entity<Study>,
    go: Go,
    question: Entity<InputState>,
    found: Option<Found>,
    /// What the answer is for, once the text of the files has been searched as well.
    searched: Option<String>,
    trouble: Option<SharedString>,
    chosen: usize,
    is_reading: bool,
    /// The sheet has the keyboard once it is drawn, and hands it to the field after that.
    takes_keyboard: bool,
    scroll: ScrollHandle,
    _finding: Option<Task<()>>,
    _reading: Option<Task<()>>,
}

impl EventEmitter<FinderEvent> for Finder {}

impl Finder {
    pub(crate) fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let question = cx.new(|cx| InputState::new(window, cx).placeholder("A file, a name, some text, or a question"));
        cx.subscribe_in(&question, window, |finder, _, event: &InputEvent, window, cx| match event {
            InputEvent::Change => {
                finder.chosen = 0;
                finder.find(cx);
            }
            InputEvent::PressEnter { secondary: true, .. } => finder.ask(cx),
            InputEvent::PressEnter { .. } => finder.open(finder.chosen, window, cx),
            _ => {}
        })
        .detach();
        let mut finder = Self {
            study: study.clone(),
            go: Study::goes(study),
            question,
            found: None,
            searched: None,
            trouble: None,
            chosen: 0,
            is_reading: false,
            takes_keyboard: true,
            scroll: ScrollHandle::new(),
            _finding: None,
            _reading: None,
        };
        finder.show(window, cx);
        finder
    }

    /// Gives the field the keyboard. What was asked before is still there, and is written over.
    pub(crate) fn show(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.question.update(cx, |question, cx| question.select_all(window, cx));
        self.takes_keyboard = true;
        self.find(cx);
    }

    fn wanted(&self, cx: &Context<Self>) -> String {
        self.question.read(cx).value().trim().to_owned()
    }

    /// Looks for names at once, and then in the text of the files.
    fn find(&mut self, cx: &mut Context<Self>) {
        let query = self.wanted(cx);
        self.searched = None;
        self._finding = Some(cx.spawn(async move |this, cx| {
            for is_deep in [false, true] {
                if is_deep {
                    if query.is_empty() {
                        return;
                    }
                    cx.background_executor().timer(PAUSE).await;
                }
                let params = json!({ "query": query, "deep": is_deep });
                let Ok(asking) = this.update(cx, |this, cx| this.study.read(cx).ask::<Found>("code.find", params, cx))
                else {
                    return;
                };
                let answer = asking.await;
                this.update(cx, |this, cx| {
                    match answer {
                        Ok(found) => (this.found, this.trouble) = (Some(found), None),
                        Err(failure) => this.trouble = Some(sentence(failure, "This code could not be searched.")),
                    }
                    if is_deep {
                        this.searched = Some(query.clone());
                    }
                    cx.notify();
                })
                .ok();
            }
        }));
        cx.notify();
    }

    /// Brings the rest of the text here, so that it can be searched too.
    fn read_rest(&mut self, cx: &mut Context<Self>) {
        self.is_reading = true;
        let reading = self.study.read(cx).ask::<Value>("code.fill", json!({}), cx);
        self._reading = Some(cx.spawn(async move |this, cx| {
            let answer = reading.await;
            this.update(cx, |this, cx| {
                this.is_reading = false;
                if let Err(failure) = answer {
                    this.trouble = Some(sentence(failure, "The other files could not be read."));
                }
                this.find(cx);
            })
            .ok();
        }));
        cx.notify();
    }

    fn places(&self) -> impl Iterator<Item = &Place> {
        self.found.iter().flat_map(|found| &found.groups).flat_map(|group| &group.rows)
    }

    fn open(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(address) = self.places().nth(index).map(|place| place.go.clone()) else { return };
        cx.emit(FinderEvent::Close);
        (self.go)(&address, window, cx);
    }

    fn ask(&mut self, cx: &mut Context<Self>) {
        let question = self.wanted(cx);
        if !question.is_empty() {
            cx.emit(FinderEvent::Close);
            self.study.update(cx, |study, cx| study.go(crate::Address::Ask(question), cx));
        }
    }

    fn step(&mut self, down: bool, cx: &mut Context<Self>) {
        let count = self.places().count();
        if count > 0 {
            self.chosen = (self.chosen + if down { 1 } else { count - 1 }) % count;
            self.scroll.scroll_to_item(self.child_of(self.chosen));
        }
        cx.stop_propagation();
        cx.notify();
    }

    /// Which child of the list a place is. The titles of the groups are children as well.
    fn child_of(&self, index: usize) -> usize {
        let mut left = index;
        for (group, one) in self.found.iter().flat_map(|found| &found.groups).enumerate() {
            if left < one.rows.len() {
                return if index == 0 { 0 } else { index + group + 1 };
            }
            left -= one.rows.len();
        }
        index
    }

    fn row(&self, place: &Place, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let is_chosen = self.chosen == index;
        let name = if place.is_code {
            div().code(0.5529, cx).line_height(relative(1.5)).child(place.name.clone())
        } else {
            div().font_weight(dress::SEMIBOLD).child(LineOf(spans(&place.name)))
        };
        let label = if place.is_code { place.name.clone() } else { plain(&spans(&place.name)) };
        named(("place", index), Role::ListBoxOption, format!("{label}, {}", place.detail))
            .aria_selected(is_chosen)
            .when(is_chosen, |this| this.aria_active_descendant())
            .relative()
            .flex()
            .items_start()
            .gap(rem(0.43))
            .w_full()
            .px(rem(0.38))
            .py(rem(0.29))
            .ui(0.601, cx)
            .line_height(relative(1.4))
            .cursor_pointer()
            .when(is_chosen, |this| {
                this.bg(of.wash).child(div().absolute().left_0().top_0().h_full().w(px(3.0)).bg(of.green))
            })
            .on_mouse_move(cx.listener(move |this, _, _, cx| {
                if this.chosen != index {
                    this.chosen = index;
                    cx.notify();
                }
            }))
            .on_click(cx.listener(move |this, _, window, cx| this.open(index, window, cx)))
            .child(
                div()
                    .flex_none()
                    .pt(rem(0.12))
                    .text_color(of.ink_faint)
                    .child(icon(Glyph::named(&place.glyph).unwrap_or(Glyph::Doc)).size(14.0)),
            )
            .child(div().flex_1().min_w_0().child(name.w_full().truncate()).child(
                div().w_full().truncate().text_size(rem(0.5048)).text_color(of.ink_faint).child(place.detail.clone()),
            ))
            .into_any_element()
    }

    fn foot(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_empty = self.wanted(cx).is_empty();
        let reach = self.found.as_ref().map(|found| {
            let missing = found.files.saturating_sub(found.held);
            let all = number(found.files as f32);
            let files = |count: u32| format!("{} {}", number(count as f32), if count == 1 { "file" } else { "files" });
            let says = match missing {
                0 => format!("Searches the text of all {all} files. / opens this anywhere."),
                _ => format!("Searches the text of {}, and the names in all {all}.", files(found.held)),
            };
            let rest = (missing > 0).then(|| {
                let name = if self.is_reading {
                    "Reading the rest".to_owned()
                } else {
                    format!("Read the other {} too", number(missing as f32))
                };
                button("rest", name)
                    .small()
                    .ghost()
                    .disabled(self.is_reading)
                    .on_click(cx.listener(|this, _, _, cx| this.read_rest(cx)))
            });
            div()
                .flex_1()
                .min_w(rem(12.0))
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.2))
                .child(words(says).ui(0.5529, cx).line_height(relative(1.5)).text_color(of.ink_faint))
                .children(rest)
        });
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(rem(0.4))
            .w_full()
            .child(reach.unwrap_or_else(|| div().flex_1()))
            .child(
                button("ask-keating", "Ask Keating")
                    .small()
                    .glyph(Glyph::Message)
                    .disabled(is_empty)
                    .on_click(cx.listener(|this, _, _, cx| this.ask(cx))),
            )
    }
}

impl Render for Finder {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.takes_keyboard) {
            cx.defer_in(window, |finder, window, cx| {
                finder.question.update(cx, |question, cx| question.focus(window, cx));
            });
        }
        let of = cx.colours();
        let wanted = self.wanted(cx);
        let mut children: Vec<AnyElement> = Vec::new();
        let mut index = 0;
        for group in self.found.iter().flat_map(|found| &found.groups) {
            children.push(
                div()
                    .px(rem(0.38))
                    .pt(rem(if index == 0 { 0.19 } else { 0.5 }))
                    .pb(rem(0.14))
                    .mono(0.4808, cx)
                    .font_weight(dress::SEMIBOLD)
                    .text_color(of.ink_faint)
                    .child(group.title.clone())
                    .into_any_element(),
            );
            for place in &group.rows {
                children.push(self.row(place, index, cx));
                index += 1;
            }
        }
        let is_searched = self.searched.as_deref() == Some(wanted.as_str());
        let nothing = (index == 0 && !wanted.is_empty()).then(|| {
            if !is_searched {
                return div().flex().pt(rem(0.4)).child(loading("Looking", cx)).into_any_element();
            }
            let is_all = self.found.as_ref().is_some_and(|found| found.held >= found.files);
            let place = if is_all { "this code" } else { "what has been read of this code" };
            let says = format!("Nothing in {place} answers to “{wanted}”. Keating can look for it with you.");
            words(says).pt(rem(0.4)).ui(0.5769, cx).text_color(of.ink_faint).into_any_element()
        });
        let list = named("results", Role::ListBox, "Results")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .children(children)
            .children(nothing);
        // As high whatever is found, so that the field stays where it is while the learner writes.
        let list = div().h(window.viewport_size().height * 0.46).mt(rem(0.43)).overflow_hidden().child(list);
        let close = cx.listener(|_, (): &(), _, cx| cx.emit(FinderEvent::Close));
        let body = div()
            .capture_action(cx.listener(|this, _: &MoveUp, _, cx| this.step(false, cx)))
            .capture_action(cx.listener(|this, _: &MoveDown, _, cx| this.step(true, cx)))
            .child(text_field(LABEL, &self.question).bare())
            .children(self.trouble.clone().map(|trouble| div().pt(rem(0.4)).child(warning(trouble, cx))))
            .child(list);
        sheet("finder", "Go to", move |window, cx| close(&(), window, cx)).width(31.0).child(body).footer(self.foot(cx))
    }
}
