//! Which addresses the app hands to the learner's browser. A link can come from
//! a tutor's answer, a paper or a repository, so only plain web pages and
//! letters pass.

use url::Url;

pub const WEBSITE: &str = "https://keating.help";

/// The address in the form the browser gets, or nothing when it must not open.
pub fn for_browser(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    let has_credentials = !url.username().is_empty() || url.password().is_some();
    let is_safe = match url.scheme() {
        "https" => url.host_str().is_some_and(|host| !host.is_empty()) && !has_credentials,
        // A line break could add header lines to the letter.
        "mailto" => !url.path().is_empty() && !address.contains(['\r', '\n']),
        _ => false,
    };
    is_safe.then(|| url.into())
}
