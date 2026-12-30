//! What the learner says about themselves. Every answer is optional, is saved a moment after it is given, and reaches
//! the tutor with the next message.

use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

use gpui::{
    AnyElement, AnyView, App, Context, Entity, IntoElement, Render, Role, SharedString, Subscription, Task, WeakEntity,
    Window, base,
    base::input::InputEvent,
    component::input::{InputState, TextareaState},
    div,
    prelude::*,
    px, relative,
};
use keating_contracts::{
    json,
    profile::{Part, Profile as Answers},
    pursuit::{self, Status as Stage},
    time,
};
use keating_frame::{ActiveKeating as _, Place, change_profile, clear_profile, go, now, profile, sentence, stay, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Status, button, chip, choice, confirm, dress, heading, hint, icon, named, note,
    rem, segmented, select, text_area, text_field, words,
};
use keating_tutor::prompt;

use crate::{
    parts::{actions, answer, beside, sentence as plain},
    reading::reading,
    rows::{Sought, row, rows, saved_hint, status},
    screen::ZOOM,
};

/// So long after the last letter a text is saved. Every version of it stays in the store for good.
const PAUSE: Duration = Duration::from_millis(700);
/// Below so many of the web app's rem the parts stand above the answers.
const OUTLINE_NEEDS: f32 = 33.0;
/// Below so many what Keating is told stands below them.
const SUMMARY_NEEDS: f32 = 44.0;
const MOST_LANGUAGES: usize = 8;

/// The parts of the profile, with the names under which an address leads there.
pub(crate) const PARTS: [(Part, &str, &str); 7] = [
    (Part::Identity, "profile-identity", "About you"),
    (Part::Language, "profile-language", "Language"),
    (Part::Context, "profile-context", "Background"),
    (Part::Goals, "profile-goals", "Goals"),
    (Part::Pedagogy, "profile-pedagogy", "Teaching"),
    (Part::Accessibility, "profile-accessibility", "Accessibility"),
    (Part::Notes, "profile-notes", "Anything else"),
];

/// In which part a single setting stands.
const PLACES: [(Part, &[&str]); 7] = [
    (Part::Identity, &["pf-find-name", "pf-find-pronouns", "pf-find-age"]),
    (Part::Language, &["pf-find-explain-language", "pf-find-fluency", "pf-find-other-language-0"]),
    (Part::Context, &["pf-find-stage", "pf-find-prior", "pf-find-interests"]),
    (Part::Goals, &["pf-find-goal", "pf-find-motivation", "pf-find-deadline", "pf-find-weekly", "pf-find-session"]),
    (
        Part::Pedagogy,
        &[
            "pf-find-socratic",
            "pf-find-hints",
            "pf-find-depth",
            "pf-find-tone",
            "pf-find-sequencing",
            "pf-find-analogies",
        ],
    ),
    (Part::Accessibility, &["pf-find-plain-language", "pf-find-screen-reader"]),
    (Part::Notes, &["pf-find-notes"]),
];

/// The answers of one line, with an example.
const LINES: [(&str, &str); 8] = [
    ("preferredName", "Sam"),
    ("pronouns", "xe/xem"),
    ("explainInLanguage", "Yoruba"),
    ("interests", "cooking, basketball, synthesizers"),
    ("deadline", "2027-06-30"),
    ("weeklyMinutes", "1.5"),
    ("preferredSessionMinutes", "25"),
    ("analogyDomains", "cooking, music, carpentry"),
];
const TEXTS: [(&str, &str); 3] = [
    ("priorKnowledge", "I write a bit of Python but I have never studied algorithms."),
    ("goalText", "I want to understand recursion well enough to explain it to someone else."),
    ("notes", "I am learning for… I already know… I learn best with… I am interested in…"),
];

const PRONOUNS: [&str; 7] = ["she/her", "he/him", "they/them", "she/they", "he/they", "Any pronouns", "Use my name"];
const LANGUAGES: [&str; 33] = [
    "Arabic",
    "Bengali",
    "Cantonese",
    "Dutch",
    "English",
    "Farsi",
    "French",
    "German",
    "Greek",
    "Gujarati",
    "Hebrew",
    "Hindi",
    "Indonesian",
    "Italian",
    "Japanese",
    "Korean",
    "Malay",
    "Mandarin Chinese",
    "Polish",
    "Portuguese",
    "Punjabi",
    "Romanian",
    "Russian",
    "Somali",
    "Spanish",
    "Swahili",
    "Tagalog",
    "Tamil",
    "Thai",
    "Turkish",
    "Ukrainian",
    "Urdu",
    "Vietnamese",
];
const NOT_ANSWERED: &str = "Not answered";
/// Something that is not in the list. No answer looks like this.
const OTHER: &str = "\u{0}other";
/// A question of the first start about the teaching, in shorter words than in the profile.
struct Quick {
    id: &'static str,
    field: &'static str,
    label: &'static str,
    choices: &'static [(&'static str, &'static str)],
    set: fn(&mut Profile, &str, &mut Context<Profile>),
}

