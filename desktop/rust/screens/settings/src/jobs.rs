//! Which model teaches, and how long it thinks.

use gpui::{AnyView, App, Context, Entity, IntoElement, Render, Window, div, prelude::*};
use keating_contracts::model::ThinkingLevel;
use keating_frame::{ActiveKeating as _, Place, go, models, offline, ui_settings};
use keating_kit::{ActiveLook as _, Dress as _, Status, button, choice, dress, rem, select};

use crate::{
    picker::{Picker, PickerEvent},
    rows::{row, rows, saved_hint, status},
};

/// How a level is called, and what it means.
pub(crate) const LEVELS: [(ThinkingLevel, &str, &str); 7] = [
    (ThinkingLevel::Off, "Off", "Fastest responses, no reasoning tokens"),
    (ThinkingLevel::Minimal, "Minimal", "Brief internal checks"),
    (ThinkingLevel::Low, "Low", "Light reasoning for simple tasks"),
    (ThinkingLevel::Medium, "Medium", "Balanced depth and speed"),
    (ThinkingLevel::High, "High", "Deeper analysis for complex questions"),
    (ThinkingLevel::Xhigh, "Extra high", "Extended reasoning for difficult questions"),
    (ThinkingLevel::Max, "Maximum", "Most thorough reasoning (select models only)"),
];

pub(crate) struct Jobs {
    picker: Option<Entity<Picker>>,
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|_| Jobs { picker: None }).into()
}

impl Jobs {
    fn pick(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let picker = cx.new(|cx| Picker::new(window, cx));
        cx.subscribe_in(&picker, window, |jobs, _, event, window, cx| {
            if let PickerEvent::Picked(model) = event {
                models::set_standard(Some(model), cx);
                if offline::is_missing(model, cx) {
                    go(Place::new(crate::SCREEN.path, "models.offline"), window, cx);
                }
            }
            jobs.picker = None;
            cx.notify();
        })
        .detach();
        self.picker = Some(picker);
        cx.notify();
    }
}

impl Render for Jobs {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let standard = models::standard(cx);
        let now = models::chosen(cx).map(|(model, _)| model);
        let name = match (&standard, &now) {
            (_, None) => "Nobody can answer yet".to_owned(),
            (Some(_), Some(model)) => model.name().to_owned(),
            (None, Some(model)) => format!("Most recently used: {}", model.name()),
        };
        // The model that was chosen is not there now, for example because its key was removed.
        let missing = standard.as_ref().filter(|key| now.is_some() && models::find(key, cx).is_none());
        let missing = missing.map(|key| {
            let id = key.rsplit("::").next().unwrap_or(key);
            status(Status::Bad, format!("{id} can't be asked now. Until it can, another model teaches."), cx)
        });
        // A tutor that can only be downloaded is offered too.
        let is_connected = now.is_some() && !models::offered(cx).is_empty();
        let act = if is_connected {
            button("change-teaching", "Change")
                .line()
                .named("Change teaching model")
                .on_click(cx.listener(|jobs, _, window, cx| jobs.pick(window, cx)))
        } else {
            button("connect", "Connect a provider")
                .accent()
                .disabled(cx.keating().connected.is_none())
                .on_click(|_, window, cx| go(Place::new(crate::SCREEN.path, "models.providers"), window, cx))
        };
        let teaching = row("teaching").control(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .child(div().mono(0.53, cx).text_color(of.ink_soft).font_weight(dress::MEDIUM).child(name))
                .child(act),
        );
        let teaching = teaching.children(missing).children(standard.is_some().then(|| {
            div().flex().child(
                button("most-recent", "Use most recently used instead")
                    .ghost()
                    .small()
                    .on_click(|_, _, cx| models::set_standard(None, cx)),
            )
        }));
        let levels = LEVELS.map(|(level, name, about)| choice(level, name).hint(about));
        let thinking = select("level", "Reasoning level", levels, ui_settings(cx).reasoning_level, |level, _, cx| {
            models::set_thinking(level, cx);
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.55))
            .child(rows([teaching.into_any_element(), row("ui-reasoning").control(thinking).into_any_element()], cx))
            .child(saved_hint(cx))
            .children(self.picker.clone())
    }
}
