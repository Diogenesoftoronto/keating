//! Finds a model among hundreds.

use gpui::{
    ClickEvent, Context, Entity, EventEmitter, IntoElement, KeyDownEvent, Render, Role, ScrollHandle, Window, base,
    base::input::InputEvent, component::input::InputState, div, prelude::*, relative,
};
use keating_contracts::model::Model;
use keating_frame::models;
use keating_kit::{ActiveLook as _, Dress as _, dress, named, rem, search_field, sheet};

use crate::parts::sentence;

/// More than anybody reads. A word more in the search finds the rest.
const MOST_SHOWN: usize = 60;

pub(crate) struct Picker {
    find: Entity<InputState>,
    /// Every model that can be asked, with the name of its provider.
    all: Vec<(String, Model)>,
    /// Not drawn yet.
    is_new: bool,
    /// The one that Enter takes.
    pointed: usize,
    scroll: ScrollHandle,
}

pub(crate) enum PickerEvent {
    Picked(Model),
    Closed,
}

impl EventEmitter<PickerEvent> for Picker {}

impl Picker {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let find = cx.new(|cx| InputState::new(window, cx).placeholder("Search models"));
        cx.subscribe(&find, |picker, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                picker.pointed = 0;
                cx.notify();
            }
            InputEvent::PressEnter { .. } => {
                let model = picker.found(cx).get(picker.pointed).map(|(_, model)| model.clone());
                if let Some(model) = model {
                    cx.emit(PickerEvent::Picked(model));
                }
            }
            _ => {}
        })
        .detach();
        let all = models::offered(cx).into_iter();
        let all = all.flat_map(|(provider, models)| models.into_iter().map(move |model| (provider.clone(), model)));
        Self { find, all: all.collect(), is_new: true, pointed: 0, scroll: ScrollHandle::new() }
    }

    fn found(&self, cx: &gpui::App) -> Vec<&(String, Model)> {
        let query = self.find.read(cx).value().to_lowercase();
        let words: Vec<_> = query.split_whitespace().collect();
        let is_found = |(provider, model): &&(String, Model)| {
            let text = format!("{provider} {} {}", model.name(), model.id()).to_lowercase();
            words.iter().all(|word| text.contains(word))
        };
        self.all.iter().filter(is_found).collect()
    }

    fn hear_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let count = self.found(cx).len().min(MOST_SHOWN);
        if count == 0 {
            return;
        }
        match event.keystroke.key.as_str() {
            "down" => self.pointed = (self.pointed + 1) % count,
            "up" => self.pointed = (self.pointed + count - 1) % count,
            _ => return,
        }
        self.scroll.scroll_to_item(self.pointed);
        window.prevent_default();
        cx.stop_propagation();
        cx.notify();
    }
}

impl Render for Picker {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.is_new) {
            // The sheet takes the keyboard when it is first drawn, and only then can the field have it.
            let field = self.find.clone();
            window.defer(cx, move |window, cx| field.update(cx, |field, cx| field.focus(window, cx)));
        }
        let of = cx.colours();
        let found = self.found(cx);
        let more = found.len().saturating_sub(MOST_SHOWN);
        let shown: Vec<_> = found.into_iter().take(MOST_SHOWN).cloned().collect();
        let is_empty = shown.is_empty();
        let rows = shown.into_iter().enumerate().map(|(index, (provider, model))| {
            let name = model.name().to_owned();
            base::Button::new(("model", index))
                .role(Role::ListBoxOption)
                .accessibility_label(format!("{name}, {provider}"))
                .w_full()
                .flex_none()
                .justify_between()
                .gap(rem(0.5))
                .px(rem(0.4))
                .py(rem(0.35))
                .border_b_1()
                .border_color(of.line_soft)
                .when(index == self.pointed, |this| this.bg(of.wash))
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .cursor_pointer()
                .ui(0.5769, cx)
                .line_height(relative(1.4))
                .on_click(cx.listener(move |_, _: &ClickEvent, _, cx| cx.emit(PickerEvent::Picked(model.clone()))))
                .child(div().min_w_0().font_weight(dress::SEMIBOLD).child(name))
                .child(div().flex_none().mono(0.49, cx).text_color(of.ink_soft).child(provider))
        });
        let rows: Vec<_> = rows.collect();
        let view = cx.weak_entity();
        sheet("pick-model", "Choose a model", move |_, cx| {
            view.update(cx, |_, cx| cx.emit(PickerEvent::Closed)).ok();
        })
        .width(26.0)
        .child(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .on_key_down(cx.listener(Self::hear_key))
                .child(search_field("Search models", &self.find))
                .child(
                    named("found-models", Role::ListBox, "Models")
                        .flex()
                        .flex_col()
                        .max_h(rem(17.0))
                        .overflow_y_scroll()
                        .track_scroll(&self.scroll)
                        .children(rows),
                )
                .when(is_empty, |this| this.child(sentence("No model has a name like that.", cx)))
                .when(more > 0, |this| {
                    this.child(sentence(format!("{more} more. Write a part of the name to find one."), cx))
                }),
        )
    }
}
