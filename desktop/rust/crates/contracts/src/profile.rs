//! What learners say about themselves. Every field is optional. The Rust
//! version of `packages/learner-contracts/src/learner-profile-declared.ts`.

use serde_json::{Map, Value, json};

use crate::{
    json,
    number::round,
    pursuit::{self, Pursuit},
    text::{cut, trim},
};

/// The names in the web app's local storage: the profile, and the note that older versions kept alone.
pub const PROFILE: &str = "keating:learner-profile:v2";
pub const OLD_NOTES: &str = "keating:learner-profile";

const VERSION: u32 = 1;
const FLUENCIES: &[&str] = &["beginner", "intermediate", "fluent", "native"];

/// What a field can hold.
enum Kind {
    /// A text of so many UTF-16 units.
    Text(usize),
    OneOf(&'static [&'static str]),
    /// So many different texts of up to 60 units.
    Texts(usize),
    /// A whole number from 1 on, or nothing.
    Amount(f64),
    Flag,
    /// Yes, no, or not answered.
    Maybe,
    Locale,
    Pursuits,
    Fluencies,
}

/// The parts of the profile, as the learner sees them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Identity,
    Language,
    Context,
    Goals,
    Pedagogy,
    Accessibility,
    Notes,
}

impl Part {
    pub const ALL: [Self; 7] =
        [Self::Identity, Self::Language, Self::Context, Self::Goals, Self::Pedagogy, Self::Accessibility, Self::Notes];
}

/// Every field a learner can answer, in the order of the web app.
const FIELDS: &[(&str, Part, Kind)] = &[
    ("preferredName", Part::Identity, Kind::Text(80)),
    ("pronouns", Part::Identity, Kind::Text(40)),
    (
        "ageBand",
        Part::Identity,
        Kind::OneOf(&["under-13", "13-17", "18-24", "25-34", "35-49", "50-64", "65-plus", "prefer-not-to-say"]),
    ),
    ("interfaceLocale", Part::Language, Kind::Locale),
    ("explainInLanguage", Part::Language, Kind::Text(60)),
    ("otherLanguages", Part::Language, Kind::Texts(8)),
    ("otherLanguageFluencies", Part::Language, Kind::Fluencies),
    ("instructionLanguageFluency", Part::Language, Kind::OneOf(FLUENCIES)),
    (
        "educationStage",
        Part::Context,
        Kind::OneOf(&[
            "primary",
            "secondary",
            "undergraduate",
            "graduate",
            "self-taught",
            "professional",
            "returning",
            "prefer-not-to-say",
        ]),
    ),
    ("priorKnowledge", Part::Context, Kind::Text(600)),
    ("interests", Part::Context, Kind::Texts(12)),
    ("goalText", Part::Goals, Kind::Text(1_000)),
    ("pursuits", Part::Goals, Kind::Pursuits),
    ("motivation", Part::Goals, Kind::OneOf(&["curiosity", "school", "career", "exam", "hobby", "teaching-others"])),
    ("deadline", Part::Goals, Kind::Text(40)),
    ("weeklyMinutes", Part::Goals, Kind::Amount(10_080.0)),
    ("preferredSessionMinutes", Part::Goals, Kind::Amount(480.0)),
    ("socraticIntensity", Part::Pedagogy, Kind::OneOf(&["light", "balanced", "deep"])),
    ("hintLevel", Part::Pedagogy, Kind::OneOf(&["minimal", "moderate", "generous"])),
    ("tone", Part::Pedagogy, Kind::OneOf(&["warm", "neutral", "direct", "playful"])),
    ("depth", Part::Pedagogy, Kind::OneOf(&["overview", "standard", "rigorous"])),
    ("examplesFirst", Part::Pedagogy, Kind::Maybe),
    ("analogyDomains", Part::Pedagogy, Kind::Texts(8)),
    ("reduceMotion", Part::Accessibility, Kind::Flag),
    ("textScale", Part::Accessibility, Kind::OneOf(&["default", "large", "larger"])),
    ("highContrast", Part::Accessibility, Kind::Flag),
    ("dyslexiaFriendlyFont", Part::Accessibility, Kind::Flag),
    ("screenReader", Part::Accessibility, Kind::Flag),
    ("captionsPreferred", Part::Accessibility, Kind::Flag),
    ("plainLanguage", Part::Accessibility, Kind::Flag),
    ("notes", Part::Notes, Kind::Text(4_000)),
];

/// The profile, with every field in its limits. What this app does not know stays as it is.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile(Map<String, Value>);

impl Default for Profile {
    fn default() -> Self {
        Self::read(&Value::Null)
    }
}

fn texts(value: &Value, most: usize) -> Vec<&str> {
    let mut texts: Vec<&str> = Vec::new();
    for text in value.as_array().into_iter().flatten().filter_map(Value::as_str) {
        let text = cut(trim(text), 60);
        if !text.is_empty() && !texts.iter().any(|known| known.to_lowercase() == text.to_lowercase()) {
            texts.push(text);
        }
    }
    texts.truncate(most);
    texts
}

