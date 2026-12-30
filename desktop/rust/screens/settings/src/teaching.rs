//! Who the tutor is: Keating Bot, or whom the learner describes.

use std::time::Duration;

use gpui::{
    AnyView, App, Context, Entity, IntoElement, Render, Subscription, Task, WeakEntity, Window,
    base::input::InputEvent, component::input::TextareaState, div, prelude::*,
};
use keating_frame::ActiveKeating as _;
use keating_kit::{button, confirm, hint, rem, text_area};
use keating_tutor::prompt;

use crate::{
    parts::{actions, part, sentence},
    rows::saved_hint,
};

const PAUSE: Duration = Duration::from_millis(700);

struct Teaching {
    persona: Entity<TextareaState>,
    is_resetting: bool,
    /// There is something that is not saved yet.
    is_pending: bool,
    _saving: Option<Task<()>>,
    _typing: Subscription,
}

pub(crate) fn open(window: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|cx| Teaching::new(window, cx)).into()
}

fn is_default(persona: &str) -> bool {
    let persona = persona.trim();
    persona.is_empty() || persona == prompt::PERSONA.trim()
}

impl Teaching {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let described = prompt::persona(cx.keating().store.settings());
        let persona = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(8, 22)
                .placeholder("Describe who the teacher is, their values, and their voice…")
                .default_value(described.trim().to_owned())
        });
        let typing = cx.subscribe(&persona, |page, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                page.is_pending = true;
                page._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
                    cx.background_executor().timer(PAUSE).await;
                    this.update(cx, |page, cx| page.save(cx)).ok();
                }));
                cx.notify();
            }
            InputEvent::Blur => page.save(cx),
            _ => {}
        });
        cx.on_release(|page, cx| page.save(cx)).detach();
        Self { persona, is_resetting: false, is_pending: false, _saving: None, _typing: typing }
    }

    fn save(&mut self, cx: &mut App) {
        if !std::mem::take(&mut self.is_pending) {
            return;
        }
        let persona = self.persona.read(cx).value().trim().to_owned();
        let settings = cx.keating().store.settings();
        // Keating Bot is not saved, so that a learner gets a better one with a new version.
        drop(if is_default(&persona) {
            settings.remove(prompt::PERSONA_NAME)
        } else {
            settings.set_text(prompt::PERSONA_NAME, &persona)
        });
    }
}

impl Render for Teaching {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let persona = self.persona.read(cx).value();
        let persona = persona.trim();
        let is_default = is_default(persona);
        let kind = if is_default { "Default persona" } else { "Custom persona" };
        let count = persona.encode_utf16().count();
        let reset = button("reset-persona", "Reset to Keating Bot").ghost().disabled(is_default);
        let view = cx.weak_entity();
        let resetting = self.is_resetting.then(|| {
            confirm(
                "reset",
                "Reset to Keating Bot?",
                "Replace your custom teacher persona with the default.",
                "Reset persona",
                move |is_sure, window, cx| {
                    view.update(cx, |page, cx| {
                        page.is_resetting = false;
                        if is_sure {
                            page.persona.update(cx, |persona, cx| {
                                persona.set_value(prompt::PERSONA.trim(), window, cx);
                            });
                            page.is_pending = true;
                            page.save(cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        let about = "This is the editable identity and voice of your tutor. It defaults to Keating Bot. The tutor’s \
                     tools and teaching protocol always apply.";
        part("settings-section-persona", "Teacher persona", about, None, cx)
            .child(text_area("Persona", &self.persona))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap(rem(0.4))
                    .child(hint(format!("{count} characters · {kind}"), cx))
                    .child(actions([reset
                        .on_click(cx.listener(|page, _, _, cx| {
                            page.is_resetting = true;
                            cx.notify();
                        }))
                        .into_any_element()])),
            )
            .child(sentence(
                "Changes apply to the current conversation on the next message, and to all new lessons.",
                cx,
            ))
            .child(saved_hint(cx))
            .children(resetting)
    }
}
