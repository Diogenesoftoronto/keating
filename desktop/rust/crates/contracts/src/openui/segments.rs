//! Splits a reply into Markdown and the blocks that hold activities. The Rust
//! version of `web/src/keating/openui/segments.ts`.

use serde::{Deserialize, Serialize};

use crate::{number::MAX_SAFE, text};

/// How long an activity and the learner's work in it are kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Retention {
    /// Until the lesson is closed.
    #[default]
    Ephemeral,
    Resumable,
    Workspace,
}

/// Where a reply stands. Activities get their names from it, and saved answers
/// are found under those names, so it has to be what the web app uses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    pub session: String,
    pub message: String,
}

impl Scope {
    /// The tutor's reply at this place in the list of all messages of a session.
    /// `timestamp` is the one saved with the message, in milliseconds.
    pub fn reply(session: impl Into<String>, index: usize, timestamp: Option<i64>) -> Self {
        let timestamp = timestamp.map_or_else(String::new, |timestamp| timestamp.to_string());
        Self { session: session.into(), message: format!("assistant-{index}-{timestamp}") }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment<'a> {
    Text(&'a str),
    Block(Block<'a>),
}

/// An activity as the tutor wrote it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block<'a> {
    pub header: Header,
    pub form: Form,
    /// What stands between the two fences, or what of it has arrived.
    pub source: &'a str,
    pub is_closed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Form {
    /// A program in the lesson language.
    Program,
    /// A document as JSON.
    Json,
}

/// What the line that opens a block says about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    pub id: String,
    /// The names that earlier versions of Keating gave to the same block. Saved
    /// work can still be found under them.
    pub legacy_ids: Vec<String>,
    pub retention: Retention,
    pub revision: u64,
}

const FENCE: &str = "```";
const PROGRAM_LABELS: [&str; 2] = ["openui", "openui-lang"];
const JSON_LABELS: [&str; 3] = ["keating-ui", "ui-document", "openui-json"];

pub fn split<'a>(reply: &'a str, scope: &Scope) -> Vec<Segment<'a>> {
    let mut segments = Vec::new();
    let mut rest = reply;
    // Where `rest` begins, in the units of JavaScript.
    let mut place = 0;
    while let Some(opening) = opening(rest) {
        let (before, body) = (&rest[..opening.start], &rest[opening.body..]);
        if !before.is_empty() {
            segments.push(Segment::Text(before));
        }
        let closing = closing(body);
        let source = &body[..closing.map_or(body.len(), |(end, _)| end)];
        let is_program = PROGRAM_LABELS.contains(&opening.label) && !text::trim(source).starts_with('{');
        segments.push(Segment::Block(Block {
            header: Header::read(opening.header, place + text::length(before), scope),
            form: if is_program { Form::Program } else { Form::Json },
            source,
            is_closed: closing.is_some(),
        }));
        let (done, left) = rest.split_at(opening.body + closing.map_or(body.len(), |(_, after)| after));
        place += text::length(done);
        rest = left;
    }
    if !rest.is_empty() || segments.is_empty() {
        segments.push(Segment::Text(rest));
    }
    segments
}

/// A reply without its activities, to copy or to read aloud.
pub fn prose(reply: &str) -> String {
    let nowhere = Scope { session: String::new(), message: String::new() };
    let texts = split(reply, &nowhere).into_iter().filter_map(|segment| match segment {
        Segment::Text(text) => Some(text),
        Segment::Block(_) => None,
    });
    text::trim(&texts.collect::<String>()).to_owned()
}

struct Opening<'a> {
    start: usize,
    label: &'static str,
    header: &'a str,
    /// Where the line after it begins.
    body: usize,
}