const QUICK: [Quick; 3] = [
    Quick {
        id: "pf-find-socratic",
        field: "socraticIntensity",
        label: "How much should Keating ask before it tells?",
        choices: &[("light", "Mostly explain"), ("balanced", "A balance"), ("deep", "Keep asking")],
        set: |page, value, cx| page.set("socraticIntensity", value, cx),
    },
    Quick {
        id: "pf-find-hints",
        field: "hintLevel",
        label: "When you are stuck",
        choices: &[("minimal", "Let me struggle"), ("moderate", "Nudge me"), ("generous", "Clear hint")],
        set: |page, value, cx| page.set("hintLevel", value, cx),
    },
    Quick {
        id: "pf-find-tone",
        field: "tone",
        label: "Tone",
        choices: &[("warm", "Warm"), ("neutral", "Neutral"), ("direct", "Direct"), ("playful", "Playful")],
        set: |page, value, cx| page.set("tone", value, cx),
    },
];
const NEEDS: [(&str, &str); 5] = [
    ("plainLanguage", "Plain language"),
    ("screenReader", "Screen reader"),
    ("dyslexiaFriendlyFont", "Dyslexia-friendly reading"),
    ("reduceMotion", "Reduce motion"),
    ("highContrast", "Higher contrast"),
];
const FLUENCIES: [(&str, &str); 4] =
    [("beginner", "Beginner"), ("intermediate", "Intermediate"), ("fluent", "Fluent"), ("native", "Native speaker")];

/// A language that the learner speaks as well.
struct Language {
    name: String,
    fluency: String,
    /// The field for one that is not in the list.
    other: Option<(Entity<InputState>, Subscription)>,
}

pub(crate) struct Profile {
    /// Only the few questions of the first start.
    is_quick: bool,
    part: Part,
    lines: BTreeMap<&'static str, Entity<InputState>>,
    texts: BTreeMap<&'static str, Entity<TextareaState>>,
    /// The answers for which the learner wants to write what is not in the list.
    others: BTreeSet<&'static str>,
    languages: Vec<Language>,
    /// One that is in the list already.
    repeated: Option<String>,
    /// What was written and is not saved yet.
    pending: BTreeSet<&'static str>,
    /// What cannot be saved as it is, and why.
    wrong: BTreeMap<&'static str, &'static str>,
    shows_exactly: bool,
    is_clearing: bool,
    notice: Option<(Status, SharedString)>,
    _saving: Option<Task<()>>,
    _clearing: Option<Task<()>>,
    _typing: Vec<Subscription>,
}

pub(crate) fn open(window: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|cx| Profile::new(window, cx)).into()
}

fn number(number: f64) -> String {
    json::number(number).to_string()
}

/// An answer as it stands in its field.
fn written(profile: &Answers, field: &str) -> String {
    match field {
        "interests" | "analogyDomains" => profile.texts(field).join(", "),
        "weeklyMinutes" => profile.amount(field).map(|minutes| number(minutes / 60.0)).unwrap_or_default(),
        "preferredSessionMinutes" => profile.amount(field).map(number).unwrap_or_default(),
        _ => profile.text(field).to_owned(),
    }
}

/// Reads what was written, and saves it in the profile. Tells what is wrong with it.
fn take(profile: &mut Answers, field: &str, text: &str) -> Result<(), &'static str> {
    let text = text.trim();
    let amount = |least: f64, most: f64| {
        let amount = text.replace(',', ".").parse::<f64>().ok();
        amount.filter(|amount| (least..=most).contains(amount))
    };
    let value: serde_json::Value = match field {
        "interests" | "analogyDomains" => {
            text.split(',').map(str::trim).filter(|entry| !entry.is_empty()).collect::<Vec<_>>().into()
        }
        "weeklyMinutes" | "preferredSessionMinutes" if text.is_empty() => serde_json::Value::Null,
        "weeklyMinutes" => {
            let hours = amount(0.25, 168.0).ok_or("Write the hours as a number from 0.25 to 168, such as 1.5.")?;
            (hours * 60.0).into()
        }
        "preferredSessionMinutes" => {
            amount(1.0, 480.0).ok_or("Write the minutes as a number from 1 to 480, such as 25.")?.into()
        }
        "deadline" if !text.is_empty() => {
            let is_date = text.len() == 10 && time::parse(&format!("{text}T00:00:00.000Z")).is_some();
            if is_date { text } else { return Err("Write the date as year, month and day, such as 2027-06-30.") }.into()
        }
        _ => text.into(),
    };
    profile.set(field, value);
    Ok(())
}

