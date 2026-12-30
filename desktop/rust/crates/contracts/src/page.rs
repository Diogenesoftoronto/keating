//! Pages and animations that a tutor writes in HTML. The desktop app draws no HTML. It puts them into a page of its
//! own, `desktop/contract/page`, which locks them in and opens in the learner's browser. What is accepted is decided as
//! in `web/src/keating/interactive-page/tutor-page.ts` and `web/src/components/AnimatedScene.tsx`.

use std::{borrow::Cow, collections::HashMap, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};

use crate::{
    json,
    openui::tags::{Tag, TagKind},
    text::{collapse, cut, hash, length, trim},
    topic,
};

const MOST_KILOBYTES: usize = 512;
const LONGEST_TITLE: usize = 200;
const LONGEST_DESCRIPTION: usize = 2_000;
/// What a page can ask for. The policy of the page has the exact address of each.
const LIBRARIES: [&str; 3] = ["d3", "katex", "three"];

/// Something that the learner's browser shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub title: String,
    /// What it shows, in words. Some animations have none.
    pub about: String,
    /// What the tutor wrote.
    pub html: String,
    pub kind: Kind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    Interactive { id: String, libraries: Vec<String>, purpose: Purpose },
    Animation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    /// The learner tries things out.
    Explore,
    /// The learner works in it, and has something to give to the tutor.
    Exercise,
    Assignment,
}

impl Purpose {
    fn of(name: &Value) -> Self {
        match name.as_str() {
            Some("exercise") => Self::Exercise,
            Some("assignment") => Self::Assignment,
            _ => Self::Explore,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Explore => "explore",
            Self::Exercise => "exercise",
            Self::Assignment => "assignment",
        }
    }
}

/// How the learner likes what they see.
#[derive(Debug, Clone, Copy, Default)]
pub struct Looks {
    pub is_dark: bool,
    /// Nothing moves by itself.
    pub is_still: bool,
}

impl Page {
    /// A page as the tutor hands it in. The error says to the tutor what is wrong.
    pub fn new(given: &Value) -> Result<Self, String> {
        let text = |name: &str| given[name].as_str().unwrap_or_default();
        let title = cut(&collapse(text("title")), LONGEST_TITLE).to_owned();
        if title.is_empty() {
            return Err("interactive_page needs a short `title`.".to_owned());
        }
        let about = cut(trim(text("description")), LONGEST_DESCRIPTION).to_owned();
        if length(&about) < 20 {
            return Err("interactive_page needs a `description`: a plain-text alternative (at least a sentence) saying \
                        what the page shows and teaches. It is shown when the page cannot run and read by screen readers."
                .to_owned());
        }
        let html = text("html").to_owned();
        let mut libraries: Vec<String> = Vec::new();
        for library in names(&given["libraries"]) {
            if !libraries.contains(&library) {
                libraries.push(library);
            }
        }
        if let Some(why) = refusal(&html, &libraries) {
            return Err(format!("interactive_page was not rendered: {why}"));
        }
        let purpose = Purpose::of(&given["purpose"]);
        static SHARE: LazyLock<Regex> = LazyLock::new(|| pattern(r"keating\s*\.\s*share\s*\("));
        if purpose != Purpose::Explore && !SHARE.is_match(&html) {
            return Err(format!(
                "A page with purpose \"{}\" must call keating.share(...) from a learner click, so the learner's result \
                 can reach you.",
                purpose.name()
            ));
        }
        // The same page has the same name, and finds there what the learner did in it.
        let id = format!("page-{}{}", hash(&title), hash(&html));
        Ok(Self { title, about, html, kind: Kind::Interactive { id, libraries, purpose } })
    }

    /// Nothing without a scene.
    pub fn animation(topic: &str, summary: &str, scene: &str) -> Option<Self> {
        let [title, about, html] = [topic, summary, scene].map(str::to_owned);
        (length(trim(scene)) >= 20).then_some(Self { title, about, html, kind: Kind::Animation })
    }

    /// The page in a tag of a lesson.
    pub fn of_tag(tag: &Tag) -> Option<Self> {
        match tag.kind {
            TagKind::Interactive => Self::of_data(&tag.data()?),
            TagKind::Animation => {
                let data = match tag.data()? {
                    Value::String(data) => json::parse(&data).ok()?,
                    data => data,
                };
                let text = |name: &str| data[name].as_str();
                let topic = text("topic").unwrap_or("Animation");
                let summary = text("summary").unwrap_or_default();
                (data["kind"] == "hyperframes").then(|| Self::animation(topic, summary, text("body")?))?
            }
            _ => None,
        }
    }