/// The first complete line that opens a block. It may begin in the middle of another line.
fn opening(text: &str) -> Option<Opening<'_>> {
    let mut from = 0;
    while let Some(start) = text[from..].find(FENCE).map(|offset| from + offset) {
        // Of a longer row of backticks, the last three belong to the label.
        let after = text[start..].find(|letter| letter != '`').map_or(text.len(), |offset| start + offset);
        let named = PROGRAM_LABELS.into_iter().chain(JSON_LABELS).find_map(|label| {
            let line = text[after..].strip_prefix(label)?;
            let line = &line[..line.find('\n')?];
            let body = after + label.len() + line.len() + 1;
            let line = line.strip_suffix('\r').unwrap_or(line);
            let header = line.trim_start_matches([' ', '\t']);
            let is_apart = line.is_empty() || header.len() < line.len();
            (is_apart && !header.contains('\r')).then(|| Opening { start: after - FENCE.len(), label, header, body })
        });
        if named.is_some() {
            return named;
        }
        from = after;
    }
    None
}

/// Where a block ends, and where the text after it begins. A fence inside a
/// quoted text of the program does not end it.
fn closing(body: &str) -> Option<(usize, usize)> {
    let bytes = body.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'"' {
            at = after_quote(bytes, at);
            continue;
        }
        if (at == 0 || bytes[at - 1] == b'\n')
            && let Some(length) = closing_line(&body[at..])
        {
            return Some((at.saturating_sub(1), at + length));
        }
        at += 1;
    }
    None
}

fn after_quote(bytes: &[u8], start: usize) -> usize {
    let mut at = start + 1;
    while at < bytes.len() {
        match bytes[at] {
            b'\\' => at += 2,
            b'"' => return at + 1,
            _ => at += 1,
        }
    }
    bytes.len()
}

/// The length of a closing fence at the start of this text, with the end of its line.
fn closing_line(text: &str) -> Option<usize> {
    let fence = text.trim_start_matches(' ');
    let after = fence.trim_start_matches('`');
    if text.len() - fence.len() > 3 || fence.len() - after.len() < FENCE.len() {
        return None;
    }
    let end = after.trim_start_matches([' ', '\t']);
    let left = end.strip_prefix("\r\n").or_else(|| end.strip_prefix('\n')).or(end.is_empty().then_some(end))?;
    Some(text.len() - left.len())
}

const MAX_ID: usize = 128;

impl Header {
    /// `place` is where the block opens in its reply, in the units of JavaScript.
    fn read(line: &str, place: usize, scope: &Scope) -> Self {
        let entry = |name: &str| {
            let entries = text::words(line).filter_map(|word| word.split_once('='));
            entries.filter(|(found, _)| *found == name).last().map(|(_, value)| value)
        };
        let whole = format!("{}:{}", scope.session, scope.message);
        let named = |place: &str, id: &str| text::cut(&format!("openui-{}-{id}", text::hash(place)), MAX_ID).to_owned();
        let unnamed = |scope: &str| format!("openui-{}", text::hash(&format!("{scope}:{line}:{place}")));
        let (id, mut legacy_ids) = match entry("id").filter(|id| is_id(id)) {
            Some(id) => (
                named(&format!("{whole}:{place}"), id),
                vec![named(&format!("{}:{place}", scope.message), id), named(&scope.message, id)],
            ),
            None => (unnamed(&whole), vec![unnamed(&scope.message)]),
        };
        legacy_ids.dedup();
        legacy_ids.retain(|legacy| *legacy != id);
        Self {
            id,
            legacy_ids,
            retention: match entry("lifecycle") {
                Some("resumable") => Retention::Resumable,
                Some("workspace") => Retention::Workspace,
                _ => Retention::Ephemeral,
            },
            revision: entry("revision").and_then(revision).unwrap_or(0),
        }
    }
}

/// Letters, digits, dots, underscores and hyphens; the first is a letter or a digit.
pub fn is_id(text: &str) -> bool {
    text.len() <= MAX_ID
        && text.starts_with(|first: char| first.is_ascii_alphanumeric())
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn revision(text: &str) -> Option<u64> {
    let is_plain = text.bytes().all(|byte| byte.is_ascii_digit());
    text.parse().ok().filter(|revision| is_plain && *revision <= MAX_SAFE)
}
