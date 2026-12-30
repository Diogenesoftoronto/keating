//! The list of saved conversations: its order, its search and its branches. The
//! Rust version of `web/src/hooks/use-sessions.ts`,
//! `web/src/components/{session-tree,session-library}.ts` and
//! `web/src/hooks/agent/session-restore.ts`.

use std::collections::HashMap;

use crate::{session::SessionSummary, text::words};

/// The conversation that was changed last comes first.
pub fn newest_first(sessions: &mut [SessionSummary]) {
    let key = |session: &SessionSummary| (session.last_modified().to_owned(), session.id().to_owned());
    sessions.sort_by_cached_key(|session| std::cmp::Reverse(key(session)));
}

/// The conversations that the learner can see: those about one thing, or those of the ordinary chat.
fn about<'a>(sessions: &'a [SessionSummary], document_id: Option<&str>) -> impl Iterator<Item = &'a SessionSummary> {
    sessions.iter().filter(move |session| !session.is_hidden() && session.document_id() == document_id)
}

/// The conversation to open first: the last one of the ordinary chat, or about a paper or a repository.
pub fn latest<'a>(sessions: &'a [SessionSummary], document_id: Option<&str>) -> Option<&'a SessionSummary> {
    // `max_by` would take the last of several that are equally new.
    about(sessions, document_id).reduce(
        |best, next| {
            if next.last_modified() > best.last_modified() { next } else { best }
        },
    )
}

/// The conversation that the learner chose in the list, if it is about the same as this page. Otherwise the latest.
pub fn chosen_or_latest<'a>(
    sessions: &'a [SessionSummary],
    document_id: Option<&str>,
    chosen: &str,
) -> Option<&'a SessionSummary> {
    about(sessions, document_id).find(|session| session.id() == chosen).or_else(|| latest(sessions, document_id))
}

/// What the learner looks for: words that must all occur, in any order and case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Query(Vec<String>);

impl Query {
    pub fn new(query: &str) -> Self {
        Self(words(&query.to_lowercase()).map(str::to_owned).collect())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Whether a conversation has every word in its title or its messages.
    /// `text` stands in for what was written when its entry does not say.
    pub fn finds(&self, session: &SessionSummary, text: Option<&str>) -> bool {
        let places = [session.title(), session.preview(), session.search_text().or(text).unwrap_or_default()];
        self.is_empty() || {
            let places = places.map(str::to_lowercase);
            self.0.iter().all(|word| places.iter().any(|place| place.contains(word.as_str())))
        }
    }
}

/// A conversation in the list, below the one it branched off from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Row<'a> {
    pub session: &'a SessionSummary,
    pub depth: usize,
}

/// The conversations as a tree, written as rows from top to bottom. A branch
/// moves up with everything it hangs together with; within it the newest
/// branch comes first and the order never jumps.
pub fn tree<'a>(sessions: &'a [SessionSummary], is_collapsed: impl Fn(&str) -> bool) -> Vec<Row<'a>> {
    let known: HashMap<_, _> = sessions.iter().map(|session| (session.id(), session)).collect();
    // The same id twice is one conversation; the later entry counts.
    let is_counted = |session: &&SessionSummary| std::ptr::eq(known[session.id()], *session);
    let parent = |session: &'a SessionSummary| {
        session.parent().filter(|parent| *parent != session.id()).and_then(|parent| known.get(parent)).copied()
    };
    let mut roots = Vec::new();
    let mut children: HashMap<&str, Vec<&SessionSummary>> = HashMap::new();
    for session in sessions.iter().filter(is_counted) {
        match parent(session) {
            Some(parent) => children.entry(parent.id()).or_default().push(session),
            None => roots.push(session),
        }
    }
    for branches in children.values_mut() {
        branches.sort_by(|left, right| (right.created_at(), right.id()).cmp(&(left.created_at(), left.id())));
    }
    let family = |root: &'a SessionSummary| {
        let mut rows = vec![Row { session: root, depth: 0 }];
        let mut next = 0;
        while let Some(row) = rows.get(next).copied() {
            next += 1;
            let branches = children.get(row.session.id()).into_iter().flatten();
            rows.splice(next..next, branches.map(|session| Row { session, depth: row.depth + 1 }));
        }
        rows
    };
    let mut families: Vec<_> = roots.into_iter().map(family).collect();
    families.sort_by_cached_key(|rows| {
        std::cmp::Reverse(rows.iter().map(|row| row.session.last_modified().to_owned()).max())
    });
    // A closed row hides everything that is deeper, until the next one that is not.
    let mut closed = None;
    let mut rows = families.concat();
    rows.retain(|row| {
        let is_visible = closed.is_none_or(|depth| row.depth <= depth);
        if is_visible {
            closed = is_collapsed(row.session.id()).then_some(row.depth);
        }
        is_visible
    });
    rows
}

/// Only the rows that were found, each below the conversations it branched off from.
pub fn found<'a>(rows: &[Row<'a>], is_found: impl Fn(&SessionSummary) -> bool) -> Vec<Row<'a>> {
    // From the bottom up, the next row that is less deep than a kept one is its parent.
    let mut depth = 0;
    let mut kept: Vec<_> = rows
        .iter()
        .rev()
        .filter(|row| {
            let is_kept = row.depth < depth || is_found(row.session);
            if is_kept {
                depth = row.depth;
            }
            is_kept
        })
        .copied()
        .collect();
    kept.reverse();
    kept
}
