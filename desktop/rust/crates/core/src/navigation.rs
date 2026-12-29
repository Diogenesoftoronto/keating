//! Where an address may go: the window, the system browser, or nowhere.

use url::{Position, Url};

/// Keating's website. Its pages open in the system browser, never in the app's window.
const WEBSITE: &str = "https://keating.help";
const WEBSITE_PATHS: [&str; 8] =
    ["/", "/download", "/pricing", "/coming-up", "/blog", "/paper", "/terms", "/privacy"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destination {
    /// The address belongs to the app and stays in its window.
    App,
    /// The address, in the form the system browser gets.
    Browser(String),
    Refuse,
}

/// The app's own origin, as in `http://127.0.0.1:43117`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin(String);

impl Origin {
    pub fn local(port: u16) -> Self {
        Self(format!("http://127.0.0.1:{port}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn holds(&self, url: &Url) -> bool {
        // A blob address has the origin of its maker, but it is no page of the app.
        matches!(url.scheme(), "http" | "https") && url.origin().ascii_serialization() == self.0
    }

    /// Whether the address is a page of the app.
    pub fn is_app(&self, address: &str) -> bool {
        Url::parse(address).is_ok_and(|url| self.holds(&url))
    }

    /// The window itself is asked to leave its page.
    pub fn navigate(&self, address: &str) -> Destination {
        let Ok(url) = Url::parse(address) else { return Destination::Refuse };
        if let Some(page) = self.website(&url) {
            return Destination::Browser(page);
        }
        if self.holds(&url) { Destination::App } else { external(address, &url) }
    }

    /// A page asks for another window. None ever opens.
    pub fn new_window(&self, address: &str) -> Destination {
        let Ok(url) = Url::parse(address) else { return Destination::Refuse };
        match self.website(&url) {
            Some(page) => Destination::Browser(page),
            None => external(address, &url),
        }
    }

    /// The website's own address for a page that the app does not carry.
    fn website(&self, url: &Url) -> Option<String> {
        if !self.holds(url) || has_credentials(url) {
            return None;
        }
        let place = &url[Position::BeforePath..];
        if place.starts_with("//") || place.contains('\\') {
            return None;
        }
        let path = url.path().strip_suffix('/').filter(|path| !path.is_empty()).unwrap_or(url.path());
        if !WEBSITE_PATHS.contains(&path) && !path.starts_with("/blog/") {
            return None;
        }
        let mut page = Url::parse(WEBSITE).expect("the website has an address");
        page.set_path(url.path());
        page.set_query(url.query());
        page.set_fragment(url.fragment());
        Some(page.into())
    }
}

fn has_credentials(url: &Url) -> bool {
    !url.username().is_empty() || url.password().is_some()
}

fn external(address: &str, url: &Url) -> Destination {
    let safe = match url.scheme() {
        "https" => url.host_str().is_some_and(|host| !host.is_empty()) && !has_credentials(url),
        // A line break could add header lines to the letter.
        "mailto" => !url.path().is_empty() && !address.contains(['\r', '\n']),
        _ => false,
    };
    if safe { Destination::Browser(url.to_string()) } else { Destination::Refuse }
}
