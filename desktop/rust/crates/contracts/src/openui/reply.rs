//! A reply of the tutor, while it arrives and after that.

use std::sync::Arc;

use super::{
    Block, Form, Header, LocalClock, Problem, Retention, Scope, Segment, Settings, compile, segments, shown,
    shown::Shown,
    tags::{self, TagKind},
};
use crate::{document::Document, json, text};

/// What a learner reads in the place of an activity that is still being written.
pub const ARRIVING: &str = "This activity is still being prepared. You can keep reading the lesson while it finishes.";
/// What a learner reads in the place of an activity that cannot be shown.
pub const NOT_SHOWN: &str = "This activity could not be displayed. Ask Keating to try it again.";

/// Takes the pieces of a reply as they come and keeps its parts up to date. A
/// saved reply is one piece.
///
/// ```
/// use keating_contracts::{document::Node, openui::{Part, Reply, Scope, State}};
///
/// let mut reply = Reply::new(Scope::reply("session", 3, Some(1_787_616_000_000)), "2026-08-25T00:00:00.000Z", |local| local);
/// reply.push("Look:\n```openui id=a\nroot = LearningSurface([b])\nb = Expla");
/// assert!(matches!(&reply.parts()[1], Part::Activity(activity) if activity.state == State::Arriving));
/// reply.push("nation(\"**Tides**\")\n```\nWhat do you see?");
/// reply.finish();
/// let Part::Activity(activity) = &reply.parts()[1] else { panic!() };
/// let State::Ready(document) = &activity.state else { panic!() };
/// assert!(matches!(&document.nodes[0], Node::Markdown(text) if text.markdown == "**Tides**"));
/// ```
#[derive(Debug, Clone)]
pub struct Reply {
    scope: Scope,
    written_at: String,
    local_clock: LocalClock,
    written: String,
    is_finished: bool,
    shown: Shown,
    parts: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Part {
    /// Markdown.
    Text(String),
    /// A card that an older version of Keating wrote into the reply. Its payload is read with `tags::Tag`.
    Tag {
        kind: TagKind,
        payload: String,
    },
    Activity(Activity),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Activity {
    pub header: Header,
    /// Whether it is written in the lesson language, and not as JSON.
    pub is_program: bool,
    /// What the tutor wrote.
    pub source: String,
    pub state: State,
}

#[derive(Debug, Clone, PartialEq)]
pub enum State {
    Arriving,
    Ready(Arc<Document>),
    /// It cannot be shown. The learner reads `NOT_SHOWN`; the reason is for the tutor.
    Failed(Problem),
}

impl Activity {
    /// Whether the learner's work in it is saved. The line that opens the block decides.
    pub fn is_kept(&self) -> bool {
        self.header.retention != Retention::Ephemeral
    }
}

impl Reply {
    /// `written_at` is the time of the message, as `time::format` writes it.
    pub fn new(scope: Scope, written_at: impl Into<String>, local_clock: LocalClock) -> Self {
        Self {
            scope,
            written_at: written_at.into(),
            local_clock,
            written: String::new(),
            is_finished: false,
            shown: shown::read(""),
            parts: Vec::new(),
        }
    }

    pub fn push(&mut self, piece: &str) {
        self.written.push_str(piece);
        self.read();
    }

    /// Says that nothing more will come. An activity without an end is then a failed one.
    pub fn finish(&mut self) {
        self.is_finished = true;
        self.read();
    }

    pub fn parts(&self) -> &[Part] {
        &self.parts
    }

    /// The text of the reply with its notice, its sources and the saved work it names.
    pub fn shown(&self) -> &Shown {
        &self.shown
    }

    /// Every activity that can be shown.
    pub fn documents(&self) -> impl Iterator<Item = &Arc<Document>> {
        self.parts.iter().filter_map(|part| match part {
            Part::Activity(Activity { state: State::Ready(document), .. }) => Some(document),
            _ => None,
        })
    }

    fn read(&mut self) {
        self.shown = shown::read(&self.written);
        let before = std::mem::take(&mut self.parts);
        let mut done = before.into_iter().filter_map(|part| match part {
            Part::Activity(activity) if activity.state != State::Arriving => Some(activity),
            _ => None,
        });
        for segment in segments::split(&self.shown.text, &self.scope) {
            match segment {
                Segment::Text(text) => self.parts.extend(tags::split(text).into_iter().map(|part| match part {
                    tags::Part::Text(text) => Part::Text(text.to_owned()),
                    tags::Part::Tag(tag) => Part::Tag { kind: tag.kind, payload: tag.payload.to_owned() },
                })),
                Segment::Block(block) => {
                    // An activity that was complete before is not made again.
                    let known =
                        done.next().filter(|known| known.header == block.header && known.source == block.source);
                    let activity = known.unwrap_or_else(|| self.activity(&block));
                    self.parts.push(Part::Activity(activity));
                }
            }
        }
    }

    fn activity(&self, block: &Block) -> Activity {
        let made = match block.form {
            _ if !block.is_closed && !self.is_finished => None,
            _ if !block.is_closed => {
                Some(Err(Problem::invalid("The response ended before the OpenUI source fence closed.")))
            }
            Form::Program => Some(compile(
                block.source,
                &Settings {
                    id: &block.header.id,
                    revision: block.header.revision,
                    retention: block.header.retention,
                    written_at: &self.written_at,
                    local_clock: self.local_clock,
                },
            )),
            Form::Json => Some(from_json(block.source, &block.header)),
        };
        let state = match made {
            None => State::Arriving,
            Some(Ok(document)) => State::Ready(document.into()),
            Some(Err(problem)) => State::Failed(problem),
        };
        Activity {
            header: block.header.clone(),
            is_program: block.form == Form::Program,
            source: block.source.to_owned(),
            state,
        }
    }
}

/// Reads a document that the tutor wrote as JSON. Its name and its revision are those of the block.
pub fn from_json(source: &str, header: &Header) -> Result<Document, Problem> {
    let refused = || Problem::invalid("The OpenUI JSON document does not satisfy the learner contract.");
    let mut json =
        json::parse(text::trim(source)).map_err(|_| Problem::invalid("The OpenUI JSON document is not valid JSON."))?;
    Document::read(json.clone()).ok_or_else(refused)?;
    json["id"] = header.id.as_str().into();
    json["revision"] = header.revision.into();
    Document::read(json).ok_or_else(refused)
}
