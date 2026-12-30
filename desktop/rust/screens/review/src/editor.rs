//! A sheet for one card: its two sides, its tags, and how it will look.
//! A picture stands in the card's text itself. Here the text only names it.

use std::{fs::File, io::Read as _, path::Path};

use base64::Engine as _;
use gpui::{
    AppContext as _, Context, Entity, EventEmitter, Focusable as _, IntoElement, KeyDownEvent, Render, Role,
    SharedString, WeakEntity, Window,
    component::input::{InputEvent, InputState, TextareaState},
    div,
    prelude::*,
};
use keating_contracts::learning::cards::{Card, Sides};
use keating_core::failure::{Failure, Result, told};
use keating_frame::{ActiveKeating as _, files, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, confirm, hint, named, rem, sheet, text_area, text_field, warning,
};

use crate::{
    card_text::{Side, card_text, plain},
    desk::Desk,
    edits,
};

/// A picture is saved with its deck, and every review writes the deck again.
const MAX_PICTURE_BYTES: u64 = 512 * 1024;

pub struct Closed;

pub struct Editor {
    desk: Entity<Desk>,
    deck: String,
    /// The card as it was. Nothing for a new one.
    card: Option<Card>,
    front: Entity<TextareaState>,
    back: Entity<TextareaState>,
    tags: Entity<InputState>,
    /// What stands behind `picture-1`, `picture-2` and so on.
    pictures: Vec<String>,
    /// What the fields said when they were last saved.
    saved: [String; 3],
    problem: Option<SharedString>,
    is_saving: bool,
    is_leaving: bool,
    has_keyboard: bool,
}

impl EventEmitter<Closed> for Editor {}

