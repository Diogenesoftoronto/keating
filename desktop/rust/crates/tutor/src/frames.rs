//! Amazon's event stream: messages that tell how long they are, with headers
//! that name them.

use crate::sse::{Decode, Event};

/// The length of a message, the length of its headers and a checksum stand before the headers.
const START: usize = 12;
/// Another checksum follows the content. Nobody needs them here: the connection already makes sure of what arrives.
const END: usize = 4;
/// Amazon sends no longer ones, so a longer one is something else.
const LONGEST: usize = 24 << 20;

/// A message that says what went wrong becomes an event with the name `error`, and so does one that cannot be read.
#[derive(Default)]
pub struct Decoder {
    bytes: Vec<u8>,
}

impl Decode for Decoder {
    fn feed(&mut self, bytes: &[u8]) -> Vec<Event> {
        self.bytes.extend_from_slice(bytes);
        std::iter::from_fn(|| self.next()).collect()
    }

    fn rest(&mut self) -> Option<Event> {
        let is_cut = !std::mem::take(&mut self.bytes).is_empty();
        is_cut.then(|| error("Network error: the connection closed in the middle of the answer. Try again."))
    }
}

impl Decoder {
    /// The next message that has arrived whole.
    fn next(&mut self) -> Option<Event> {
        let length = number(&self.bytes)?;
        if !(START + END..=LONGEST).contains(&length) {
            self.bytes.clear();
            return Some(unreadable());
        }
        let message: Vec<u8> = (self.bytes.len() >= length).then(|| self.bytes.drain(..length).collect())?;
        Some(read(&message).unwrap_or_else(unreadable))
    }
}

fn error(sentence: &str) -> Event {
    Event { name: "error".into(), data: sentence.into() }
}

fn unreadable() -> Event {
    error("The provider sent something that Keating cannot read. Try again.")
}

fn number(bytes: &[u8]) -> Option<usize> {
    bytes.first_chunk().map(|bytes| u32::from_be_bytes(*bytes) as usize)
}

/// Nothing when the message is not built as it should be.
fn read(message: &[u8]) -> Option<Event> {
    let (headers, content) = message[START..message.len() - END].split_at_checked(number(&message[4..])?)?;
    let headers = texts(headers)?;
    let said = |name: &str| headers.iter().find(|(known, _)| *known == name).map(|(_, text)| *text);
    let name = match said(":message-type")? {
        "event" => said(":event-type")?,
        "exception" => said(":exception-type")?,
        "error" => return said(":error-message").map(error),
        _ => return None,
    };
    Some(Event { name: name.into(), data: String::from_utf8_lossy(content).into_owned() })
}

/// The headers that hold a text, with their names.
fn texts(mut bytes: &[u8]) -> Option<Vec<(&str, &str)>> {
    const TEXT: u8 = 7;
    let mut texts = Vec::new();
    while let Some((length, rest)) = bytes.split_first() {
        let (name, rest) = rest.split_at_checked(usize::from(*length))?;
        let (kind, rest) = rest.split_first()?;
        let (length, rest) = match kind {
            // Yes and no.
            0 | 1 => (0, rest),
            2 => (1, rest),
            3 => (2, rest),
            4 => (4, rest),
            // Long numbers and moments.
            5 | 8 => (8, rest),
            9 => (16, rest),
            6 | &TEXT => rest.split_first_chunk().map(|(length, rest)| (u16::from_be_bytes(*length).into(), rest))?,
            _ => return None,
        };
        let (value, rest) = rest.split_at_checked(length)?;
        if *kind == TEXT {
            texts.push((str::from_utf8(name).ok()?, str::from_utf8(value).ok()?));
        }
        bytes = rest;
    }
    Some(texts)
}

#[cfg(test)]
mod tests {
    use base64::{Engine, engine::general_purpose::STANDARD};

    use super::*;

    /// From Amazon's own library: an event with headers of every kind, an exception and an error.
    const STREAM: &str = "AAAAxgAAAKo1dIjkDTptZXNzYWdlLXR5cGUHAAVldmVudAN5ZXMAAm5vAQRieXRlAgEFc2hvcnQDAAIHaW50ZWdlcgQAAAADBmJp\
        bmFyeQYAAwECAwJhdAgAAAAAAAAAAAJpZAl9GlKpDRxMOopVDDsvbh0qCzpldmVudC10eXBlBwARY29udGVudEJsb2NrRGVsdGEN\
        OmNvbnRlbnQtdHlwZQcAEGFwcGxpY2F0aW9uL2pzb257IsOpIjoi4piVIn2mGFjtAAAAUgAAAEBRLQJSDTptZXNzYWdlLXR5cGUH\
        AAlleGNlcHRpb24POmV4Y2VwdGlvbi10eXBlBwATdGhyb3R0bGluZ0V4Y2VwdGlvbnt9wVIW/wAAAFEAAABBYYpIFA06bWVzc2Fn\
        ZS10eXBlBwAFZXJyb3ILOmVycm9yLWNvZGUHAAFYDjplcnJvci1tZXNzYWdlBwAJSXQgYnJva2UuujIUVQ==";

    fn stream() -> Vec<u8> {
        STANDARD.decode(STREAM).unwrap()
    }

    fn events(pieces: impl Iterator<Item = impl AsRef<[u8]>>) -> Vec<(String, String)> {
        let mut decoder = Decoder::default();
        let mut events: Vec<_> = pieces.flat_map(|piece| decoder.feed(piece.as_ref())).collect();
        events.extend(decoder.rest());
        events.into_iter().map(|event| (event.name, event.data)).collect()
    }

    #[test]
    fn puts_messages_together_wherever_they_are_cut() {
        let stream = stream();
        let expected = [("contentBlockDelta", "{\"é\":\"☕\"}"), ("throttlingException", "{}"), ("error", "It broke.")];
        let expected = expected.map(|(name, data)| (name.to_owned(), data.to_owned()));
        for size in 1..=stream.len() {
            assert_eq!(events(stream.chunks(size)), expected, "in pieces of {size}");
        }
    }

    #[test]
    fn says_so_when_a_message_is_cut_off_or_is_none() {
        let stream = stream();
        let said = |bytes: &[u8]| events([bytes].into_iter()).remove(0);
        for length in 1..190 {
            let (name, sentence) = said(&stream[..length]);
            assert!(name == "error" && sentence.contains("in the middle"), "{length}: {sentence}");
        }
        for page in ["<html>Sign in to this network</html>", "\0\0\0\u{1}", "\0\0\0\u{10}\0\0\0\u{ff}123456789"] {
            let (name, sentence) = said(page.as_bytes());
            assert!(name == "error" && sentence.contains("cannot read"), "{page:?}: {sentence}");
        }
        // Whatever a stranger sends, it ends in events.
        for at in 0..stream.len() {
            for byte in [0, 1, 6, 10, 0x7f, 0xff] {
                let mut broken = stream.clone();
                broken[at] = byte;
                events([broken].into_iter());
            }
        }
    }
}
