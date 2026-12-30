//! How Keating should teach: a few answers on one page, all of them optional.

use gpui::{
    AnyElement, App, Context, Div, SharedString, Window, component::input::InputState, div, prelude::*, relative,
};
use keating_contracts::profile::Profile;
use keating_frame::{AGES, LANGUAGES, change_profile, profile};
use keating_kit::{
    ActiveLook as _, Dress as _, button, chip, choice, dress, hint, note, rem, segmented, select, text_field, words,
};

use super::FirstRun;

const NOT_ANSWERED: &str = "Not answered";
/// Stands in the list of languages for one that is not in it.
const OTHER: &str = "other";

/// A question about teaching: the field of the profile, the words for the learner, and the answers.
type Question = (&'static str, &'static str, &'static [(&'static str, &'static str)]);

const TEACHING: [Question; 3] = [
    (
        "socraticIntensity",
        "How much should Keating ask before it tells?",
        &[("light", "Mostly explain"), ("balanced", "A balance"), ("deep", "Keep asking")],
    ),
    (
        "hintLevel",
        "When you are stuck",
        &[("minimal", "Let me struggle"), ("moderate", "Nudge me"), ("generous", "Clear hint")],
    ),
    ("tone", "Tone", &[("warm", "Warm"), ("neutral", "Neutral"), ("direct", "Direct"), ("playful", "Playful")]),
];
const EASIER: [(&str, &str); 6] = [
    ("plainLanguage", "Plain language"),
    ("screenReader", "Screen reader"),
    ("captionsPreferred", "Captions"),
    ("dyslexiaFriendlyFont", "Dyslexia-friendly reading and speech"),
    ("reduceMotion", "Reduce motion"),
    ("highContrast", "Higher contrast"),
];
const SIZES: [(&str, &str); 3] = [("default", "Default"), ("large", "Large"), ("larger", "Larger")];

/// The answers about teaching in the learner's own words.
pub(super) fn teaching(profile: &Profile) -> impl Iterator<Item = &'static str> {
    TEACHING
        .into_iter()
        .filter_map(|(field, _, answers)| Some(answers.iter().find(|(value, _)| *value == profile.text(field))?.1))
}

/// A choice counts at once, also for how this page looks.
fn answer(field: &'static str, value: impl Into<serde_json::Value>, cx: &mut App) {
    change_profile(|profile| profile.set(field, value), cx);
}

fn label(asked: &'static str, cx: &App) -> Div {
    div().ui(0.64, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.35)).child(asked)
}

fn under(asked: &'static str, control: impl IntoElement, cx: &App) -> Div {
    div().flex().flex_col().items_start().gap(rem(0.25)).child(label(asked, cx)).child(control)
}

impl FirstRun {
    /// Opens the field for a language that the learner wrote themselves before.
    pub(super) fn open_language(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let known = profile(cx).text("explainInLanguage").to_owned();
        if !known.is_empty() && !LANGUAGES.contains(&known.as_str()) {
            self.language = Some(cx.new(|cx| InputState::new(window, cx).default_value(known)));
        }
    }

    fn choose_language(&mut self, chosen: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        self.language = (chosen == OTHER).then(|| {
            let field = cx.new(|cx| InputState::new(window, cx).placeholder("Yoruba"));
            field.update(cx, |field, cx| field.focus(window, cx));
            field
        });
        answer("explainInLanguage", if chosen == OTHER { "" } else { chosen }, cx);
        cx.notify();
    }

    fn called(&self, cx: &App) -> Div {
        const ASKED: &str = "What should Keating call you?";
        under(ASKED, div().w_full().child(text_field(ASKED, &self.name).bare()), cx)
    }

