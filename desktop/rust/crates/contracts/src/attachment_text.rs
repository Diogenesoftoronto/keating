//! Files that a learner attached, as they stand in the saved text of a message:
//! `<attachment name="…" type="…">…</attachment>`. The Rust version of
//! `shared/attachment-markup.ts` and of the reading half of
//! `web/src/keating/attachment-text.ts`.

use std::{borrow::Cow, ops::Range};

use crate::text::{is_blank, trim};

const OPEN: &str = "<attachment name=\"";
const CLOSE: &str = "</attachment>";

/// How the name, the type and, for `Xml`, the content are written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Encoding {
    Plain,
    Attributes,
    Xml,
}

/// An opening tag and where its content begins, or nothing when the text only looks like one.
struct Tag<'a> {
    name: &'a str,
    kind: &'a str,
    encoding: Encoding,
    end: usize,
}

impl<'a> Tag<'a> {
    /// Reads the tag that starts at `at`, where `OPEN` stands.
    fn read(text: &'a str, at: usize) -> Option<Self> {
        let (name, rest) = text[at + OPEN.len()..].split_once('"')?;
        let (kind, rest) = rest.strip_prefix(" type=\"")?.split_once('"')?;
        let (encoding, rest) = match rest.strip_prefix(" encoding=\"") {
            Some(rest) => match (rest.strip_prefix("xml\""), rest.strip_prefix("attributes\"")) {
                (Some(rest), _) => (Encoding::Xml, rest),
                (_, Some(rest)) => (Encoding::Attributes, rest),
                _ => return None,
            },
            None => (Encoding::Plain, rest),
        };
        Some(Self { name, kind, encoding, end: text.len() - rest.strip_prefix('>')?.len() })
    }
}

/// The next opening tag from `from` on.
fn next_tag(text: &str, from: usize) -> Option<(usize, Tag<'_>)> {
    text[from..].match_indices(OPEN).find_map(|(at, _)| Some((from + at, Tag::read(text, from + at)?)))
}

pub fn decode(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        decoded.push_str(&rest[..at]);
        rest = &rest[at..];
        let entity = [("&amp;", '&'), ("&lt;", '<'), ("&gt;", '>'), ("&quot;", '"')];
        let (entity, letter) = entity.into_iter().find(|(name, _)| rest.starts_with(name)).unwrap_or(("&", '&'));
        decoded.push(letter);
        rest = &rest[entity.len()..];
    }
    decoded.push_str(rest);
    Cow::Owned(decoded)
}

/// The text with the letters that really occur in its files, for a search.
pub fn decode_for_search(text: &str) -> Cow<'_, str> {
    if !text.contains(" encoding=\"") {
        return Cow::Borrowed(text);
    }
    let mut decoded = String::with_capacity(text.len());
    let (mut copied, mut from) = (0, 0);
    while let Some((at, tag)) = next_tag(text, from) {
        from = at + 1;
        // Only a file with an end counts here.
        if tag.encoding == Encoding::Plain {
            continue;
        }
        let Some(length) = text[tag.end..].find(CLOSE) else { break };
        let end = tag.end + length + CLOSE.len();
        let body = &text[tag.end..end];
        decoded.push_str(&text[copied..at]);
        decoded.push_str(&decode(&text[at..tag.end]));
        decoded.push_str(&if tag.encoding == Encoding::Xml { decode(body) } else { Cow::Borrowed(body) });
        (copied, from) = (end, end);
    }
    decoded.push_str(&text[copied..]);
    Cow::Owned(decoded)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachedFile {
    pub name: String,
    /// Its MIME type, as the browser named it.
    pub mime: String,
    /// "PDF", "MD", "File": a word for the learner.
    pub kind: String,
    /// How many pages a PDF has. Zero for other files, and when it does not say.
    pub pages: u64,
    /// What could not be read of it.
    pub warning: Option<String>,
}

