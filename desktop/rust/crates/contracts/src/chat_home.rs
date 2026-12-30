//! Conversations about a paper, a repository or a course. Each stands on the page that
//! shows the paper or the code, with tools that the ordinary chat does not
//! have, so the list of conversations leads back to that page. The Rust version
//! of `web/src/keating/chat-home.ts`.

use serde::Serialize;
use serde_json::Value;
use url::Url;

const HERE: &str = "https://here.invalid";

/// The page beside which a conversation stands, and what to call it in the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Home {
    name: String,
    page: String,
}

impl Home {
    /// `page` is the path that the web app has for it: `/code/someone/jotter`,
    /// `/papers/arxiv/2201.11903` or `/paper/read`. Nothing for any other
    /// address: a conversation can come from a file that says anything.
    ///
    /// `/courses/…` leads to a course in this app only. The web app opens such a conversation on its own.
    pub fn new(name: &str, page: &str) -> Option<Self> {
        let here = Url::parse(HERE).ok()?;
        let page = here.join(page).ok()?;
        let path = page.path();
        let has_more_than = |start| path.strip_prefix(start).is_some_and(|rest| !rest.is_empty());
        let is_home = path == "/paper/read" || ["/code/", "/papers/", "/courses/"].into_iter().any(has_more_than);
        (is_home && page.origin() == here.origin()).then(|| Self { name: name.to_owned(), page: path.to_owned() })
    }

    pub(crate) fn read(saved: &Value) -> Option<Self> {
        Self::new(saved["name"].as_str().unwrap_or_default(), saved["page"].as_str()?)
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// The path, with everything escaped that an address escapes.
    pub fn page(&self) -> &str {
        &self.page
    }
}
