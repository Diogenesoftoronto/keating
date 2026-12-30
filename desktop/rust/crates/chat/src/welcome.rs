//! What stands on the page before the first question.

use std::{
    collections::HashMap,
    hash::{BuildHasher as _, RandomState},
    sync::LazyLock,
};

use gpui::{Context, IntoElement, SharedString, base, div, prelude::*, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, headline, rem, words};
use serde::Deserialize;

use crate::Chat;

/// How many suggestions the ordinary lesson begins with.
const FIRST: usize = 6;

#[derive(Clone, Debug)]
pub struct Welcome {
    pub title: SharedString,
    pub description: SharedString,
    pub starters: Vec<Starter>,
}

/// A question to begin with.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Starter {
    /// What it is good for, such as "Predict". It stands above it.
    pub label: SharedString,
    pub text: SharedString,
    /// What to expect, in a few words.
    pub detail: Option<SharedString>,
    /// Keeps suggestions apart that are about the same.
    pub domain: SharedString,
}

impl Starter {
    pub fn new(label: impl Into<SharedString>, text: impl Into<SharedString>, detail: impl Into<SharedString>) -> Self {
        Self { label: label.into(), text: text.into(), detail: Some(detail.into()), domain: SharedString::default() }
    }
}

/// The web app's own suggestions, recorded by `desktop/scripts/record-prompts.ts`.
static POOL: LazyLock<Vec<Starter>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../contract/prompts/starters.json")).expect("the starters are a list")
});

/// The first suggestion about each of these fields of knowledge.
pub fn starters_about(domains: &[&str]) -> impl Iterator<Item = &'static Starter> {
    domains.iter().filter_map(|domain| POOL.iter().find(|starter| starter.domain == *domain))
}

impl Welcome {
    /// The page of an ordinary lesson, with suggestions from all over the world of learning.
    pub(crate) fn of_a_lesson() -> Self {
        Self {
            title: "What do you want to understand?".into(),
            description:
                "Ask in your own words or choose a starting point. Keating will begin from what you already know."
                    .into(),
            starters: pick(&POOL, FIRST, &[]),
        }
    }

    /// Other suggestions than the ones that are shown.
    pub(crate) fn refresh(&mut self) {
        self.starters = pick(&POOL, FIRST, &self.starters);
    }
}

/// Some of the suggestions, by chance. Every field of knowledge has its turn before one has a second.
fn pick(pool: &[Starter], count: usize, without: &[Starter]) -> Vec<Starter> {
    let chance = RandomState::new();
    let mut left: Vec<_> = pool.iter().filter(|one| without.iter().all(|shown| shown.text != one.text)).collect();
    left.sort_by_cached_key(|starter| chance.hash_one(&starter.text));
    let mut turns = HashMap::new();
    left.sort_by_cached_key(|starter| {
        let turn = turns.entry(starter.domain.clone()).or_insert(0);
        *turn += 1;
        *turn
    });
    left.into_iter().take(count).cloned().collect()
}

/// Draws it. `can_change` offers other suggestions.
pub(crate) fn welcome(welcome: &Welcome, is_beside: bool, cx: &mut Context<Chat>) -> impl IntoElement + use<> {
    let of = cx.colours();
    let starters = welcome.starters.iter().enumerate().map(|(index, starter)| {
        let text = starter.text.clone();
        base::Button::new(("starter", index))
            .accessibility_label(format!("{}: {text}", starter.label))
            .flex_1()
            .min_w(rem(8.4))
            .flex_col()
            .items_start()
            .justify_start()
            .gap(rem(0.2))
            .p(rem(0.6))
            .framed(of.line)
            .bg(of.card)
            .hover(|style| style.border_color(of.green_deep))
            .focus_visible(|style| style.focus_line(cx))
            .cursor_pointer()
            .on_click(cx.listener(move |chat, _, window, cx| chat.ask(&text, Vec::new(), window, cx)))
            .child(div().mono(0.5, cx).text_color(of.ink_soft).child(starter.label.to_uppercase()))
            .child(div().w_full().ui(0.68, cx).line_height(relative(1.4)).child(starter.text.clone()))
            .children(starter.detail.clone().map(|detail| {
                div().w_full().ui(0.5769, cx).line_height(relative(1.4)).text_color(of.ink_soft).child(detail)
            }))
    });
    let starters: Vec<_> = starters.collect();
    let foot = (!is_beside).then(|| {
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(rem(0.4))
            .child(
                button("other-starters", "Other suggestions")
                    .ghost()
                    .small()
                    .glyph(Glyph::Refresh)
                    .on_click(cx.listener(|chat, _, _, cx| chat.refresh_welcome(cx))),
            )
            .child(words("Keating won't give you the answer. That's the point.").mono(0.52, cx).text_color(of.ink_soft))
    });
    let title = if is_beside {
        words(welcome.title.clone()).font_weight(dress::SEMIBOLD).ui(1.0, cx).line_height(relative(1.25))
    } else {
        headline(welcome.title.clone(), cx)
    };
    div()
        .w_full()
        .max_w(rem(32.0))
        .flex()
        .flex_col()
        .gap(rem(0.65))
        .child(title.text_center())
        .child(
            words(welcome.description.clone())
                .ui(0.7, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft)
                .text_center(),
        )
        .child(div().flex().flex_wrap().gap(rem(0.35)).children(starters))
        .children(foot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_suggestions_are_about_different_things() {
        let shown = pick(&POOL, FIRST, &[]);
        let mut domains: Vec<_> = shown.iter().map(|starter| starter.domain.clone()).collect();
        domains.sort();
        domains.dedup();
        assert_eq!((shown.len(), domains.len()), (FIRST, FIRST));
        let others = pick(&POOL, FIRST, &shown);
        assert!(others.iter().all(|other| shown.iter().all(|starter| starter.text != other.text)));
    }
}