impl Profile {
    /// The few questions of the first start, on one page.
    pub(crate) fn quick(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self { is_quick: true, ..Self::new(window, cx) }
    }

    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let profile = profile(cx);
        let mut typing = Vec::new();
        let lines = LINES.map(|(field, example)| {
            let text = written(&profile, field);
            let line = cx.new(|cx| InputState::new(window, cx).placeholder(example).default_value(text));
            typing.push(cx.subscribe(&line, move |page, _, event: &InputEvent, cx| page.hear(field, event, cx)));
            (field, line)
        });
        let texts = TEXTS.map(|(field, example)| {
            let text = written(&profile, field);
            let most = if field == "notes" { 14 } else { 8 };
            let area =
                cx.new(|cx| TextareaState::new(window, cx).auto_grow(3, most).placeholder(example).default_value(text));
            typing.push(cx.subscribe(&area, move |page, _, event: &InputEvent, cx| page.hear(field, event, cx)));
            (field, area)
        });
        cx.on_release(|page, cx| page.save(cx)).detach();
        let mut page = Self {
            is_quick: false,
            part: Part::Identity,
            lines: lines.into(),
            texts: texts.into(),
            others: BTreeSet::new(),
            languages: Vec::new(),
            repeated: None,
            pending: BTreeSet::new(),
            wrong: BTreeMap::new(),
            shows_exactly: false,
            is_clearing: false,
            notice: None,
            _saving: None,
            _clearing: None,
            _typing: typing,
        };
        for name in profile.texts("otherLanguages") {
            let fluency = profile.fluency(&name).to_owned();
            page.add_language(name, fluency, window, cx);
        }
        page
    }

    fn hear(&mut self, field: &'static str, event: &InputEvent, cx: &mut Context<Self>) {
        match event {
            InputEvent::Change => {
                self.pending.insert(field);
                self.notice = None;
                self.save_soon(cx);
            }
            InputEvent::Blur | InputEvent::PressEnter { .. } => {
                self.save(cx);
                cx.notify();
            }
            InputEvent::Focus => {}
        }
    }

    fn save_soon(&mut self, cx: &mut Context<Self>) {
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            cx.background_executor().timer(PAUSE).await;
            this.update(cx, |page, cx| {
                page.save(cx);
                cx.notify();
            })
            .ok();
        }));
    }

    fn text(&self, field: &str, cx: &App) -> String {
        let line = self.lines.get(field).map(|line| line.read(cx).value().to_string());
        line.or_else(|| self.texts.get(field).map(|text| text.read(cx).value().to_string())).unwrap_or_default()
    }

    pub(crate) fn save(&mut self, cx: &mut App) {
        let written: Vec<_> =
            std::mem::take(&mut self.pending).into_iter().map(|field| (field, self.text(field, cx))).collect();
        if written.is_empty() {
            return;
        }
        let wrong = &mut self.wrong;
        change_profile(
            |profile| {
                for (field, text) in written {
                    match take(profile, field, &text) {
                        Ok(()) => drop(wrong.remove(field)),
                        Err(why) => drop(wrong.insert(field, why)),
                    }
                }
            },
            cx,
        );
    }

    fn set(&mut self, field: &'static str, value: impl Into<serde_json::Value>, cx: &mut Context<Self>) {
        self.notice = None;
        // A text that waits to be saved goes first.
        self.save(cx);
        change_profile(|profile| profile.set(field, value), cx);
        cx.notify();
    }

    fn show(&mut self, part: Part, cx: &mut Context<Self>) {
        self.save(cx);
        self.part = part;
        if let Some((_, address, _)) = PARTS.iter().find(|(known, ..)| *known == part) {
            stay(format!("learning.{address}"), cx);
        }
        cx.notify();
    }

    fn clear(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.pending.clear();
        self.wrong.clear();
        self.others.clear();
        self.languages.clear();
        for line in self.lines.values() {
            line.update(cx, |line, cx| line.set_value("", window, cx));
        }
        for text in self.texts.values() {
            text.update(cx, |text, cx| text.set_value("", window, cx));
        }
        clear_profile(cx);
        // What Keating noted in lessons counts as told, too.
        let store = cx.keating().store.clone();
        let forgetting = work(async move { store.learning().forget_beliefs().await }, cx);
        self._clearing = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = forgetting.await;
            this.update(cx, |page, cx| {
                page.pending.clear();
                page.notice = Some(match result {
                    Ok(()) => (Status::Good, "Profile cleared".into()),
                    Err(failure) => (Status::Bad, sentence(failure, "Not everything could be cleared. Try again.")),
                });
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    // The languages that the learner speaks as well.

    fn add_language(&mut self, name: String, fluency: String, window: &mut Window, cx: &mut Context<Self>) {
        let is_other = !name.is_empty() && !LANGUAGES.iter().any(|known| known.eq_ignore_ascii_case(&name));
        self.languages.push(Language { name, fluency, other: None });
        if is_other {
            self.write_language(self.languages.len() - 1, window, cx);
        }
    }

    /// Opens the field for a language that is not in the list.
    fn write_language(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(language) = self.languages.get_mut(index) else { return };
        let name = language.name.clone();
        let field = cx.new(|cx| InputState::new(window, cx).placeholder("Yoruba").default_value(name));
        let typing = cx.subscribe(&field, |page, field, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Blur | InputEvent::PressEnter { .. }) {
                let name = field.read(cx).value().trim().to_owned();
                let is_it = |language: &Language| language.other.as_ref().is_some_and(|(other, _)| *other == field);
                if let Some(index) = page.languages.iter().position(is_it) {
                    page.name_language(index, name, cx);
                }
            }
        });
        language.other = Some((field, typing));
    }

    fn name_language(&mut self, index: usize, name: String, cx: &mut Context<Self>) {
        let is_repeated = |(place, known): (usize, &Language)| {
            place != index && !name.is_empty() && known.name.to_lowercase() == name.to_lowercase()
        };
        if self.languages.iter().enumerate().any(is_repeated) {
            self.repeated = Some(name);
            return cx.notify();
        }
        self.repeated = None;
        self.languages[index].name = name;
        self.save_languages(cx);
    }

    fn save_languages(&mut self, cx: &mut Context<Self>) {
        self.save(cx);
        let known = self.languages.iter().filter(|language| !language.name.is_empty());
        let names: Vec<_> = known.clone().map(|language| language.name.clone()).collect();
        let rated = known.filter(|language| !language.fluency.is_empty());
        let fluencies: serde_json::Map<_, _> =
            rated.map(|language| (language.name.clone(), language.fluency.clone().into())).collect();
        change_profile(
            |profile| {
                profile.set("otherLanguages", names);
                profile.set("otherLanguageFluencies", fluencies);
            },
            cx,
        );
        cx.notify();
    }

    // The controls.

    fn line(
        &self,
        field: &'static str,
        label: &'static str,
        id: &'static str,
        remark: &'static str,
        cx: &App,
    ) -> AnyElement {
        let line = text_field(label, &self.lines[field]).bare().problem(self.wrong.get(field).copied());
        answer(id, label, line, remark, cx)
    }

    fn area(
        &self,
        field: &'static str,
        label: &'static str,
        id: &'static str,
        remark: &'static str,
        cx: &App,
    ) -> AnyElement {
        answer(id, label, text_area(label, &self.texts[field]).bare(), remark, cx)
    }

    /// A menu that sets a field.
    fn menu(
        &self,
        field: &'static str,
        label: &'static str,
        choices: &[(&'static str, &'static str)],
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let view = cx.weak_entity();
        let now = profile(cx).text(field).to_owned();
        let choices = [("", NOT_ANSWERED)].into_iter().chain(choices.iter().copied());
        let choices: Vec<_> = choices.map(|(value, label)| choice(value.to_owned(), label)).collect();
        div().flex().child(select(field, label, choices, now, move |value, _, cx| {
            view.update(cx, |page, cx| page.set(field, value, cx)).ok();
        }))
    }

    /// The common answers in a menu, and a field for all others.
    fn listed(
        &self,
        field: &'static str,
        label: &'static str,
        known: &'static [&'static str],
        other: &'static str,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let saved = profile(cx).text(field).to_owned();
        let of_list = known.iter().find(|known| known.eq_ignore_ascii_case(&saved));
        let is_other = self.others.contains(field) || (of_list.is_none() && !saved.is_empty());
        let now = if is_other { OTHER } else { of_list.copied().unwrap_or_default() };
        let choices = [("", NOT_ANSWERED)].into_iter().chain(known.iter().map(|known| (*known, *known)));
        let choices: Vec<_> = choices.chain([(OTHER, other)]).map(|(value, label)| choice(value, label)).collect();
        let view = cx.weak_entity();
        let menu = select(field, label, choices, now, move |value, window, cx| {
            view.update(cx, |page, cx| {
                let line = page.lines[field].clone();
                if value == OTHER {
                    page.others.insert(field);
                    line.update(cx, |line, cx| {
                        line.set_value("", window, cx);
                        line.focus(window, cx);
                    });
                } else {
                    page.others.remove(field);
                    line.update(cx, |line, cx| line.set_value(value, window, cx));
                }
                page.pending.remove(field);
                page.set(field, if value == OTHER { "" } else { value }, cx);
            })
            .ok();
        });
        div().flex().flex_col().items_start().gap(rem(0.3)).child(menu).when(is_other, |this| {
            this.child(div().w_full().child(text_field(format!("{label} (other)"), &self.lines[field]).bare()))
        })
    }

    /// A few answers in a row, of which one can be taken back.
    fn segments(
        &self,
        field: &'static str,
        label: &'static str,
        now: String,
        choices: &[(&'static str, &'static str)],
        set: fn(&mut Self, &str, &mut Context<Self>),
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let view = cx.weak_entity();
        let is_answered = !now.is_empty();
        let choices: Vec<_> = choices.iter().map(|(value, label)| choice((*value).to_owned(), *label)).collect();
        let segments = segmented(field, label, choices, now, move |value, _, cx| {
            view.update(cx, |page, cx| set(page, &value, cx)).ok();
        });
        let below = if is_answered {
            button(SharedString::from(format!("clear {field}")), "Clear")
                .named(format!("Clear {label}"))
                .ghost()
                .small()
                .on_click(cx.listener(move |page, _, _, cx| set(page, "", cx)))
                .into_any_element()
        } else {
            hint(NOT_ANSWERED, cx).into_any_element()
        };
        let below = (is_answered || !self.is_quick).then(|| div().flex().justify_end().child(below));
        div().flex().flex_col().gap(rem(0.12)).child(segments.wrapping()).children(below)
    }

    // The parts.

    /// What helps most at the first start. The rest waits in the settings.
    fn few(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let now = |field: &str, cx: &App| profile(cx).text(field).to_owned();
        let language = self.listed("explainInLanguage", "Explain things in", &LANGUAGES, "Another language…", cx);
        let mut answers = vec![beside([
            self.line("preferredName", "What should Keating call you?", "pf-find-name", "", cx),
            answer("pf-find-explain-language", "Explain things in", language, "", cx),
        ])];
        for quick in QUICK {
            let segments = self.segments(quick.field, quick.label, now(quick.field, cx), quick.choices, quick.set, cx);
            answers.push(answer(quick.id, quick.label, segments, "", cx));
        }
        let needs = NEEDS.map(|(field, label)| {
            let view = cx.weak_entity();
            chip(field, label).chosen(profile(cx).is(field)).on_change(move |is_on, _, cx| {
                view.update(cx, |page, cx| page.set(field, is_on, cx)).ok();
            })
        });
        let sizes = [("default", "Default"), ("large", "Large"), ("larger", "Larger")];
        let size = self.menu("textScale", "Text size", &sizes, cx);
        let needs = named("needs", Role::Group, "Anything that would make this easier?")
            .flex()
            .flex_wrap()
            .gap(rem(0.3))
            .children(needs);
        answers.push(answer("needs-answer", "Anything that would make this easier?", needs, "", cx));
        answers.push(beside([answer("size-answer", "Text size", size, "", cx), self.age(cx)]));
        answers.extend(self.for_a_child(cx));
        answers.push(hint("Pronouns, schedule and interests are in Settings, under Learning.", cx).into_any_element());
        answers
    }

    fn identity(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let pronouns = self.listed("pronouns", "Pronouns", &PRONOUNS, "Something else…", cx);
        let mut answers = vec![
            beside([
                self.line(
                    "preferredName",
                    "What should Keating call you?",
                    "pf-find-name",
                    "Optional. Used when addressing you, nothing else.",
                    cx,
                ),
                answer(
                    "pf-find-pronouns",
                    "Pronouns",
                    pronouns,
                    "Optional. Choose “Something else” if yours aren’t listed.",
                    cx,
                ),
            ]),
            self.age(cx),
        ];
        answers.extend(self.for_a_child(cx));
        answers
    }

    fn for_a_child(&self, cx: &App) -> Option<AnyElement> {
        let sentence = "Keating is built for independent study. If you are under 13, please set it up with a parent, \
                        guardian or teacher.";
        (profile(cx).text("ageBand") == "under-13").then(|| note(sentence, cx).into_any_element())
    }

    fn age(&self, cx: &mut Context<Self>) -> AnyElement {
        let ages = [
            ("under-13", "Under 13"),
            ("13-17", "13–17"),
            ("18-24", "18–24"),
            ("25-34", "25–34"),
            ("35-49", "35–49"),
            ("50-64", "50–64"),
            ("65-plus", "65 or older"),
            ("prefer-not-to-say", "Prefer not to say"),
        ];
        answer(
            "pf-find-age",
            "Age range",
            self.menu("ageBand", "Age range", &ages, cx),
            "A range, never a birth date. It helps pick examples and vocabulary. It never changes how much Keating \
             expects of you.",
            cx,
        )
    }

    fn language(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let explain = self.listed("explainInLanguage", "Explain things in", &LANGUAGES, "Another language…", cx);
        let now = profile(cx).text("instructionLanguageFluency").to_owned();
        let fluency = self.segments(
            "instructionLanguageFluency",
            "Fluency in the language of instruction",
            now,
            &FLUENCIES,
            |page, value, cx| page.set("instructionLanguageFluency", value, cx),
            cx,
        );
        let rows: Vec<_> = (0..self.languages.len()).map(|index| self.language_row(index, cx)).collect();
        let is_full =
            self.languages.len() >= MOST_LANGUAGES || self.languages.iter().any(|language| language.name.is_empty());
        let add = button("add-language", if rows.is_empty() { "Add a language" } else { "Add another language" })
            .line()
            .glyph(Glyph::Plus)
            .disabled(is_full)
            .on_click(cx.listener(|page, _, window, cx| {
                page.repeated = None;
                page.add_language(String::new(), String::new(), window, cx);
                cx.notify();
            }));
        let repeated = self.repeated.as_ref().map(|language| {
            let sentence = format!("{language} is already in your list. Each language can only appear once.");
            status(Status::Bad, sentence, cx)
        });
        let others = div().flex().flex_col().items_start().gap(rem(0.45)).children(rows).children(repeated).child(add);
        vec![
            answer(
                "pf-find-explain-language",
                "Explain things in",
                explain,
                "Any language. Keating will teach in it even though its own buttons stay in English.",
                cx,
            ),
            answer(
                "pf-find-fluency",
                "Your fluency in that language",
                fluency,
                "Sets vocabulary and sentence length, not difficulty.",
                cx,
            ),
            answer(
                "pf-find-other-language-0",
                "Other languages you speak",
                others,
                "Lets Keating borrow a word when it explains something better.",
                cx,
            ),
        ]
    }

    fn language_row(&self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let language = &self.languages[index];
        let number = index + 1;
        let name = if language.name.is_empty() { format!("language {number}") } else { language.name.clone() };
        let known = LANGUAGES.iter().find(|known| known.eq_ignore_ascii_case(&language.name));
        let now = if language.other.is_some() { OTHER } else { known.copied().unwrap_or_default() };
        let choices = [("", "Choose a language")].into_iter().chain(LANGUAGES.map(|known| (known, known)));
        let choices: Vec<_> =
            choices.chain([(OTHER, "Another language…")]).map(|(value, label)| choice(value, label)).collect();
        let (of_name, of_fluency) = (cx.weak_entity(), cx.weak_entity());
        let menu = select(
            format!("language-{index}"),
            format!("Other language {number}"),
            choices,
            now,
            move |value, window, cx| {
                of_name
                    .update(cx, |page, cx| {
                        if value == OTHER {
                            page.name_language(index, String::new(), cx);
                            page.write_language(index, window, cx);
                            if let Some((field, _)) = &page.languages[index].other {
                                field.update(cx, |field, cx| field.focus(window, cx));
                            }
                        } else {
                            page.languages[index].other = None;
                            page.name_language(index, value.to_owned(), cx);
                        }
                    })
                    .ok();
            },
        );
        let ratings = [("", NOT_ANSWERED)].into_iter().chain(FLUENCIES);
        let ratings: Vec<_> = ratings.map(|(value, label)| choice(value.to_owned(), label)).collect();
        let rating = select(
            format!("fluency-{index}"),
            format!("Fluency in {name}"),
            ratings,
            language.fluency.clone(),
            move |value, _, cx| {
                of_fluency
                    .update(cx, |page, cx| {
                        page.languages[index].fluency = value;
                        page.save_languages(cx);
                    })
                    .ok();
            },
        );
        let remove = button(("remove-language", index), "Remove").named(format!("Remove {name}")).ghost().on_click(
            cx.listener(move |page, _, _, cx| {
                page.repeated = None;
                page.languages.remove(index);
                page.save_languages(cx);
            }),
        );
        let other = language.other.as_ref();
        div()
            .id(("language", index))
            .w_full()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(actions([
                menu.into_any_element(),
                rating.disabled(language.name.is_empty()).into_any_element(),
                remove.into_any_element(),
            ]))
            .children(other.map(|(field, _)| text_field(format!("Other language {number} (other)"), field).bare()))
            .into_any_element()
    }

    fn background(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let stages = [
            ("primary", "Primary school"),
            ("secondary", "Secondary school"),
            ("undergraduate", "Undergraduate"),
            ("graduate", "Graduate"),
            ("self-taught", "Teaching myself"),
            ("professional", "Learning for work"),
            ("returning", "Coming back to study"),
            ("prefer-not-to-say", "Prefer not to say"),
        ];
        let stage = self.menu("educationStage", "Education stage", &stages, cx);
        vec![
            answer("pf-find-stage", "Where are you studying right now?", stage, "", cx),
            self.area(
                "priorKnowledge",
                "What do you already know about the subject?",
                "pf-find-prior",
                "A sentence is plenty. Keating starts from here instead of from zero.",
                cx,
            ),
            self.line(
                "interests",
                "Things you are into",
                "pf-find-interests",
                "Comma separated. These become the analogies and examples Keating reaches for.",
                cx,
            ),
        ]
    }

    fn goals(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let motivations = [
            ("curiosity", "Plain curiosity"),
            ("school", "For a course"),
            ("career", "For work"),
            ("exam", "For an exam"),
            ("hobby", "For a hobby"),
            ("teaching-others", "To teach someone else"),
        ];
        let motivation = self.menu("motivation", "Why now?", &motivations, cx);
        vec![
            self.area(
                "goalText",
                "What would you like to understand?",
                "pf-find-goal",
                "A starting point, not a contract. Keating follows what you actually ask about, and you can change or \
                 drop this at any time.",
                cx,
            ),
            self.pursuits(cx),
            beside([
                answer("pf-find-motivation", "Why now?", motivation, "", cx),
                self.line(
                    "deadline",
                    "Any date you are working towards?",
                    "pf-find-deadline",
                    "Optional. Year, month and day.",
                    cx,
                ),
            ]),
            beside([
                self.line(
                    "weeklyMinutes",
                    "Hours per week you can give this",
                    "pf-find-weekly",
                    "Shapes how much Keating plans, not how fast it expects you to go.",
                    cx,
                ),
                self.line("preferredSessionMinutes", "Comfortable session length (minutes)", "pf-find-session", "", cx),
            ]),
        ]
    }

    /// Changes the list of what the learner works on.
    fn pursue(&mut self, change: impl FnOnce(&Answers, i64) -> Vec<pursuit::Pursuit>, cx: &mut Context<Self>) {
        self.save(cx);
        let pursuits = change(&profile(cx), now());
        self.set("pursuits", serde_json::to_value(pursuits).unwrap_or_default(), cx);
    }

    fn pursuits(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let mut pursuits = profile(cx).pursuits();
        let goal = self.text("goalText", cx);
        let is_current =
            pursuit::current(&pursuits).is_some_and(|current| pursuit::key(&current.title) == pursuit::key(&goal));
        pursuits.sort_by_key(|pursuit| (pursuit.status != Stage::Current, std::cmp::Reverse(pursuit.updated_at)));
        let begin = button("begin-pursuit", if is_current { "Current pursuit" } else { "Make this current" })
            .line()
            .disabled(is_current || goal.trim().is_empty())
            .on_click(cx.listener(|page, _, _, cx| {
                let goal = page.text("goalText", cx);
                page.pursue(
                    |profile, now| pursuit::start(&profile.pursuits(), &goal, profile.text("motivation"), now),
                    cx,
                );
            }));
        let list = pursuits.into_iter().map(|pursuit| {
            let deed = |id: &'static str, label: &'static str, stage: Stage, cx: &mut Context<Self>| {
                let name = pursuit.id.clone();
                button(SharedString::from(format!("{id} {name}")), label)
                    .named(format!("{label}: {}", pursuit.title))
                    .line()
                    .small()
                    .on_click(cx.listener(move |page, _, _, cx| {
                        let name = name.clone();
                        page.pursue(
                            |profile, now| match stage {
                                Stage::Current => pursuit::take_up(&profile.pursuits(), &name, now),
                                stage => pursuit::end(&profile.pursuits(), &name, stage, now),
                            },
                            cx,
                        );
                    }))
                    .into_any_element()
            };
            let deeds = if pursuit.status == Stage::Current {
                vec![
                    deed("aside", "Set aside", Stage::Dormant, cx),
                    deed("achieved", "Mark achieved", Stage::Achieved, cx),
                ]
            } else {
                vec![deed("current", "Make current", Stage::Current, cx)]
            };
            let stage = match pursuit.status {
                Stage::Current => "Current pursuit",
                Stage::Dormant => "Set aside",
                Stage::Achieved => "Achieved",
                Stage::Abandoned => "Dropped",
            };
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .py(rem(0.35))
                .border_t_1()
                .border_color(of.line)
                .child(
                    div()
                        .flex_1()
                        .min_w(rem(7.0))
                        .child(words(pursuit.title.clone()).ui(0.6, cx).font_weight(dress::SEMIBOLD))
                        .child(hint(stage, cx)),
                )
                .child(actions(deeds))
        });
        let list: Vec<_> = list.collect();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.4))
            .child(
                div().flex().flex_wrap().items_center().gap(rem(0.4)).child(begin).child(
                    div()
                        .flex_1()
                        .min_w(rem(8.0))
                        .child(hint("Only one pursuit is current. Starting another sets the previous one aside.", cx)),
                ),
            )
            .when(!list.is_empty(), |this| {
                this.child(named("pursuits", Role::List, "Your pursuits").flex().flex_col().children(list))
            })
            .into_any_element()
    }

    fn teaching(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let profile = profile(cx);
        let now = |field: &str| profile.text(field).to_owned();
        let order = match profile.get("examplesFirst").as_bool() {
            Some(true) => "examples",
            Some(false) => "rule",
            None => "",
        };
        let socratic = self.segments(
            "socraticIntensity",
            "Socratic intensity",
            now("socraticIntensity"),
            &[
                ("light", "Mostly explain, ask sometimes"),
                ("balanced", "A balance of both"),
                ("deep", "Keep asking until it clicks"),
            ],
            |page, value, cx| page.set("socraticIntensity", value, cx),
            cx,
        );
        let hints = self.segments(
            "hintLevel",
            "Hint level",
            now("hintLevel"),
            &[("minimal", "Let me struggle"), ("moderate", "Nudge me"), ("generous", "Clear hint")],
            |page, value, cx| page.set("hintLevel", value, cx),
            cx,
        );
        let depth = self.segments(
            "depth",
            "Explanation depth",
            now("depth"),
            &[("overview", "The shape"), ("standard", "Standard"), ("rigorous", "Rigorous")],
            |page, value, cx| page.set("depth", value, cx),
            cx,
        );
        let tone = self.segments(
            "tone",
            "Tone",
            now("tone"),
            &[("warm", "Warm"), ("neutral", "Neutral"), ("direct", "Direct"), ("playful", "Playful")],
            |page, value, cx| page.set("tone", value, cx),
            cx,
        );
        let sequencing = self.segments(
            "examplesFirst",
            "Sequencing",
            order.to_owned(),
            &[("examples", "A concrete example"), ("rule", "The general rule")],
            |page, value, cx| page.set("examplesFirst", (!value.is_empty()).then_some(value == "examples"), cx),
            cx,
        );
        vec![
            answer(
                "pf-find-socratic",
                "How much should Keating ask before it tells?",
                socratic,
                "Keating teaches by questioning. This sets how insistent that is.",
                cx,
            ),
            beside([
                answer("pf-find-hints", "When you are stuck", hints, "", cx),
                answer("pf-find-depth", "Depth", depth, "", cx),
            ]),
            beside([
                answer("pf-find-tone", "Tone", tone, "", cx),
                answer("pf-find-sequencing", "Start with", sequencing, "", cx),
            ]),
            self.line(
                "analogyDomains",
                "Draw analogies from",
                "pf-find-analogies",
                "Comma separated. Fields you know well enough to reason by comparison.",
                cx,
            ),
        ]
    }

    fn accessibility(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let profile = profile(cx);
        let of = cx.colours();
        let view = cx.weak_entity();
        let switch = |id: &'static str, field: &'static str| {
            let view = view.clone();
            row(id)
                .switch(profile.is(field), move |is_on, _, cx| {
                    view.update(cx, |page, cx| page.set(field, is_on, cx)).ok();
                })
                .into_any_element()
        };
        let needs =
            [switch("pf-find-plain-language", "plainLanguage"), switch("pf-find-screen-reader", "screenReader")];
        let size = match profile.text("textScale") {
            "large" => "Large",
            "larger" => "Larger",
            _ => "Default",
        };
        let on = |field: &str, off: &'static str| if profile.is(field) { "On" } else { off };
        let seen = [
            format!("Text size · {size}"),
            format!("Higher contrast · {}", on("highContrast", "Off")),
            format!("Dyslexia-friendly reading · {}", on("dyslexiaFriendlyFont", "Off")),
            format!("Reduce motion · {}", on("reduceMotion", "Follow system")),
        ];
        let change = button("change-in-interface", "Change in Interface")
            .line()
            .small()
            .after(Glyph::Right)
            .on_click(|_, window, cx| go(Place::new(crate::SCREEN.path, "interface.display"), window, cx));
        vec![
            plain("Keating treats these as requirements, not suggestions.", cx),
            rows(needs, cx).into_any_element(),
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.25))
                .p(rem(0.55))
                .framed(of.line)
                .children(seen.map(|line| words(line).ui(0.58, cx).line_height(relative(1.45))))
                .child(change)
                .into_any_element(),
        ]
    }

    fn notes(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let count = self.text("notes", cx).trim().encode_utf16().count();
        vec![
            self.area("notes", "In your own words", "pf-find-notes", "", cx),
            hint(format!("{count} / 4000 characters"), cx).into_any_element(),
        ]
    }

    // The page.

    fn outline(&self, is_beside: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let profile = profile(cx);
        let parts = PARTS.map(|(part, id, title)| {
            let is_here = part == self.part;
            let count = profile.count(part);
            base::Button::new(id)
                .accessibility_label(format!("{title}, {count} answered"))
                .justify_between()
                .gap(rem(0.3))
                .px(rem(0.38))
                .py(rem(0.24))
                .when(is_beside, |this| this.w_full().border_l(px(3.0)))
                .when(!is_beside, |this| this.border_b(px(3.0)))
                .border_color(if is_here { of.green } else { gpui::transparent_black() })
                .when(is_here, |this| this.bg(of.wash).font_weight(dress::SEMIBOLD))
                .when(!is_here, |this| this.hover(|style| style.bg(of.wash)))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .cursor_pointer()
                .ui(0.58, cx)
                .line_height(relative(1.4))
                .on_click(cx.listener(move |page, _, _, cx| page.show(part, cx)))
                .child(title)
                .child(div().mono(0.49, cx).text_color(of.ink_soft).child(count.to_string()))
        });
        named("profile-parts", Role::Navigation, "Your profile")
            .flex()
            .flex_none()
            .when(is_beside, |this| this.flex_col().w(rem(6.4)).gap(rem(0.1)))
            .when(!is_beside, |this| this.flex_wrap().gap_x(rem(0.2)))
            .children(parts)
    }

    fn summary(&self, is_beside: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let reading = reading(&profile(cx));
        let exact = prompt::about(cx.keating().store.settings());
        let show = button("show-exactly", "Show exactly what is sent").expanded(self.shows_exactly).ghost().small();
        div()
            .flex()
            .flex_col()
            .items_start()
            .flex_none()
            .gap(rem(0.45))
            .when(is_beside, |this| this.w(rem(8.8)).pl(rem(0.6)).border_l_1())
            .when(!is_beside, |this| this.w_full().pt(rem(0.6)).border_t_1())
            .border_color(of.line)
            .child(heading(4, "What Keating is told", cx).mono(0.5, cx).font_weight(dress::MEDIUM))
            .child(
                words(if reading.is_empty() { "Nothing filled in yet".to_owned() } else { reading })
                    .ui(0.62, cx)
                    .line_height(relative(1.5)),
            )
            .child(outdented(show.on_click(cx.listener(|page, _, _, cx| {
                page.shows_exactly = !page.shows_exactly;
                cx.notify();
            }))))
            .when(self.shows_exactly, |this| {
                let exact = exact.unwrap_or_else(|| "Nothing filled in yet".to_owned());
                this.child(words(exact).mono(0.5, cx).line_height(relative(1.5)).text_color(of.ink_soft))
            })
            .child(
                div()
                    .w_full()
                    .flex()
                    .gap(rem(0.3))
                    .text_color(of.ink_soft)
                    .child(div().flex_none().pt(rem(0.08)).child(icon(Glyph::Lock).size(13.0)))
                    .child(
                        words(
                            "Saved on this computer. Keating includes it in requests to your tutor model so it can \
                             tailor lessons.",
                        )
                        .flex_1()
                        .min_w_0()
                        .ui(0.53, cx)
                        .line_height(relative(1.45)),
                    ),
            )
            .child(outdented(button("clear-profile", "Clear profile").ghost().small().glyph(Glyph::Trash).on_click(
                cx.listener(|page, _, _, cx| {
                    page.is_clearing = true;
                    cx.notify();
                }),
            )))
    }

    /// Follows an address to the part in which something stands.
    fn follow(&mut self, cx: &App) {
        let Some(sought) = cx.try_global::<Sought>().filter(|sought| !sought.is_reached) else { return };
        let of_part = PARTS.iter().find(|(_, id, _)| sought.id == *id).map(|(part, ..)| *part);
        let of_answer = || PLACES.iter().find(|(_, ids)| ids.contains(&&*sought.id)).map(|(part, _)| *part);
        self.part = of_part.or_else(of_answer).unwrap_or(self.part);
    }
}

