//! The tags that older versions of Keating wrote into a reply, and that tools
//! still write into their results: `<keating-goal json="…" />`. The Rust version
//! of `web/src/components/interactive-segments.ts`.

use serde_json::Value;

use crate::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part<'a> {
    Text(&'a str),
    Tag(Tag<'a>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tag<'a> {
    pub kind: TagKind,
    /// As it stands in the tag, quotes included.
    pub payload: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TagKind {
    Quiz,
    Scene,
    Question,
    Goal,
    Image,
    QuizResult,
    QuizGrade,
    Animation,
    CodeExplainer,
    Deck,
    PlanRevision,
    Interactive,
}

/// A name that begins like another stands after it.
const KINDS: [(&str, TagKind); 12] = [
    ("quiz-result", TagKind::QuizResult),
    ("quiz-grade", TagKind::QuizGrade),
    ("quiz", TagKind::Quiz),
    ("scene", TagKind::Scene),
    ("question", TagKind::Question),
    ("goal", TagKind::Goal),
    ("image", TagKind::Image),
    ("animation", TagKind::Animation),
    ("code-explainer", TagKind::CodeExplainer),
    ("deck", TagKind::Deck),
    ("plan-revision", TagKind::PlanRevision),
    ("interactive", TagKind::Interactive),
];

impl Tag<'_> {
    /// The text in the tag.
    pub fn text(&self) -> Option<String> {
        match json::parse(self.payload).ok()? {
            Value::String(text) => Some(text),
            _ => None,
        }
    }

    /// The data in the tag, which is JSON inside a JSON text.
    pub fn data(&self) -> Option<Value> {
        json::parse(&self.text()?).ok()
    }
}

pub fn split(text: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let (mut done, mut from) = (0, 0);
    while let Some(start) = text[from..].find(OPENING).map(|offset| from + offset) {
        let Some((tag, length)) = tag(&text[start..]) else {
            from = start + OPENING.len();
            continue;
        };
        if start > done {
            parts.push(Part::Text(&text[done..start]));
        }
        parts.push(Part::Tag(tag));
        done = start + length;
        from = done;
    }
    if done < text.len() || parts.is_empty() {
        parts.push(Part::Text(&text[done..]));
    }
    parts
}

const OPENING: &str = "<keating-";

/// The tag at the start of this text, and its length.
fn tag(text: &str) -> Option<(Tag<'_>, usize)> {
    let name = text.strip_prefix(OPENING)?;
    let (kind, rest) = KINDS.iter().find_map(|(label, kind)| Some((*kind, name.strip_prefix(label)?)))?;
    let field = rest.trim_start_matches(crate::text::is_space);
    if field.len() == rest.len() {
        return None;
    }
    let value = field.strip_prefix("json=").or_else(|| field.strip_prefix("markdown="))?;
    let (payload, after) = quoted(value).or_else(|| bare(value))?;
    Some((Tag { kind, payload }, text.len() - after.len()))
}

fn end(text: &str) -> Option<&str> {
    text.trim_start_matches(crate::text::is_space).strip_prefix("/>")
}

/// A JSON text. It can hold any letter, `>` too.
fn quoted(value: &str) -> Option<(&str, &str)> {
    let mut letters = value.strip_prefix('"')?.char_indices();
    let close = loop {
        match letters.next()? {
            // A dot in the TypeScript pattern is anything but the end of a line.
            (_, '\\') if matches!(letters.next()?.1, '\n' | '\r' | '\u{2028}' | '\u{2029}') => return None,
            (at, '"') => break at,
            _ => {}
        }
    };
    let (payload, after) = value.split_at(close + 2);
    Some((payload, end(after)?))
}

/// The oldest tags have no quotes and hold no `>`. A space at the end belongs to the payload.
fn bare(value: &str) -> Option<(&str, &str)> {
    let (tag, after) = value.split_once('>')?;
    let payload = tag.strip_suffix('/').filter(|payload| !payload.is_empty())?;
    Some((payload, after))
}