    fn of_data(data: &Value) -> Option<Self> {
        static ID: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"));
        let id = data["id"].as_str().filter(|id| ID.is_match(id))?.to_owned();
        let text = |name: &str| data[name].as_str().filter(|text| !text.is_empty());
        let title = cut(&collapse(text("title")?), LONGEST_TITLE).to_owned();
        let about = cut(text("description")?, LONGEST_DESCRIPTION).to_owned();
        let mut libraries = names(&data["libraries"]);
        libraries.truncate(8);
        let kind = Kind::Interactive { id, libraries, purpose: Purpose::of(&data["purpose"]) };
        (!title.is_empty()).then_some(Self { title, about, html: text("html")?.to_owned(), kind })
    }

    /// An animation in the learner's records. A film about code lies there too, but it is no page.
    pub fn of_record(record: &Value) -> Option<Self> {
        let text = |field: &str| record[field].as_str().unwrap_or_default();
        let is_film = json::parse(text("manifest")).is_ok_and(|manifest| manifest["kind"] == "code-explainer");
        if is_film { None } else { Self::animation(text("topic"), "", text("scene")) }
    }

    /// As a tag in a lesson has it.
    pub fn data(&self) -> Value {
        let Self { title, about, html, kind } = self;
        match kind {
            Kind::Interactive { id, libraries, purpose } => json!({
                "id": id, "title": title, "description": about, "html": html, "libraries": libraries,
                "purpose": purpose.name(),
            }),
            Kind::Animation => {
                let summary = (!about.is_empty()).then_some(("summary", &**about));
                let fields = [("topic", &**title), ("kind", "hyperframes")].into_iter().chain(summary);
                fields.chain([("body", &**html)]).collect()
            }
        }
    }

    /// What the learner's browser shows, and the policy that locks it in. The document says the policy itself too, so
    /// it stays locked as a file.
    pub fn document(&self, looks: Looks) -> (String, &'static str) {
        static MADE: LazyLock<[&str; 3]> = LazyLock::new(|| {
            let made = include_str!("../../../../contract/page/made.html");
            let (start, rest) = made.split_once("{{policy}}").expect("the page has a place for its policy");
            let (middle, end) = rest.split_once("{{page}}").expect("the page has a place for what the tutor wrote");
            [start, middle, end]
        });
        static POLICIES: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
            let policies = include_str!("../../../../contract/page/policies.json");
            serde_json::from_str(policies).expect("the recorded policies can be read")
        });
        let (name, needs) = match &self.kind {
            Kind::Interactive { libraries, .. } => {
                let known = LIBRARIES.into_iter().filter(|name| libraries.iter().any(|library| library == name));
                ("page", known.collect::<Vec<_>>().join(" "))
            }
            Kind::Animation => ("animation", "animation".to_owned()),
        };
        let policy = POLICIES[&needs].as_str();
        let given = json!({ name: self.data(), "dark": looks.is_dark, "still": looks.is_still });
        // Nothing that the tutor wrote may end the script in which it stands.
        let given = given.to_string().replace('<', r"\u003c");
        let [start, middle, end] = *MADE;
        ([start, policy, middle, &given, end].concat(), policy)
    }

    /// What the document is called as a file.
    pub fn file_name(&self) -> String {
        let kind = if self.kind == Kind::Animation { "animation" } else { "page" };
        let title = topic::slug(&self.title);
        let title = cut(&title, 60).trim_end_matches('-');
        if title.is_empty() { format!("keating-{kind}.html") } else { format!("keating-{kind}-{title}.html") }
    }
}

fn names(list: &Value) -> Vec<String> {
    list.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
}