/// The answers about the teaching, in the words of the first start.
pub(crate) fn taught(profile: &Answers) -> Vec<&'static str> {
    let label = |quick: &Quick| quick.choices.iter().find(|(value, _)| *value == profile.text(quick.field));
    QUICK.iter().filter_map(label).map(|(_, label)| *label).collect()
}

/// A button without a border begins where the text above it does.
fn outdented(button: impl IntoElement) -> impl IntoElement {
    div().ml(rem(-0.55)).child(button)
}

impl Render for Profile {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.is_quick {
            return div().flex().flex_col().gap(rem(0.6)).children(self.few(cx));
        }
        self.follow(cx);
        let room = window.viewport_size().width / (window.rem_size() * 1.3 * ZOOM);
        let (has_outline, has_summary) = (room >= OUTLINE_NEEDS, room >= SUMMARY_NEEDS);
        let answers = match self.part {
            Part::Identity => self.identity(cx),
            Part::Language => self.language(cx),
            Part::Context => self.background(cx),
            Part::Goals => self.goals(cx),
            Part::Pedagogy => self.teaching(cx),
            Part::Accessibility => self.accessibility(cx),
            Part::Notes => self.notes(cx),
        };
        let (title, about) = match self.part {
            Part::Pedagogy => {
                ("How Keating should teach you", "These are preferences, not a test. Keating follows them.")
            }
            part => {
                let title = PARTS.iter().find(|(known, ..)| *known == part).map_or("", |(.., title)| title);
                (title, "Every field is optional.")
            }
        };
        let id = PARTS.iter().find(|(known, ..)| *known == self.part).map_or("", |(_, id, _)| id);
        let page = crate::parts::landing(id, cx)
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .gap(rem(0.75))
            .child(div().child(heading(3, title, cx)).child(plain(about, cx)))
            .children(answers)
            .child(match &self.notice {
                Some((state, sentence)) => status(*state, sentence.clone(), cx).into_any_element(),
                None => saved_hint(cx).into_any_element(),
            });
        let view = cx.weak_entity();
        let clearing = self.is_clearing.then(|| {
            confirm(
                "clear",
                "Clear profile?",
                "Clear everything you have told Keating about yourself? This can’t be undone.",
                "Clear everything",
                move |is_sure, window, cx| {
                    view.update(cx, |page, cx| {
                        page.is_clearing = false;
                        if is_sure {
                            page.clear(window, cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        div()
            .flex()
            .gap(rem(0.8))
            .when(!has_outline, |this| this.flex_col())
            .child(self.outline(has_outline, cx))
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_w_0()
                    .gap(rem(0.8))
                    .when(!has_summary, |this| this.flex_col())
                    .child(page)
                    .child(self.summary(has_summary, cx)),
            )
            .children(clearing)
    }
}
