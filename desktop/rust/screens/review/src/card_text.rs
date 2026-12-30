//! What a card says: Markdown, or plain text, with maths, code and pictures.
//! Cards can come from strangers, so nothing on one is loaded from the network.

use std::borrow::Cow;

use gpui::{App, ImageSource, ParentElement as _, Role, SharedString, SharedUri, Styled as _, base::TextView};
use keating_contracts::learning::cards::Card;
use keating_kit::{Named, named, rem, still_prose};

/// The pictures that stand in the text itself, which is where Keating puts them.
const PICTURES: [&str; 5] =
    ["data:image/png;", "data:image/jpeg;", "data:image/jpg;", "data:image/webp;", "data:image/gif;"];

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Front,
    Back,
}

impl Side {
    pub fn text(self, card: &Card) -> &str {
        match self {
            Self::Front => &card.front,
            Self::Back => &card.back,
        }
    }
}

/// One side of a card. Its links lead nowhere, because the card is one thing to press.
pub fn card_text(card: &Card, side: Side, web: f32, cx: &App) -> TextView {
    let text = side.text(card);
    let text = if card.is_plain_text() { literal(text) } else { Cow::Borrowed(text) };
    let word = if side == Side::Front { "front" } else { "back" };
    let id = SharedString::from(format!("{word} {} {}", card.id, card.updated_at));
    still_prose(id, SharedString::from(text.into_owned()), cx)
        .selectable(false)
        .text_size(rem(web))
        .on_link_click(|_, _, _, _| {})
        .image_source(own_picture)
}

/// Something that the tutor wrote. Its links open in the learner's browser.
pub fn tutor_text(id: SharedString, text: &str, cx: &App) -> Named {
    let words = SharedString::from(text.to_owned());
    let prose = still_prose(SharedString::from(format!("text {id}")), words.clone(), cx)
        .on_link_click(|address, _, _, cx| keating_frame::browse(address, cx))
        .image_source(own_picture);
    named(id, Role::Article, words).child(prose)
}

/// The picture of an address, when it needs no network.
fn own_picture(address: &SharedUri) -> ImageSource {
    if PICTURES.iter().any(|kind| address.starts_with(kind)) {
        return ImageSource::from(address.clone());
    }
    ImageSource::Custom(std::sync::Arc::new(|_, _| {
        Some(Err(gpui::ImageCacheError::Asset("Keating loads no pictures from the network.".into())))
    }))
}

/// Plain text as Markdown: every mark in it stands for itself, and only its maths is typeset.
fn literal(text: &str) -> Cow<'_, str> {
    let mut written = String::with_capacity(text.len() + 8);
    let mut rest = text;
    while !rest.is_empty() {
        let maths = [(r"\(", r"\)"), (r"\[", r"\]")].into_iter().filter_map(|(open, close)| {
            let start = rest.find(open)?;
            let end = rest[start + 2..].find(close).filter(|length| *length > 0)?;
            Some((start, start + 2 + end + 2))
        });
        let (start, end) = maths.min().unwrap_or((rest.len(), rest.len()));
        for letter in rest[..start].chars() {
            if letter.is_ascii_punctuation() {
                written.push('\\');
            }
            // A line of the card stays a line.
            if letter == '\n' {
                written.push('\\');
            }
            written.push(letter);
        }
        written.push_str(&rest[start..end]);
        rest = &rest[end..];
    }
    Cow::Owned(written)
}

/// A side in one line, for a list and for a screen reader: without marks, and a picture by its description.
pub fn plain(text: &str) -> String {
    let mut line = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("![") {
        line.push_str(&rest[..start]);
        let picture = &rest[start + 2..];
        let ends = picture.find("](").and_then(|middle| Some((middle, middle + picture[middle..].find(')')? + 1)));
        let Some((middle, end)) = ends else {
            rest = &rest[start..];
            break;
        };
        line.push_str(&picture[..middle]);
        rest = &picture[end..];
    }
    line.push_str(rest);
    let line = line.replace("```", " ").replace(['`', '*', '#'], "");
    let line = line.replace(r"\(", "").replace(r"\)", "").replace(r"\[", " ").replace(r"\]", " ");
    line.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::{literal, plain};

    #[test]
    fn plain_text_keeps_its_marks_and_its_maths() {
        assert_eq!(literal(r"*a* and \(x^2\)!"), r"\*a\* and \(x^2\)\!");
        assert_eq!(literal(r"\[a\] \("), r"\[a\] \\\(");
        assert_eq!(literal("one\ntwo"), "one\\\ntwo");
    }

    #[test]
    fn a_side_in_one_line() {
        assert_eq!(
            plain("**What** is\n\n`this`? ![A tide](data:image/png;base64,AA==) End"),
            "What is this? A tide End"
        );
        assert_eq!(plain("![broken"), "![broken");
        assert_eq!(plain(r"It is \(d^3\), so"), "It is d^3, so");
    }
}