/// Why a page cannot be shown.
fn refusal(html: &str, libraries: &[String]) -> Option<String> {
    static AROUND: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [r"(?s)<!--.*?-->", r"<!(?i-u:doctype)[^>]*>", r"</?(?i-u:html|head|body)(?-u:\b)[^>]*>"].map(pattern)
    });
    static FORBIDDEN: LazyLock<[(Regex, &str); 2]> = LazyLock::new(|| {
        let refresh = r#"<(?i-u:meta)(?-u:\b)[^>]*(?i-u:http-equiv)\s*=\s*["']?\s*(?i-u:refresh)"#;
        [(pattern(refresh), r#"<meta http-equiv="refresh">"#), (pattern(r"<(?i-u:base)(?-u:\b)"), "<base>")]
    });
    if html.contains('\0') {
        return Some("The page source contains binary data.".to_owned());
    }
    let kilobytes = html.len().div_ceil(1024);
    if kilobytes > MOST_KILOBYTES {
        return Some(format!("The page is {kilobytes} KB; the limit is {MOST_KILOBYTES} KB."));
    }
    let without = |html: Cow<str>, part: &Regex| Cow::Owned(part.replace_all(&html, "").into_owned());
    if trim(&AROUND.iter().fold(html.into(), without)).is_empty() {
        return Some("The page has no content.".to_owned());
    }
    if let Some((_, label)) = FORBIDDEN.iter().find(|(pattern, _)| pattern.is_match(html)) {
        return Some(format!("The page uses {label}, which could navigate the frame away."));
    }
    let unknown = libraries.iter().find(|name| !LIBRARIES.contains(&name.as_str()))?;
    Some(format!("\"{}\" is not an allowed library.", cut(unknown, 40)))
}

fn pattern(pattern: &str) -> Regex {
    Regex::new(pattern).expect("the pattern is right")
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;
    use crate::openui::tags;

    #[test]
    fn a_page_is_accepted_and_read_as_in_the_web_app() {
        hold("tutor-page", |call, args, _| match call {
            "written" => gives(match Page::new(&args.get(0)) {
                Ok(page) => page.data(),
                Err(why) => why.into(),
            }),
            "inTags" => {
                let text = args.get::<String>(0);
                let pages = tags::split(&text).into_iter().filter_map(|part| match part {
                    tags::Part::Tag(tag) => Page::of_tag(&tag),
                    tags::Part::Text(_) => None,
                });
                gives(pages.map(|page| page.data()).collect::<Vec<_>>())
            }
            _ => unreachable!("{call}"),
        });
    }

    const TIDES: &str = "<p>Tides</p></script><!--<script>{{policy}} {{page}}";

    fn tides(more: Value) -> Page {
        let mut given = json!({ "title": "Tides", "description": "Shows how the moon pulls the sea.", "html": TIDES });
        for (name, value) in more.as_object().unwrap() {
            given[name] = value.clone();
        }
        Page::new(&given).unwrap()
    }

    /// What the document gives to its script.
    fn given(document: &str) -> Value {
        let (_, rest) = document.split_once(r#"<script type="application/json" id="page">"#).unwrap();
        serde_json::from_str(rest.split_once("</script>").unwrap().0).unwrap()
    }

    #[test]
    fn the_words_of_a_tutor_stay_in_their_place_and_the_policy_fits_them() {
        let page = tides(json!({ "libraries": ["three", "d3"] }));
        let (document, policy) = page.document(Looks { is_dark: true, is_still: false });
        assert_eq!(given(&document), json!({ "page": page.data(), "dark": true, "still": false }));
        assert_eq!(given(&document)["page"]["html"], TIDES);
        assert!(document.contains(&format!(r#"http-equiv="Content-Security-Policy" content="{policy}">"#)));
        assert!(policy.contains("/d3@") && policy.contains("/three@") && !policy.contains("katex"));
        for rule in ["default-src 'none'", "connect-src 'none'", "frame-src blob:", "form-action 'none'"] {
            assert!(policy.split("; ").any(|part| part == rule), "{rule}");
        }
        assert!(!tides(json!({})).document(Looks::default()).1.contains("https:"));

        let film = Page::animation("Tides", "", TIDES).unwrap();
        let (document, policy) = film.document(Looks { is_dark: false, is_still: true });
        assert_eq!(given(&document), json!({ "animation": film.data(), "dark": false, "still": true }));
        assert_eq!(policy.matches("https:").count(), 1);
    }

    #[test]
    fn a_page_can_be_as_large_as_in_the_web_app() {
        let of = |bytes: usize| {
            Page::new(&json!({ "title": "T", "description": "d".repeat(20), "html": "é".repeat(bytes / 2) }))
        };
        assert!(of(512 * 1024).is_ok());
        let why = "interactive_page was not rendered: The page is 513 KB; the limit is 512 KB.";
        assert_eq!(of(512 * 1024 + 2).unwrap_err(), why);
    }

    #[test]
    fn a_saved_animation_can_be_seen_again() {
        let saved = |kind: &str| {
            json!({
                "topic": "Tides", "scene": TIDES, "storyboard": "# Tides", "renderer": "hyperframes",
                "manifest": json!({ "kind": kind }).to_string(),
            })
        };
        assert_eq!(Page::of_record(&saved("hyperframes")), Page::animation("Tides", "", TIDES));
        assert_eq!(Page::of_record(&saved("code-explainer")), None);
        assert_eq!(Page::of_record(&json!({ "topic": "Tides", "scene": "<p></p>" })), None);
    }

    #[test]
    fn a_file_has_a_short_name() {
        let named = |title: &str| tides(json!({ "title": title })).file_name();
        assert_eq!(named("How /tides/ work?"), "keating-page-how-tides-work.html");
        assert_eq!(named("潮の満ち引き"), "keating-page-潮の満ち引き.html");
        assert_eq!(named("?"), "keating-page.html");
        assert_eq!(named(&"tide ".repeat(40)), format!("keating-page-{}.html", ["tide"; 12].join("-")));
        assert_eq!(Page::animation("Tides", "", TIDES).unwrap().file_name(), "keating-animation-tides.html");
    }
}
