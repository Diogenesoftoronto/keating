//! What went wrong since the start, for whoever helps a learner. It stays in memory, is also said on the terminal, and
//! leaves this computer only when the learner sends it. What could be a secret is taken out before anything is kept,
//! by the rules of `sanitizeDiagnosticText` in `web/src/lib/diagnostics.ts`. Nothing that a learner or a tutor wrote
//! belongs here.
//!
//! ```
//! keating_core::note!("a file was not copied: {}", "no space");
//! assert_eq!(keating_core::log::entries()[0].sentence, "a file was not copied: no space");
//! ```

use std::{
    collections::VecDeque,
    env, fmt,
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use regex::{Captures, Regex};
use url::Url;

const MOST: usize = 200;
const LONGEST: usize = 1_200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Milliseconds since 1970.
    pub at: i64,
    pub sentence: String,
}

static ENTRIES: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());

fn list() -> MutexGuard<'static, VecDeque<Entry>> {
    ENTRIES.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps a sentence about something that went wrong, in the words of `format!`.
#[macro_export]
macro_rules! note {
    ($($words:tt)*) => { $crate::log::note(format_args!($($words)*)) };
}

pub fn note(sentence: fmt::Arguments) {
    let sentence = without_home(&sanitize(&sentence.to_string()));
    eprintln!("keating: {sentence}");
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64);
    let mut entries = list();
    if entries.len() == MOST {
        entries.pop_front();
    }
    entries.push_back(Entry { at, sentence });
}

/// The last of them, the oldest first.
pub fn entries() -> Vec<Entry> {
    list().iter().cloned().collect()
}

pub fn clear() {
    list().clear();
}

/// The name of the learner's folder is often their own name.
fn without_home(text: &str) -> String {
    let home = env::home_dir().map(|home| home.to_string_lossy().into_owned());
    match home.filter(|home| home.len() > 1) {
        Some(home) => text.replace(&home, "~"),
        None => text.to_owned(),
    }
}

/// An address without what comes after the page, and without a name and a password in it.
fn plain_address(address: &str) -> String {
    match Url::parse(address) {
        Ok(mut url) => {
            // Both only fail for addresses without a host.
            url.set_username("").ok();
            url.set_password(None).ok();
            url.set_query(None);
            url.set_fragment(None);
            url.into()
        }
        Err(_) => {
            static OWNER: LazyLock<Regex> = LazyLock::new(|| pattern(r"//[^/@\s]+@"));
            let page = address.split(['?', '#']).next().unwrap_or_default();
            OWNER.replace(page, "//[redacted]@").into_owned()
        }
    }
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a right pattern")
}

static SECRETS: LazyLock<[(Regex, &str); 5]> = LazyLock::new(|| {
    [
        (pattern(r"(?i)(?-u:\b)Bearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer [redacted]"),
        (pattern(r"(?i)(?-u:\b)(?:sk|pk|rk|sess|key)-[A-Za-z0-9_-]{8,}(?-u:\b)"), "[redacted-key]"),
        (
            pattern(r"(?-u:\b)eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?(?-u:\b)"),
            "[redacted-token]",
        ),
        (
            pattern(concat!(
                r#"(?i)(["']?(?:api[_-]?key|authorization|code|cookie|credential|password|refresh[_-]?token|secret|token)["']?\s*[:=]\s*)"#,
                r#"(?:"[^\s,;&}"']+"|'[^\s,;&}"']+'|[^\s,;&}"']+)"#
            )),
            "${1}[redacted]",
        ),
        (pattern(r"(?i)(?-u:\b)[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}(?-u:\b)"), "[redacted-email]"),
    ]
});

/// Takes out of a text what could be a secret or could name a learner.
pub fn sanitize(text: &str) -> String {
    static ADDRESS: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?i)(?-u:\b)(?:https?|wss?)://[^\s"'<>]+"#));
    let mut text = ADDRESS.replace_all(text, |found: &Captures| plain_address(&found[0])).into_owned();
    for (secret, instead) in &*SECRETS {
        text = secret.replace_all(&text, *instead).into_owned();
    }
    if text.encode_utf16().count() <= LONGEST {
        return text;
    }
    let mut room = LONGEST - 1;
    let fits = |letter: &char| {
        let size = letter.len_utf16();
        let fits = size <= room;
        room = room.saturating_sub(size);
        fits
    };
    text.chars().take_while(fits).chain(['…']).collect()
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;

    #[test]
    fn nothing_secret_is_kept() {
        hold("diagnostic-text", |call, args, _| match call {
            "sanitizeDiagnosticText" => gives(sanitize(&args.get::<String>(0))),
            other => panic!("{other} is not written in Rust"),
        });
    }

    #[test]
    fn a_folder_of_the_learner_has_no_name() {
        let home = env::home_dir().unwrap();
        note(format_args!("{}/work was not read, token=abc", home.display()));
        assert!(entries().iter().any(|entry| entry.sentence == "~/work was not read, token=[redacted]"));
    }
}