impl Editor {
    pub fn new(
        desk: Entity<Desk>,
        deck: String,
        card: Option<Card>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pictures = Vec::new();
        let [front, back] = [Side::Front, Side::Back].map(|side| {
            let text = card.as_ref().map_or("", |card| side.text(card));
            fold(text, &mut pictures)
        });
        let tags = card.as_ref().and_then(|card| card.tags.as_ref()).map(|tags| tags.join(", ")).unwrap_or_default();
        let saved = [front.clone(), back.clone(), tags.clone()];
        let area = |text: String, ask: &'static str, window: &mut Window, cx: &mut Context<Self>| {
            cx.new(|cx| TextareaState::new(window, cx).auto_grow(3, 10).placeholder(ask).default_value(text))
        };
        let front = area(front, "What the card asks", window, cx);
        let back = area(back, "What you want to recall", window, cx);
        let tags = cx.new(|cx| InputState::new(window, cx).default_value(tags));
        for field in [&front, &back] {
            cx.subscribe(field, Self::changed).detach();
        }
        let is_leaving = false;
        Self {
            desk,
            deck,
            card,
            front,
            back,
            tags,
            pictures,
            saved,
            problem: None,
            is_saving: false,
            is_leaving,
            has_keyboard: false,
        }
    }

    fn changed(&mut self, _: Entity<TextareaState>, event: &InputEvent, cx: &mut Context<Self>) {
        if matches!(event, InputEvent::Change) {
            self.problem = None;
            cx.notify();
        }
    }

    fn written(&self, cx: &Context<Self>) -> [String; 3] {
        [
            self.front.read(cx).value().to_string(),
            self.back.read(cx).value().to_string(),
            self.tags.read(cx).value().to_string(),
        ]
    }

    fn sides(&self, cx: &Context<Self>) -> Sides {
        let [front, back, tags] = self.written(cx);
        let tags = tags.split(',').map(|tag| tag.split_whitespace().collect::<Vec<_>>().join("-"));
        let mut kept: Vec<String> = Vec::new();
        for tag in tags.filter(|tag| !tag.is_empty()) {
            if !kept.contains(&tag) {
                kept.push(tag);
            }
        }
        Sides {
            front: unfold(front.trim(), &self.pictures),
            back: unfold(back.trim(), &self.pictures),
            tags: Some(kept).filter(|tags| !tags.is_empty()),
        }
    }

    fn close(&mut self, cx: &mut Context<Self>) {
        if self.written(cx) == self.saved {
            cx.emit(Closed);
        } else {
            self.is_leaving = true;
            cx.notify();
        }
    }

    /// Saves the card. After `another`, the sheet is empty for the next one.
    fn save(&mut self, another: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_saving {
            return;
        }
        let sides = self.sides(cx);
        let missing = [(&sides.front, "front"), (&sides.back, "back")].into_iter().find(|(text, _)| text.is_empty());
        if let Some((_, side)) = missing {
            self.problem = Some(format!("The {side} of this card is empty. Write something on it, then save.").into());
            cx.notify();
            return;
        }
        let (store, deck) = (cx.keating().store.clone(), self.deck.clone());
        let card = self.card.as_ref().map(|card| card.id.clone());
        let is_new = card.is_none();
        let saving = work(async move { edits::save_card(&store.learning().at_once(), &deck, card, sides).await }, cx);
        self.is_saving = true;
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update_in(cx, |editor, window, cx| {
                editor.is_saving = false;
                match saved {
                    Ok(()) => {
                        let words = if is_new { "Card added. It is due now." } else { "Card saved." };
                        editor.desk.update(cx, |desk, cx| desk.say(words, cx));
                        if another {
                            editor.start_another(window, cx);
                        } else {
                            cx.emit(Closed);
                        }
                    }
                    Err(failure) => {
                        editor.problem =
                            Some(sentence(failure, "This card was not saved. Try again; your words are still here."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// The next card. It keeps the tags, because cards are written about one thing at a time.
    fn start_another(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        for field in [&self.front, &self.back] {
            field.update(cx, |field, cx| field.set_value("", window, cx));
        }
        self.pictures.clear();
        self.saved = [String::new(), String::new(), self.tags.read(cx).value().to_string()];
        window.focus(&self.front.focus_handle(cx), cx);
    }

    fn add_picture(&mut self, side: Side, window: &mut Window, cx: &mut Context<Self>) {
        let asking = files::choose_file("Add picture", cx);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let result = match asking.await {
                Ok(Some(path)) => {
                    let reading = cx.background_executor().spawn(async move { read_picture(&path) });
                    reading.await
                }
                Ok(None) => return,
                Err(failure) => Err(failure),
            };
            this.update_in(cx, |editor, window, cx| {
                match result {
                    Ok((name, picture)) => {
                        editor.pictures.push(picture);
                        let field = if side == Side::Front { &editor.front } else { &editor.back };
                        let text = field.read(cx).value().trim_end().to_owned();
                        let gap = if text.is_empty() { "" } else { "\n\n" };
                        let text = format!("{text}{gap}![{name}](picture-{})", editor.pictures.len());
                        field.clone().update(cx, |field, cx| field.set_value(text, window, cx));
                    }
                    Err(failure) => {
                        editor.problem = Some(sentence(failure, "This picture could not be read. Try another file."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn side(&self, side: Side, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let (label, field) = match side {
            Side::Front => ("Front", &self.front),
            Side::Back => ("Back", &self.back),
        };
        // Cards from Anki are plain text, and a picture would stand there as words.
        let is_plain = self.card.as_ref().is_some_and(Card::is_plain_text);
        let add = (!is_plain).then(|| {
            button(
                SharedString::from(format!("picture {label}")),
                format!("Add a picture to the {}", label.to_lowercase()),
            )
            .ghost()
            .small()
            .glyph(Glyph::Image)
            .on_click(cx.listener(move |editor, _, window, cx| editor.add_picture(side, window, cx)))
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.15))
            .child(div().w_full().child(text_area(label, field)))
            .children(add)
    }

    /// The card as it will stand in a round.
    fn preview(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let mut shown = self.card.clone().unwrap_or_else(|| Card::new("new", self.sides(cx), 0));
        let sides = self.sides(cx);
        (shown.front, shown.back) = (sides.front, sides.back);
        let face = |side: Side, label: &'static str| {
            let text = side.text(&shown);
            let words = if text.is_empty() { "Nothing yet".to_owned() } else { plain(text) };
            named(label, Role::Article, format!("{label}: {words}"))
                .flex()
                .flex_col()
                .gap(rem(0.2))
                .p(rem(0.5))
                .child(div().mono(0.4808, cx).text_color(of.ink_faint).child(label))
                .child(card_text(&shown, side, 0.7212, cx))
        };
        div()
            .flex()
            .flex_col()
            .framed(of.line)
            .bg(of.paper)
            .child(face(Side::Front, "Front in a round"))
            .child(div().border_t_1().border_color(of.line).child(face(Side::Back, "Answer in a round")))
    }
}

impl Render for Editor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.has_keyboard {
            // The sheet takes the keyboard while it is drawn for the first time.
            self.has_keyboard = true;
            let front = self.front.focus_handle(cx);
            window.defer(cx, move |window, cx| window.focus(&front, cx));
        }
        let view = cx.weak_entity();
        if self.is_leaving {
            let question = "What you wrote on this card has not been saved.";
            return confirm("leave-card", "Leave without saving?", question, "Leave", move |is_sure, _, cx| {
                view.update(cx, |editor, cx| {
                    editor.is_leaving = false;
                    if is_sure {
                        cx.emit(Closed);
                    }
                    cx.notify();
                })
                .ok();
            });
        }
        let is_plain = self.card.as_ref().is_some_and(Card::is_plain_text);
        let about = if is_plain {
            "This card came as plain text, and only its formulas between \\( and \\) are typeset."
        } else {
            "Markdown, code between backticks, and formulas between \\( and \\) or \\[ and \\]."
        };
        let body = div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .capture_key_down(cx.listener(|editor, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "enter" && event.keystroke.modifiers.secondary(cx) {
                    cx.stop_propagation();
                    editor.save(false, window, cx);
                }
            }))
            .children(self.problem.clone().map(|problem| warning(problem, cx)))
            .child(self.side(Side::Front, cx))
            .child(self.side(Side::Back, cx))
            .child(hint(about, cx))
            .child(text_field("Tags", &self.tags).hint("Words with a comma between them."))
            .child(self.preview(cx));
        let title = if self.card.is_some() { "Edit card" } else { "New card" };
        sheet("card-editor", title, move |_, cx| {
            view.update(cx, |editor, cx| editor.close(cx)).ok();
        })
        .right()
        .width(25.0)
        .child(body)
        .footer(button("cancel", "Cancel").on_click(cx.listener(|editor, _, _, cx| editor.close(cx))))
        .map(|sheet| match self.card {
            Some(_) => sheet,
            None => sheet.footer(
                button("save-another", "Save and add another")
                    .disabled(self.is_saving)
                    .on_click(cx.listener(|editor, _, window, cx| editor.save(true, window, cx))),
            ),
        })
        .footer(
            button("save", "Save card")
                .primary()
                .disabled(self.is_saving)
                .on_click(cx.listener(|editor, _, window, cx| editor.save(false, window, cx))),
        )
    }
}

/// Takes the pictures out of a text and leaves their names there.
fn fold(text: &str, pictures: &mut Vec<String>) -> String {
    let mut folded = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("](data:image/") {
        let address = &rest[start + 2..];
        let Some(end) = address.find(')') else { break };
        pictures.push(address[..end].to_owned());
        folded.push_str(&rest[..start]);
        folded.push_str(&format!("](picture-{})", pictures.len()));
        rest = &address[end + 1..];
    }
    folded + rest
}

/// Puts the pictures back where their names are.
fn unfold(text: &str, pictures: &[String]) -> String {
    let mut full = text.to_owned();
    for (index, picture) in pictures.iter().enumerate() {
        full = full.replace(&format!("](picture-{})", index + 1), &format!("]({picture})"));
    }
    full
}

/// A picture as an address that holds it, and what to call it.
fn read_picture(path: &Path) -> Result<(String, String)> {
    let file = File::open(path).map_err(|error| Failure::file(&error))?;
    let mut bytes = Vec::new();
    file.take(MAX_PICTURE_BYTES + 1).read_to_end(&mut bytes).map_err(|error| Failure::file(&error))?;
    if bytes.len() as u64 > MAX_PICTURE_BYTES {
        return Err(told("This picture is larger than 512 KB. Make it smaller, then add it again."));
    }
    let kind = match bytes.as_slice() {
        [0x89, b'P', b'N', b'G', ..] => "png",
        [0xff, 0xd8, 0xff, ..] => "jpeg",
        [b'G', b'I', b'F', b'8', ..] => "gif",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp",
        _ => {
            return Err(told(
                "Keating shows PNG, JPEG, GIF and WebP pictures. Save this one as a PNG, then add it again.",
            ));
        }
    };
    let name = path.file_stem().unwrap_or_default().to_string_lossy().replace(['[', ']', '\n', '_'], " ");
    Ok((name.trim().to_owned(), format!("data:image/{kind};base64,{}", base64::prelude::BASE64_STANDARD.encode(bytes))))
}

#[cfg(test)]
mod tests {
    use super::{fold, unfold};

    #[test]
    fn pictures_leave_a_text_and_come_back() {
        let text = "One ![a](data:image/png;base64,AA==) two ![b](https://x.y/z.png)\n![c](data:image/gif;base64,BB)";
        let mut pictures = Vec::new();
        let folded = fold(text, &mut pictures);
        assert_eq!(folded, "One ![a](picture-1) two ![b](https://x.y/z.png)\n![c](picture-2)");
        assert_eq!(unfold(&folded, &pictures), text);
        assert_eq!(fold("![open](data:image/png;base64,AA", &mut pictures), "![open](data:image/png;base64,AA");
    }
}
