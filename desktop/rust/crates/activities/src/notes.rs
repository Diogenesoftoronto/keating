//! Notes that the learner and Keating share. Saved notes read as text, until the learner changes them.

use gpui::{
    AppContext as _, Context, ElementId, Entity, EventEmitter, IntoElement, Render, SharedString, Window,
    base::input::InputEvent,
    component::{
        Sizable as _,
        input::{Textarea, TextareaState},
    },
    div,
    prelude::*,
    relative,
};
use keating_contracts::{
    activity::Deed,
    document::{Node, Notes},
};
use keating_frame::day_or_time;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, icon, rem, words};

use crate::{
    Act, Known, Working, frame,
    parts::{fact, kept, well},
};

pub struct NotesView {
    notes: Notes,
    field: Entity<TextareaState>,
    is_open: bool,
    is_editing: bool,
    /// When they were saved last, in UTC.
    saved_at: Option<String>,
}

impl EventEmitter<Act> for NotesView {}

impl NotesView {
    pub(crate) fn new(notes: Notes, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (value, placeholder) = (notes.value.clone(), notes.placeholder.clone().unwrap_or_default());
        let field =
            cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 16).placeholder(placeholder).default_value(value));
        cx.subscribe(&field, |_, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        let saved_at = saved_at(&notes, known);
        let is_editing = saved_at.is_none() || notes.value.trim().is_empty();
        Self { notes, field, is_open: known.is_open(), is_editing, saved_at }
    }

    fn written(&self, cx: &Context<Self>) -> String {
        self.field.read(cx).value().to_string()
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let (title, value) = (&self.notes.title, self.written(cx));
        let sentence = format!("Updated {title}");
        cx.emit(Act { node: self.notes.id.clone(), deed: Deed::UpdateNotes { value }, sentence });
    }

    fn discard(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let value = self.notes.value.clone();
        self.field.update(cx, |field, cx| field.set_value(value, window, cx));
        cx.notify();
    }
}

fn saved_at(notes: &Notes, known: &Known) -> Option<String> {
    let receipt = known.work.done(&notes.id, |deed| matches!(deed, Deed::UpdateNotes { .. }))?;
    Some(receipt.created_at.clone())
}

impl Working for NotesView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        if let Some(Node::Notes(notes)) = known.work.document.node(&self.notes.id) {
            let saved_at = saved_at(notes, known);
            // Words that the learner wrote since then are not saved, so the field stays open for them.
            if saved_at != self.saved_at && notes.value == self.written(cx) && !notes.value.trim().is_empty() {
                self.is_editing = false;
            }
            (self.notes, self.saved_at) = (notes.clone(), saved_at);
        }
        cx.notify();
    }
}

impl Render for NotesView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_changed = self.written(cx) != self.notes.value;
        let with = div()
            .flex()
            .items_center()
            .gap(rem(0.15))
            .child(div().text_color(of.ink_soft).child(icon(Glyph::People).size(13.0)))
            .child(fact("You and Keating", cx));
        let card = frame(Glyph::Note, "Notes").title(self.notes.title.clone()).tool(with);
        let saved = self.saved_at.as_deref().map(day_or_time);
        if !self.is_editing {
            let saved = saved.unwrap_or_default();
            return card
                .child(words(self.notes.value.clone()).ui(0.6, cx).line_height(relative(1.6)))
                .footer(
                    button("edit notes", "Edit").ghost().small().glyph(Glyph::Pen).disabled(!self.is_open).on_click(
                        cx.listener(|view, _, window, cx| {
                            view.is_editing = true;
                            view.field.update(cx, |field, cx| field.focus(window, cx));
                            cx.notify();
                        }),
                    ),
                )
                .footer(div().flex_1())
                .footer(kept(format!("Saved {saved} · Keating can read these"), cx));
        }
        let label = SharedString::from(format!("Your notes: {}", self.notes.title));
        let discard = is_changed.then(|| {
            button("discard notes", "Discard")
                .ghost()
                .small()
                .glyph(Glyph::X)
                .on_click(cx.listener(|view, _, window, cx| view.discard(window, cx)))
        });
        let stands = match saved {
            _ if is_changed => Some("Draft · not saved".to_owned()),
            Some(saved) => Some(format!("Saved {saved}")),
            None => None,
        };
        card.child(fact("Your notes", cx))
            .child(
                well(cx).id(ElementId::Name(format!("notes {}", self.notes.id).into())).child(
                    Textarea::new(&self.field).appearance(false).xsmall().disabled(!self.is_open).aria_label(label),
                ),
            )
            .footer(discard.map_or_else(|| div().into_any_element(), IntoElement::into_any_element))
            .footer(div().children(stands.map(|stands| fact(stands, cx))))
            .footer(div().flex_1())
            .footer(
                button("save notes", "Save notes")
                    .primary()
                    .small()
                    .glyph(Glyph::Save)
                    .disabled(!self.is_open)
                    .on_click(cx.listener(|view, _, _, cx| view.save(cx))),
            )
    }
}
