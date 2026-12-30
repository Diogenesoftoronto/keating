//! What learners say about themselves, as the tutor reads it. The Rust version
//! of `declaredProfilePromptLines` in
//! `packages/learner-contracts/src/learner-profile-declared.ts`. A field that
//! is wrong counts as not answered.

use keating_contracts::text::{collapse, cut, trim};
use serde_json::Value;

/// A text without blanks around it, no longer than the web app keeps it.
fn text(value: &Value, limit: usize) -> &str {
    cut(trim(value.as_str().unwrap_or_default()), limit)
}

/// Different entries of a list, in their order.
fn list(value: &Value, most: usize) -> Vec<&str> {
    let mut entries: Vec<&str> = Vec::new();
    for entry in value.as_array().into_iter().flatten().map(|entry| text(entry, 60)) {
        if !entry.is_empty() && !entries.iter().any(|known| known.to_lowercase() == entry.to_lowercase()) {
            entries.push(entry);
        }
    }
    entries.truncate(most);
    entries
}

fn one_of<'a>(value: &'a Value, allowed: &[&str]) -> &'a str {
    value.as_str().filter(|value| allowed.contains(value)).unwrap_or_default()
}

fn minutes(value: &Value, most: f64) -> String {
    let minutes = value.as_f64().map_or(0.0, keating_contracts::number::round).min(most);
    match minutes {
        _ if minutes <= 0.0 => String::new(),
        _ if minutes >= 60.0 && minutes % 60.0 == 0.0 => format!("{} h", minutes / 60.0),
        _ => format!("{minutes} min"),
    }
}

/// `Deutsch (self-reported fluency: fluent)` for each language, and whether any was rated.
fn languages(profile: &Value) -> (String, bool) {
    let ratings = profile["otherLanguageFluencies"].as_object();
    let rating = |language: &str| {
        let is_it = |name: &str| text(&name.into(), 60).to_lowercase() == language.to_lowercase();
        let rated = ratings.into_iter().flatten().filter(|(name, _)| is_it(name));
        rated
            .map(|(_, rating)| one_of(rating, &["beginner", "intermediate", "fluent", "native"]))
            .find(|rating| !rating.is_empty())
    };
    let mut is_rated = false;
    let named = list(&profile["otherLanguages"], 8).into_iter().map(|language| match rating(language) {
        Some(rating) => {
            is_rated = true;
            format!("{language} (self-reported fluency: {rating})")
        }
        None => language.to_owned(),
    });
    (named.collect::<Vec<_>>().join(", "), is_rated)
}

/// What the learner is working on. There is at most one such thing: of several, the one changed last.
fn pursuit(profile: &Value) -> Option<&str> {
    struct Pursuit<'a> {
        title: &'a str,
        is_current: bool,
        updated: f64,
    }
    let when = |value: &Value| value.as_f64().filter(|time| *time >= 0.0).map(f64::floor);
    let mut pursuits: Vec<(String, Pursuit)> = Vec::new();
    for entry in profile["pursuits"].as_array().into_iter().flatten() {
        let title = text(&entry["title"], 200);
        if title.is_empty() || (entry["source"] == "observed" && !is_grounded(entry)) {
            continue;
        }
        let updated = when(&entry["updatedAt"]).or(when(&entry["createdAt"])).unwrap_or(0.0);
        let pursuit = Pursuit { title, is_current: entry["status"] == "current", updated };
        let key = collapse(title).to_lowercase();
        match pursuits.iter_mut().find(|(known, _)| *known == key) {
            None => pursuits.push((key, pursuit)),
            Some((_, known)) => {
                let is_newer = pursuit.updated >= known.updated;
                if (pursuit.is_current && !known.is_current) || (is_newer && (pursuit.is_current || !known.is_current))
                {
                    *known = pursuit;
                }
            }
        }
    }
    let current = pursuits.iter().map(|(_, pursuit)| pursuit).filter(|pursuit| pursuit.is_current);
    current
        .reduce(|latest, pursuit| if pursuit.updated >= latest.updated { pursuit } else { latest })
        .map(|it| it.title)
}

/// What Keating only observed counts when it can show the learner's own words.
fn is_grounded(pursuit: &Value) -> bool {
    let place = &pursuit["evidenceProvenance"];
    let hash = pursuit["evidenceQuoteSha256"].as_str().unwrap_or_default();
    let at = |field: &str| place[field].as_f64().filter(|at| *at >= 0.0);
    !text(&pursuit["evidence"], 500).is_empty()
        && hash.len() == 64
        && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        && !text(&place["sessionId"], 200).is_empty()
        && !text(&place["messageId"], 200).is_empty()
        && at("start").zip(at("end")).is_some_and(|(start, end)| end >= start)
}

/// Lines with a label. A field that is not answered gets none.
#[derive(Default)]
struct Lines(Vec<String>);

