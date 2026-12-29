//! Lines of a repository that settle an answer. The Rust version of
//! `packages/learner-contracts/src/source-citation.ts`.

use std::fmt;

use serde_json::Value;

use crate::fields::{any_text, record, text, within};
use crate::number::MAX_SAFE;

pub(crate) const MAX: usize = 8;

/// Line numbers begin at one and include the last line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Citation {
    /// From the root of the repository, with forward slashes.
    pub path: String,
    pub start_line: u64,
    pub end_line: u64,
    /// `owner/name`, when the learner is not already reading that repository.
    pub repo: Option<String>,
    /// The commit at which the lines were read.
    pub sha: Option<String>,
    /// Made from the cited lines, so that a file that changed is noticed instead of misquoted.
    pub excerpt_hash: Option<String>,
}

impl Citation {
    pub fn read(value: &Value) -> Option<Self> {
        let line = || within(1, MAX_SAFE);
        let citation = record(value, |fields| {
            Some(Self {
                path: fields.get("path", text(1024))?,
                start_line: fields.get("startLine", line())?,
                end_line: fields.get("endLine", line())?,
                repo: fields.maybe("repo", any_text(141))?,
                sha: fields.maybe("sha", any_text(64))?,
                excerpt_hash: fields.maybe("excerptHash", any_text(128))?,
            })
        })?;
        let is_path = !citation.path.contains(|letter: char| letter.is_ascii_control() || letter == '\\')
            && citation.path.split('/').all(|part| !matches!(part, "" | "." | ".."));
        let is_commit =
            |sha: &String| sha.len() >= 7 && sha.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        let is_hash = |hash: &String| {
            !hash.is_empty() && hash.bytes().all(|byte| byte.is_ascii_alphanumeric() || b":._-".contains(&byte))
        };
        let is_valid = is_path
            && citation.start_line <= citation.end_line
            && citation.repo.as_deref().is_none_or(is_repository)
            && citation.sha.as_ref().is_none_or(is_commit)
            && citation.excerpt_hash.as_ref().is_none_or(is_hash);
        is_valid.then_some(citation)
    }

    /// The cited lines on GitHub, or nothing when the citation names no repository.
    pub fn url(&self) -> Option<String> {
        let repo = self.repo.as_ref()?;
        let path = self.path.split('/').map(encoded).collect::<Vec<_>>().join("/");
        let Self { start_line, end_line, .. } = self;
        let end = if start_line == end_line { String::new() } else { format!("-L{end_line}") };
        let sha = self.sha.as_deref().unwrap_or("HEAD");
        Some(format!("https://github.com/{repo}/blob/{sha}/{path}#L{start_line}{end}"))
    }
}

/// `src/app.ts:12-18`, the form that editors and terminals already know how to open.
impl fmt::Display for Citation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}:{}", self.path, self.start_line)?;
        if self.end_line == self.start_line { Ok(()) } else { write!(formatter, "-{}", self.end_line) }
    }
}

fn is_repository(repo: &str) -> bool {
    let is_name = |name: &str, more: &[u8]| {
        !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || more.contains(&byte))
    };
    repo.split_once('/').is_some_and(|(owner, name)| {
        is_name(owner, b"-") && !owner.starts_with('-') && is_name(name, b"_.-") && !matches!(name, "." | "..")
    })
}

/// `encodeURIComponent`.
pub(crate) fn encoded(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(byte.into());
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}
