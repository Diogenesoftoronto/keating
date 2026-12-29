//! What a learner sees of a saved reply: its text without the marks, links and
//! footers that Keating adds to it. The names of its activities are made from
//! this text, so it has to be, letter for letter, the one that the web app shows.

use std::borrow::Cow;

use crate::{
    review_notice::{self, Notice},
    text,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    /// Says that the reply was not fully checked, or that it was held back.
    pub notice: Option<Notice>,
    pub text: String,
    /// The pages that the provider's own search found for this reply.
    pub sources: Vec<Source>,
    /// Plans, maps and other saved work that belongs to the reply.
    pub artifacts: Vec<Artifact>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Artifact {
    pub kind: String,
    pub id: String,
}

pub fn read(reply: &str) -> Shown {
    let (notice, reply) = match review_notice::parse(reply) {
        Some((notice, rest)) => (Some(notice), rest),
        None => (None, Cow::Borrowed(reply)),
    };
    let (reply, sources) = without_sources(&reply).unwrap_or((&reply, Vec::new()));
    let (text, artifacts) = without_artifacts(reply);
    Shown { notice, text: text::trim(&text).to_owned(), sources, artifacts }
}

const MAX_SOURCES: usize = 8;

/// Takes away the last line, `Sources: [title](<address>) · …`. Only Keating
/// writes it, and it leaves no angle bracket inside a title or an address.
fn without_sources(reply: &str) -> Option<(&str, Vec<Source>)> {
    let (before, footer) = reply.rsplit_once("\n\nSources: ")?;
    let links = text::trim(footer).strip_prefix('[')?.strip_suffix(">)")?;
    let source = |link: &str| {
        let (title, url) = link.split_once("](<")?;
        let is_page = url.starts_with("https://") || url.starts_with("http://");
        is_page.then(|| Source { title: text::trim(title).to_owned(), url: url.to_owned() })
    };
    let sources: Vec<_> = links.split(">) · [").filter_map(source).take(MAX_SOURCES).collect();
    (!sources.is_empty()).then_some((before, sources))
}

const ARTIFACT: &str = "[artifact://";

/// Takes out every `[artifact://plan/the-id]`.
fn without_artifacts(reply: &str) -> (String, Vec<Artifact>) {
    let (mut text, mut artifacts) = (String::with_capacity(reply.len()), Vec::new());
    let mut rest = reply;
    while let Some((before, link)) = rest.split_once(ARTIFACT) {
        text.push_str(before);
        let parts = link.split_once('/').and_then(|(kind, link)| Some((kind, link.split_once(']')?)));
        match parts {
            Some((kind, (id, after))) if !kind.is_empty() && !id.is_empty() => {
                artifacts.push(Artifact { kind: kind.to_owned(), id: id.to_owned() });
                rest = after;
            }
            _ => {
                text.push_str(ARTIFACT);
                rest = link;
            }
        }
    }
    text.push_str(rest);
    (text, artifacts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_out_links_to_saved_work() {
        let shown = read("\n[artifact://plan/p-1]\n\nYour plan. [artifact://lesson-map/m 2] Go on.\n");
        assert_eq!(shown.text, "Your plan.  Go on.");
        let artifact = |kind: &str, id: &str| Artifact { kind: kind.into(), id: id.into() };
        assert_eq!(shown.artifacts, [artifact("plan", "p-1"), artifact("lesson-map", "m 2")]);
        for text in ["[artifact://", "[artifact:///x]", "[artifact://plan/]", "[artifact://plan/p", "[artifact://plan]"]
        {
            assert_eq!((read(text).text.as_str(), read(text).artifacts), (text, vec![]));
        }
    }

    #[test]
    fn takes_away_the_line_with_sources_and_nothing_like_it() {
        let shown = read("A.\n\nSources: [News · BBC](<https://a.example/x?y=(z)>) · [Docs](<http://b.example/>)");
        assert_eq!(shown.text, "A.");
        assert_eq!(shown.sources[0].title, "News · BBC");
        assert_eq!(shown.sources[1].url, "http://b.example/");
        let written = "A.\n\nSources: my own notes, and [a page](https://a.example).";
        assert_eq!((read(written).text.as_str(), read(written).sources), (written, vec![]));
        assert_eq!(read("A.\n\nSources: [x](<file:///etc/passwd>)").sources, []);
    }
}