impl Lines {
    fn add(&mut self, label: &str, value: &str) {
        if !value.is_empty() {
            self.0.push(format!("{label}: {value}"));
        }
    }
}

/// The answered fields, one line each, from a profile as it is saved.
pub fn lines(saved: &Value) -> Vec<String> {
    // Some versions saved the profile as a text.
    let parsed = saved.as_str().and_then(|text| serde_json::from_str::<Value>(text).ok());
    let profile = parsed.as_ref().unwrap_or(saved);
    let mut lines = Lines::default();
    lines.add("Preferred name", text(&profile["preferredName"], 80));
    lines.add("Pronouns", text(&profile["pronouns"], 40));
    lines.add(
        "Age band",
        match profile["ageBand"].as_str().unwrap_or_default() {
            "under-13" => "under 13",
            "13-17" => "13 to 17",
            "18-24" => "18 to 24",
            "25-34" => "25 to 34",
            "35-49" => "35 to 49",
            "50-64" => "50 to 64",
            "65-plus" => "65 or older",
            "prefer-not-to-say" => "declined to say",
            _ => "",
        },
    );
    lines.add("Explain in language", text(&profile["explainInLanguage"], 60));
    let (languages, is_rated) = languages(profile);
    lines.add("Also speaks", &languages);
    if is_rated {
        let sentence = "Other-language fluencies are self-reported communication context, not evidence of subject \
                        knowledge or mastery.";
        lines.0.push(sentence.to_owned());
    }
    let fluencies = ["beginner", "intermediate", "fluent", "native"];
    lines.add("Fluency in the language of instruction", one_of(&profile["instructionLanguageFluency"], &fluencies));
    let stages = [
        "primary",
        "secondary",
        "undergraduate",
        "graduate",
        "self-taught",
        "professional",
        "returning",
        "prefer-not-to-say",
    ];
    lines.add("Education stage", one_of(&profile["educationStage"], &stages));
    lines.add("Prior knowledge (self-reported)", text(&profile["priorKnowledge"], 600));
    lines.add("Interests", &list(&profile["interests"], 12).join(", "));
    let (pursuit, goal) = (pursuit(profile), text(&profile["goalText"], 1000));
    // The prompt is made outside of any one lesson, so this is a standing fact and no reason to steer back to it.
    lines.add("Standing pursuit (not assumed for this session)", pursuit.unwrap_or_default());
    let same = |one: &str, other: &str| collapse(one).to_lowercase() == collapse(other).to_lowercase();
    if pursuit.is_none_or(|pursuit| !same(pursuit, goal)) {
        lines.add("Goal as first written", goal);
    }
    let motivations = ["curiosity", "school", "career", "exam", "hobby", "teaching-others"];
    lines.add("Motivation", one_of(&profile["motivation"], &motivations));
    lines.add("Target date", text(&profile["deadline"], 40));
    lines.add("Time available each week", &minutes(&profile["weeklyMinutes"], 10_080.0));
    lines.add("Preferred session length", &minutes(&profile["preferredSessionMinutes"], 480.0));
    lines.add("Socratic intensity requested", one_of(&profile["socraticIntensity"], &["light", "balanced", "deep"]));
    lines.add("Hint level requested", one_of(&profile["hintLevel"], &["minimal", "moderate", "generous"]));
    lines.add("Tone requested", one_of(&profile["tone"], &["warm", "neutral", "direct", "playful"]));
    lines.add("Depth requested", one_of(&profile["depth"], &["overview", "standard", "rigorous"]));
    lines.add(
        "Sequencing requested",
        match profile["examplesFirst"].as_bool() {
            Some(true) => "concrete example before the general rule",
            Some(false) => "general rule before the example",
            None => "",
        },
    );
    lines.add("Preferred analogy domains", &list(&profile["analogyDomains"], 8).join(", "));
    let scale = one_of(&profile["textScale"], &["large", "larger"]);
    let scale = if scale.is_empty() { String::new() } else { format!("{scale} text") };
    let needs = [
        ("plainLanguage", "plain language"),
        ("screenReader", "uses a screen reader — describe visuals in text"),
        ("captionsPreferred", "prefers captions/transcripts"),
        (
            "dyslexiaFriendlyFont",
            "dyslexia-friendly typography; prefer spoken explanations and short recaps when speech is available, while \
             keeping the full written response available",
        ),
        ("reduceMotion", "reduced motion"),
        ("highContrast", "high contrast"),
    ];
    let needs = needs.into_iter().filter(|(field, _)| profile[*field] == true).map(|(_, need)| need);
    lines.add(
        "Accessibility",
        &needs.chain(Some(scale.as_str()).filter(|scale| !scale.is_empty())).collect::<Vec<_>>().join("; "),
    );
    lines.0
}
