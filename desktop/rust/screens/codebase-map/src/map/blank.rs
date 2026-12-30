//! The map without its names. The learner puts them back from memory.

use std::collections::HashMap;

use gpui::{AnyElement, Context, IntoElement, Role, SharedString, div, prelude::*, px, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress, eyebrow, named, rem, words};
use keating_screen_codebases::dress::{Reading as _, title};
use serde_json::json;

use super::{
    MapPage,
    data::{Level, Mode},
};

/// What belongs to one level only, and is forgotten on the way to another.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Attempt {
    pub is_open: bool,
    /// The name chosen for each box.
    pub chosen: HashMap<String, String>,
    pub is_graded: bool,
    /// The answers have been on screen, so another try says nothing new about what the learner knows.
    pub was_told: bool,
}

impl Default for Attempt {
    fn default() -> Self {
        Self { is_open: true, chosen: HashMap::new(), is_graded: false, was_told: false }
    }
}

impl Attempt {
    fn right(&self, level: &Level) -> usize {
        level.boxes.iter().filter(|part| self.chosen.get(&part.id) == Some(&part.name)).count()
    }

    /// The same for the tutor.
    pub fn says(&self, level: &Level) -> String {
        if self.is_graded {
            let total = level.blank.as_ref().map_or(0, |blank| blank.names.len());
            let right = self.right(level);
            return format!("They put the names back on the map from memory and got {right} of {total} right.");
        }
        "The names are off the map and they are putting them back from memory. Help them think, but name no part of it."
            .into()
    }

    /// Which names are still to be placed. Two parts can have the same.
    fn left(&self, names: &[String]) -> Vec<bool> {
        let mut placed: Vec<_> = self.chosen.values().collect();
        names
            .iter()
            .map(|name| match placed.iter().position(|one| *one == name) {
                Some(at) => {
                    placed.swap_remove(at);
                    false
                }
                None => true,
            })
            .collect()
    }
}

impl MapPage {
    pub(super) fn choose_name(&mut self, part: &str, name: Option<String>, cx: &mut Context<Self>) {
        let Some(blank) = &mut self.blank else { return };
        match name {
            Some(name) => blank.chosen.insert(part.to_owned(), name),
            None => blank.chosen.remove(part),
        };
        cx.notify();
    }

    fn grade(&mut self, cx: &mut Context<Self>) {
        let Some(shown) = self.shown.clone() else { return };
        let Some((blank, names)) = self.blank.as_mut().zip(shown.level.blank.as_ref()) else { return };
        let credit = blank.right(&shown.level) as f32 / names.names.len().max(1) as f32;
        let counts = !blank.was_told;
        (blank.is_graded, blank.was_told) = (true, true);
        if counts {
            let id = &shown.level.id;
            let question = format!("map:{}", if id.is_empty() { "." } else { id });
            self.study.update(cx, |study, cx| study.did(json!({ "question": question, "credit": credit }), cx));
        }
        self.tell(cx);
        cx.notify();
    }

    /// The names waiting to be put back, and how it went.
    pub(super) fn blank_note(&self, level: &Level, attempt: &Attempt, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let names = level.blank.as_ref().map(|blank| blank.names.clone()).unwrap_or_default();
        let (right, total) = (attempt.right(level), names.len());
        let is_all = right == total;
        let heading = match (attempt.is_graded, is_all) {
            (true, true) => "Every part in its place".to_owned(),
            (true, false) => format!("{right} of {total} in place"),
            _ => "Which part is which?".to_owned(),
        };
        let why = match (attempt.is_graded, is_all) {
            (true, true) => {
                "You can find your way around this level without the labels. It comes back in a few days, to see \
                 whether that lasts."
            }
            (true, false) => {
                "The names are back on the map, with yours beside the ones that were off. Look at what the arrows \
                 into those parts have in common, then try again."
            }
            _ => {
                "The names are off the map. What each part does, how much it holds and what leans on it are still \
                 there. Point at a part to see what is taken from it."
            }
        };
        let faint = (!attempt.is_graded && attempt.was_told).then(|| {
            words(
                "You have just seen the names, so this try is for practice. The next one that counts is when you \
                 come back.",
            )
            .ui(0.5529, cx)
            .line_height(relative(1.5))
            .text_color(of.ink_faint)
        });
        let left = attempt.left(&names);
        let count = left.iter().filter(|is_left| **is_left).count();
        let tray =
            (!attempt.is_graded).then(|| {
                let names = names.iter().zip(&left).enumerate().map(|(index, (name, is_left))| {
                    let says = if *is_left { name.clone() } else { format!("{name}, placed") };
                    named(("name", index), Role::ListItem, says)
                        .px(rem(0.34))
                        .py(rem(0.1))
                        .border_1()
                        .border_color(of.line)
                        .rounded(px(3.0))
                        .code(0.5529, cx)
                        .map(|this| match is_left {
                            true => this.bg(of.card),
                            false => this.border_dashed().text_color(of.ink_faint).line_through(),
                        })
                        .child(name.clone())
                });
                let head = div()
                    .flex()
                    .items_baseline()
                    .gap(rem(0.3))
                    .mono(0.5048, cx)
                    .font_weight(dress::SEMIBOLD)
                    .text_color(of.ink_soft)
                    .child("Names to place")
                    .child(div().font_weight(gpui::FontWeight::NORMAL).child(count.to_string()));
                let names: Vec<_> = names.collect();
                div().flex().flex_col().gap(rem(0.3)).child(head).child(
                    named("tray", Role::List, "Names to place").flex().flex_wrap().gap(rem(0.24)).children(names),
                )
            });
        let leave = |id: &'static str, label: &'static str| {
            button(id, label).small().on_click(cx.listener(|page, _, _, cx| page.show(Mode::Links, cx)))
        };
        let actions = div().flex().flex_wrap().gap(rem(0.3846));
        let actions = if attempt.is_graded {
            actions.child(leave("back-to-map", "Back to the map").primary()).when(!is_all, |this| {
                this.child(button("again", "Try again").small().glyph(Glyph::Refresh).on_click(cx.listener(
                    |page, _, _, cx| {
                        page.show(Mode::Blank, cx);
                    },
                )))
            })
        } else {
            actions
                .child(
                    button("check", "Check")
                        .small()
                        .primary()
                        .glyph(Glyph::Check)
                        .disabled(count == total)
                        .on_click(cx.listener(|page, _, _, cx| page.grade(cx))),
                )
                .child(leave("show-names", "Show the names").ghost())
        };
        // A verdict is said by itself when it comes.
        let verdict = named("verdict", Role::Status, SharedString::from(heading.clone()));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .child(eyebrow("From memory", cx))
            .child(if attempt.is_graded {
                verdict.child(title(3, heading, 0.9135, cx)).into_any_element()
            } else {
                title(3, heading, 0.9135, cx).into_any_element()
            })
            .child(words(why).reading(0.7212, cx).line_height(relative(1.55)))
            .children(faint)
            .children(tray)
            .child(actions)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_parts_can_have_the_same_name() {
        let names = ["index.ts", "index.ts", "core"].map(str::to_owned);
        let mut attempt = Attempt::default();
        assert_eq!(attempt.left(&names), [true, true, true]);
        attempt.chosen.insert("a".into(), "index.ts".into());
        assert_eq!(attempt.left(&names), [false, true, true]);
        attempt.chosen.insert("b".into(), "index.ts".into());
        assert_eq!(attempt.left(&names), [false, false, true]);
    }
}