/// The ratings of the languages in the list, under the names as they are written there.
fn fluencies(value: &Value, languages: &[&str]) -> Map<String, Value> {
    let mut ratings = Map::new();
    for (name, rating) in value.as_object().into_iter().flatten() {
        let name = cut(trim(name), 60).to_lowercase();
        let language = languages.iter().find(|language| language.to_lowercase() == name);
        let rating = rating.as_str().filter(|rating| FLUENCIES.contains(rating));
        if let (Some(language), Some(rating)) = (language, rating)
            && !ratings.contains_key(*language)
        {
            ratings.insert((*language).to_owned(), rating.into());
        }
    }
    ratings
}

impl Profile {
    /// Reads what is stored. Anything that is wrong counts as not answered.
    pub fn read(stored: &Value) -> Self {
        // Some versions stored it as a text.
        let parsed = stored.as_str().and_then(|text| json::parse(text).ok());
        let stored = parsed.as_ref().unwrap_or(stored);
        let mut all = stored.as_object().cloned().unwrap_or_default();
        all.insert("schemaVersion".into(), VERSION.into());
        for (name, _, kind) in FIELDS {
            let value = &stored[*name];
            let value = match kind {
                Kind::Text(limit) => cut(trim(value.as_str().unwrap_or_default()), *limit).into(),
                Kind::OneOf(known) => value.as_str().filter(|value| known.contains(value)).unwrap_or_default().into(),
                Kind::Texts(most) => texts(value, *most).into(),
                Kind::Amount(most) => {
                    let amount = value.as_f64().map(round).filter(|amount| *amount > 0.0);
                    amount.map_or(Value::Null, |amount| json::number(amount.min(*most)))
                }
                Kind::Flag => (value == true).into(),
                Kind::Maybe => value.as_bool().into(),
                Kind::Locale => {
                    value.as_str().filter(|value| ["en-CA", "fr-CA"].contains(value)).unwrap_or("system").into()
                }
                Kind::Pursuits => json!(pursuit::normalized(value)),
                Kind::Fluencies => fluencies(value, &texts(&stored["otherLanguages"], 8)).into(),
            };
            all.insert((*name).to_owned(), value);
        }
        all.insert("updatedAt".into(), cut(trim(stored["updatedAt"].as_str().unwrap_or_default()), 40).into());
        let groups = ["identity", "language", "context", "goals", "pedagogy", "accessibility"];
        let mut skipped = texts(&stored["skippedGroups"], groups.len());
        skipped.retain(|group| groups.contains(group));
        all.insert("skippedGroups".into(), skipped.into());
        Self(all)
    }

    /// Changes one field, within its limits.
    pub fn set(&mut self, field: &str, value: impl Into<Value>) {
        debug_assert!(self.0.contains_key(field), "{field} is no field of a profile");
        let mut all = std::mem::take(&mut self.0);
        all.insert(field.to_owned(), value.into());
        *self = Self::read(&Value::Object(all));
    }

    /// Changes nothing about the answers, only what the web app keeps as the moment of the last change.
    pub fn stamp(&mut self, moment: &str) {
        self.set("updatedAt", moment);
    }

    pub fn get(&self, field: &str) -> &Value {
        self.0.get(field).unwrap_or(&Value::Null)
    }

    /// A text, or the name of a choice. Empty when it is not answered.
    pub fn text(&self, field: &str) -> &str {
        self.get(field).as_str().unwrap_or_default()
    }

    pub fn is(&self, field: &str) -> bool {
        self.get(field) == true
    }

    pub fn texts(&self, field: &str) -> Vec<String> {
        let texts = self.get(field).as_array().into_iter().flatten();
        texts.filter_map(Value::as_str).map(ToOwned::to_owned).collect()
    }

    pub fn amount(&self, field: &str) -> Option<f64> {
        self.get(field).as_f64()
    }

    pub fn fluency(&self, language: &str) -> &str {
        self.get("otherLanguageFluencies")[language].as_str().unwrap_or_default()
    }

    pub fn pursuits(&self) -> Vec<Pursuit> {
        pursuit::normalized(self.get("pursuits"))
    }

    fn is_answered(&self, field: &str, kind: &Kind) -> bool {
        let value = self.get(field);
        match kind {
            Kind::Locale => value != "system",
            Kind::Maybe | Kind::Amount(_) => !value.is_null(),
            Kind::Flag => value == true,
            _ => match value {
                Value::Array(items) => !items.is_empty(),
                Value::Object(fields) => !fields.is_empty(),
                value => value.as_str().is_some_and(|text| !text.is_empty()),
            },
        }
    }

    /// The names of the fields that are answered.
    pub fn answered(&self) -> impl Iterator<Item = &'static str> {
        FIELDS.iter().filter(|(field, _, kind)| self.is_answered(field, kind)).map(|(field, ..)| *field)
    }

    /// How many fields of a part are answered.
    pub fn count(&self, part: Part) -> usize {
        let of_part = FIELDS.iter().filter(|(_, of, _)| *of == part);
        of_part.filter(|(field, _, kind)| self.is_answered(field, kind)).count()
    }

    pub fn to_value(&self) -> Value {
        Value::Object(self.0.clone())
    }
}