impl AttachedFile {
    /// "PDF, 2 pages", "MD".
    pub fn detail(&self) -> String {
        match self.pages {
            0 => self.kind.clone(),
            1 => format!("{}, 1 page", self.kind),
            pages => format!("{}, {pages} pages", self.kind),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment {
    Text(String),
    File(AttachedFile),
}

/// The learner's own words and the files they attached, in order.
pub fn segments(text: &str) -> Vec<Segment> {
    let mut segments = Vec::new();
    if !text.contains("<attachment name=") {
        return vec![Segment::Text(text.to_owned())];
    }
    let words = |text: &str| (!is_blank(text)).then(|| Segment::Text(trim(text).to_owned()));
    let mut from = 0;
    while let Some((at, tag)) = next_tag(text, from) {
        segments.extend(words(&text[from..at]));
        let body = text[tag.end..].split(CLOSE).next().unwrap_or_default();
        segments.push(Segment::File(file(&tag, body)));
        from = (tag.end + body.len() + CLOSE.len()).min(text.len());
    }
    segments.extend(words(&text[from..]));
    segments
}

fn file(tag: &Tag, body: &str) -> AttachedFile {
    let attribute = |text| if tag.encoding == Encoding::Plain { Cow::Borrowed(text) } else { decode(text) };
    let (name, mime) = (attribute(tag.name), attribute(tag.kind));
    let name = if name.is_empty() { "file".to_owned() } else { name.into_owned() };
    let is_pdf = mime == "application/pdf";
    let warnings = || {
        let ends = body.split("<attachment-warning>").skip(1).filter_map(|rest| rest.split_once('<'));
        let whole = ends.filter(|(_, rest)| rest.starts_with("/attachment-warning>"));
        whole.map(|(warning, _)| decode(warning).into_owned()).collect::<Vec<_>>().join(" ")
    };
    let warning = if is_pdf && tag.encoding == Encoding::Xml { warnings() } else { String::new() };
    AttachedFile {
        kind: kind_of(&mime, &name),
        pages: if is_pdf { page_count(body) } else { 0 },
        warning: Some(warning).filter(|warning| !warning.is_empty()),
        mime: mime.into_owned(),
        name,
    }
}

fn kind_of(mime: &str, name: &str) -> String {
    let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_uppercase());
    let is_word =
        |text: &String| (1..=8).contains(&text.len()) && text.bytes().all(|letter| letter.is_ascii_alphanumeric());
    match extension {
        _ if mime == "application/pdf" => "PDF".to_owned(),
        Some(extension) if is_word(&extension) => extension,
        _ => "File".to_owned(),
    }
}

/// A PDF says how long it is, because pages that could not be read are left
/// out of the text. In older messages the pages are counted.
fn page_count(body: &str) -> u64 {
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let stated = body.match_indices("<pdf filename=\"").find_map(|(at, open)| {
        let (_, rest) = body[at + open.len()..].split_once('"')?;
        let rest = rest.strip_prefix(" pages=\"")?;
        let (number, rest) = rest.split_at(digits(rest));
        rest.starts_with("\">").then(|| number.parse().ok()).flatten()
    });
    stated.filter(|pages| *pages > 0).unwrap_or_else(|| {
        let pages = body.split("<page number=\"").skip(1);
        pages.filter(|rest| digits(rest) > 0 && rest[digits(rest)..].starts_with("\">")).count() as u64
    })
}

/// The parts of a message around attached files, and around the files and
/// skills that the terminal wrote into it, as ranges of bytes.
pub fn text_outside(text: &str) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let mut from = 0;
    while let Some((start, end)) = next_insert(text, from) {
        ranges.push(from..start);
        from = end;
    }
    ranges.push(from..text.len());
    ranges.retain(|range| !is_blank(&text[range.clone()]));
    ranges
}

/// Where the next inserted file or skill begins and ends. Without an end it takes the rest of the text.
fn next_insert(text: &str, from: usize) -> Option<(usize, usize)> {
    let closed =
        |start: usize, close: &str| text[start..].find(close).map_or(text.len(), |at| start + at + close.len());
    let file = |at: usize| {
        let rest = text[at..].strip_prefix("<file name=\"")?;
        let content = rest.split_once('"')?.1.strip_prefix('>')?;
        Some(closed(text.len() - content.len(), "</file>"))
    };
    let skill = |at: usize| {
        let rest = text[at..].strip_prefix("<skill name=\"")?;
        let content = rest.split_once('"')?.1.strip_prefix(" location=\"")?.split_once('"')?.1.strip_prefix('>')?;
        Some(closed(text.len() - content.len(), "</skill>"))
    };
    let attachment = |at: usize| text[at..].starts_with(OPEN).then(|| Tag::read(text, at)).flatten();
    text[from..].match_indices('<').map(|(at, _)| from + at).find_map(|at| {
        let end = attachment(at).map(|tag| closed(tag.end, CLOSE)).or_else(|| file(at)).or_else(|| skill(at))?;
        Some((at, end))
    })
}
