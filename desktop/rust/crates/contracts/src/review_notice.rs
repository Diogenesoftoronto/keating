//! The mark on a tutor's reply that did not pass the full review of its draft.
//! The Rust version of `web/src/keating/judgement/review-notice.ts`.

use std::borrow::Cow;

use crate::text::trim;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Notice {
    /// The reply is shown, but nobody checked all of it.
    Unverified,
    /// The reply was held back; the text says why.
    Withheld,
}

const UNVERIFIED: &str = "<!--keating:review=unverified-->";
const WITHHELD: &str = "<!--keating:review=withheld-->";

/// The mark at the start of a text, and what follows it.
fn at_start(text: &str) -> Option<(Notice, &str)> {
    let (notice, rest) = match (text.strip_prefix(UNVERIFIED), text.strip_prefix(WITHHELD)) {
        (Some(rest), _) => (Notice::Unverified, rest),
        (_, Some(rest)) => (Notice::Withheld, rest),
        _ => return None,
    };
    Some((notice, rest.strip_prefix('\n').unwrap_or(rest)))
}

/// Takes out the mark that stands where the unreviewed part of a reply begins.
fn without_continuation(text: &str) -> Option<String> {
    let (before, after) = text.split_once(&format!("\n{UNVERIFIED}"))?;
    Some(format!("{before}\n{}", after.strip_prefix('\n').unwrap_or(after)))
}

/// The mark of a reply and its text without it. Nothing when the reply has none.
pub fn parse(text: &str) -> Option<(Notice, Cow<'_, str>)> {
    at_start(text)
        .map(|(notice, rest)| (notice, Cow::Borrowed(rest)))
        .or_else(|| Some((Notice::Unverified, Cow::Owned(without_continuation(text)?))))
}

/// The text without its marks, for a model, a title or a search.
pub fn strip(text: &str) -> Cow<'_, str> {
    let rest = at_start(text).map_or(text, |(_, rest)| rest);
    without_continuation(rest).map_or(Cow::Borrowed(rest), Cow::Owned)
}

/// Why a reply was held back, for the learner: the first paragraph of the saved
/// explanation, without the names of the checks.
pub fn withheld_summary(text: &str) -> String {
    let mut paragraphs = text.split("\n\n").map(trim);
    let first = paragraphs.find(|part| !part.is_empty() && !part.starts_with("Failure:")).unwrap_or_default();
    let Some((before, after)) = first.split_once("Blocking checks:") else { return first.to_owned() };
    let after = after.split_once('.').map_or("", |(_, rest)| rest);
    trim(&format!("{}{after}", before.trim_end_matches(crate::text::is_space))).to_owned()
}