    /// Alternatives in a menu, of which none has to be chosen.
    fn listed(
        &self,
        field: &'static str,
        asked: &'static str,
        known: &[(&'static str, &'static str)],
        cx: &App,
    ) -> Div {
        let choices = [("", NOT_ANSWERED)].into_iter().chain(known.iter().copied());
        let choices = choices.map(|(value, name)| choice(value, name)).collect::<Vec<_>>();
        let answers = profile(cx);
        let now = known.iter().find(|(value, _)| *value == answers.text(field)).map_or("", |(value, _)| value);
        under(asked, select(field, asked, choices, now, move |value, _, cx| answer(field, value, cx)), cx)
    }

    fn languages(&self, cx: &mut Context<Self>) -> Div {
        const ASKED: &str = "Explain things in";
        let answers = profile(cx);
        let known = LANGUAGES.into_iter().find(|language| *language == answers.text("explainInLanguage"));
        let now = if self.language.is_some() { OTHER } else { known.unwrap_or("") };
        let choices =
            [choice("", NOT_ANSWERED)].into_iter().chain(LANGUAGES.map(|language| choice(language, language)));
        let choices = choices.chain([choice(OTHER, "Another language…")]).collect::<Vec<_>>();
        let view = cx.weak_entity();
        let menu = select("explainInLanguage", ASKED, choices, now, move |chosen, window, cx| {
            view.update(cx, |first, cx| first.choose_language(chosen, window, cx)).ok();
        });
        let other = self
            .language
            .as_ref()
            .map(|field| div().w_full().child(text_field("Explain things in (other)", field).bare()));
        under(ASKED, menu, cx).children(other)
    }

    pub(super) fn you(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let answers = profile(cx);
        let half = || div().flex_1().min_w(rem(9.0));
        let teaching = TEACHING.map(|(field, asked, known)| {
            let now = known.iter().find(|(value, _)| *value == answers.text(field)).map_or("", |(value, _)| value);
            let clear = (!now.is_empty()).then(|| {
                button(SharedString::from(format!("clear {field}")), "Clear")
                    .named(format!("Clear {asked}"))
                    .ghost()
                    .small()
                    .on_click(move |_, window, cx| {
                        // The button goes away, and the keyboard goes on to the answers.
                        window.focus_next(cx);
                        answer(field, "", cx);
                    })
            });
            let choices = known.iter().map(|(value, name)| choice(*value, *name)).collect::<Vec<_>>();
            div()
                .flex()
                .flex_col()
                .gap(rem(0.25))
                .child(
                    div().flex().items_center().gap(rem(0.3)).min_h(rem(1.1)).child(label(asked, cx)).children(clear),
                )
                .child(segmented(field, asked, choices, now, move |value, _, cx| answer(field, value, cx)).wrapping())
        });
        let easier = EASIER.map(|(field, name)| {
            chip(field, name).chosen(answers.is(field)).on_change(move |is_on, _, cx| answer(field, is_on, cx))
        });
        let is_child = answers.text("ageBand") == "under-13";
        div()
            .flex()
            .flex_col()
            .gap(rem(0.7))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_start()
                    .gap(rem(0.48))
                    .child(half().child(self.called(cx)))
                    .child(half().child(self.languages(cx))),
            )
            .children(teaching)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.3))
                    .child(label("Anything that would make this easier?", cx))
                    .child(div().flex().flex_wrap().gap(rem(0.3)).children(easier)),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_start()
                    .gap(rem(0.48))
                    .child(half().child(self.listed("textScale", "Text size", &SIZES, cx)))
                    .child(half().child(self.listed("ageBand", "Age range", &AGES, cx))),
            )
            .child(hint(
                "The age is a range, never a birth date. It helps pick examples and vocabulary. It never changes how \
                 much Keating expects of you.",
                cx,
            ))
            .when(is_child, |this| {
                let sentence = "Keating is built for independent study. If you are under 13, please set it up with a \
                                parent, guardian or teacher.";
                this.child(note(sentence, cx))
            })
            .child(
                words("Pronouns, schedule and interests are in Settings, under Learning.")
                    .ui(0.56, cx)
                    .text_color(of.ink_soft),
            )
            .into_any_element()
    }
}
