//! Splits a reply into Markdown and the blocks that hold activities. The Rust
//! version of `web/src/keating/openui/segments.ts`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::{
    message::{Message, Role},
    number::MAX_SAFE,
    text,
};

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
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Scope {
    pub session: String,
    pub message: String,
    /// Other names of the message, under which older work can still lie.
    pub former: Vec<String>,
}

impl Scope {
    /// The tutor's reply at this place in the list of all messages of a session.
    /// `timestamp` is the one saved with the message, in milliseconds.
    pub fn reply(session: impl Into<String>, index: usize, timestamp: Option<i64>) -> Self {
        Self { session: session.into(), message: reply_name(index, timestamp), former: Vec::new() }
    }

    /// All replies of a saved conversation by their places in it, with the other names that they have or had in the
    /// web app. There the messages of one turn and its tools are a single row. Until December 2026 its activities
    /// went by the row, which has its name from its place among the rows and from its last message. Now they go by
    /// the first message with an activity.
    pub fn replies(session: &str, messages: &[Message]) -> Vec<(usize, Self)> {
        let mut rows: Vec<Vec<(usize, &Message)>> = Vec::new();
        let mut calls = HashSet::new();
        for (index, message) in messages.iter().enumerate() {
            let is_reply = message.role() == Role::Assistant;
            calls.extend(message.tool_calls().filter(|_| is_reply).map(|call| call.id));
            match rows.last_mut() {
                Some(row) if is_reply && row[0].1.role() == Role::Assistant => row.push((index, message)),
                // A tool's answer stands with its call.
                _ if message.role() == Role::ToolResult && calls.contains(message.answered_call().0) => {}
                _ => rows.push(vec![(index, message)]),
            }
        }
        let rows = rows.iter().enumerate().filter(|(_, row)| row[0].1.role() == Role::Assistant);
        rows.flat_map(|(place, row)| {
            let written_at = row.iter().rev().find_map(|(_, message)| message.timestamp().filter(|at| *at != 0));
            let first = |is_it: fn(&str) -> bool| row.iter().find(|(_, message)| message.texts().any(is_it));
            let first = first(|text| text.contains("openui")).or_else(|| first(|text| !text.is_empty()));
            let first = first.map(|(index, message)| {
                let own = message.get("id").as_str().filter(|id| (1..=200).contains(&text::length(id)));
                own.map_or_else(|| reply_name(*index, message.timestamp()), str::to_owned)
            });
            let row_name = reply_name(place, written_at.or(row[0].1.timestamp()));
            let mut names: Vec<_> = first.into_iter().chain([row_name]).collect();
            names.dedup();
            row.iter().map(move |(index, message)| {
                let mut scope = Self::reply(session, *index, message.timestamp());
                scope.former = names.iter().filter(|name| **name != scope.message).cloned().collect();
                (*index, scope)
            })
        })
        .collect()
    }
}

fn reply_name(index: usize, timestamp: Option<i64>) -> String {
    format!("assistant-{index}-{}", timestamp.map_or_else(String::new, |timestamp| timestamp.to_string()))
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
    let nowhere = Scope::default();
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
        let of_session = |message: &String| format!("{}:{message}", scope.session);
        let named = |place: &str, id: &str| text::cut(&format!("openui-{}-{id}", text::hash(place)), MAX_ID).to_owned();
        let unnamed = |scope: &str| format!("openui-{}", text::hash(&format!("{scope}:{line}:{place}")));
        let given = entry("id").filter(|id| is_id(id));
        let names = |scope: &str| match given {
            Some(id) => vec![named(&format!("{scope}:{place}"), id), named(scope, id)],
            None => vec![unnamed(scope)],
        };
        let id = names(&of_session(&scope.message)).swap_remove(0);
        let former = || scope.former.iter().filter(|name| **name != scope.message);
        let before = former().map(of_session).chain([scope.message.clone()]).chain(former().cloned());
        let mut known = HashSet::from([id.clone()]);
        let legacy_ids = before.flat_map(|scope| names(&scope)).filter(|name| known.insert(name.clone())).collect();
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
