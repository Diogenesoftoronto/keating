//! Plain text that a screen reader finds as well.

use gpui::{
    App, Div, ElementId, FontWeight, Role, SharedString, Stateful, TestSupportExt as _, div, prelude::*, relative,
};

use crate::{ActiveLook as _, dress::Dress as _, look::rem};

/// An element with a role and a name, for screen readers and for tests.
pub type Named = gpui::base::ObservedElement<Stateful<Div>>;

/// A box that a screen reader announces with this name. Tests find it by the same name; a plain `div` they cannot
/// see. The controls of this kit have their names already.
pub fn named(id: impl Into<ElementId>, role: Role, name: impl Into<SharedString>) -> Named {
    div().id(id).test_support().role(role).aria_label(name)
}

fn id(kind: &str, words: &SharedString) -> ElementId {
    ElementId::Name(format!("{kind} {words}").into())
}

/// A sentence or two, in the size of ordinary text. It wears the styles you give it.
pub fn words(words: impl Into<SharedString>) -> Named {
    let words = words.into();
    named(id("words", &words), Role::Label, words.clone()).child(words)
}

/// The title of a part of the page. The level says how deep the part lies: 1 for the page itself.
pub fn heading(level: usize, title: impl Into<SharedString>, cx: &App) -> Named {
    let title = title.into();
    let size = match level {
        1 => 0.95,
        2 => 0.7692,
        _ => 0.649,
    };
    named(id("heading", &title), Role::Heading, title.clone())
        .aria_level(level)
        .ui(size, cx)
        .font_weight(FontWeight::SEMIBOLD)
        .line_height(relative(1.3))
        .child(title)
}

/// The one large headline a page may have.
pub fn headline(title: impl Into<SharedString>, cx: &App) -> Named {
    let weight = if cx.look().choices.dyslexia_font { FontWeight::BOLD } else { FontWeight::NORMAL };
    heading(1, title, cx)
        .font_family(cx.look().fonts.broadside.clone())
        .font_weight(weight)
        .text_size(rem(1.9))
        .line_height(relative(0.98))
}

/// A question that the tutor asks the learner, written with the pen.
pub fn question(asked: impl Into<SharedString>, cx: &App) -> Named {
    let look = cx.look();
    let weight = match () {
        () if look.choices.dyslexia_font => FontWeight::BOLD,
        () if look.choices.high_contrast => FontWeight::SEMIBOLD,
        () => FontWeight::NORMAL,
    };
    words(asked)
        .font_family(look.fonts.margin.clone())
        .font_weight(weight)
        .text_size(rem(0.95))
        .line_height(relative(1.3))
}

/// Small green capitals above a title or a card.
pub fn eyebrow(label: impl Into<SharedString>, cx: &App) -> Named {
    let label = label.into();
    named(id("eyebrow", &label), Role::Label, label.clone())
        .mono(0.4567, cx)
        .font_weight(FontWeight::BOLD)
        .text_color(cx.colours().green_deep)
        .child(SharedString::from(label.to_uppercase()))
}

/// A short remark in small faint letters, such as the hint under a field.
pub fn hint(remark: impl Into<SharedString>, cx: &App) -> Named {
    words(remark).mono(0.5048, cx).text_color(cx.colours().ink_faint).line_height(relative(1.45))
}
