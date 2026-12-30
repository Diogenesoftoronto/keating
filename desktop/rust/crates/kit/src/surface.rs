//! Things that hold or show something: cards, bars, notes, meters, people.

use gpui::{
    AnyElement, App, Div, ElementId, Hsla, IntoElement, ParentElement, RenderOnce, Role, SharedString, StyleRefinement,
    Styled, Window, base, div, img, prelude::*, px, relative,
};
use smallvec::SmallVec;

use crate::{
    ActiveLook as _, AloudExt as _,
    dress::{BOLD, Dress as _, SEMIBOLD},
    glyph::{Glyph, icon},
    look::rem,
    words::{hint, named},
};

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Tone {
    #[default]
    Plain,
    Hard,
    Dashed,
    Wash,
}

/// A frame around things that belong together. It takes children and styles like a `div`.
#[derive(IntoElement)]
pub struct Card {
    tone: Tone,
    style: StyleRefinement,
    children: SmallVec<[AnyElement; 4]>,
}

pub fn card() -> Card {
    Card { tone: Tone::Plain, style: StyleRefinement::default(), children: SmallVec::new() }
}

impl Card {
    /// Stands out from the page with a hard shadow. One per page, for what matters most.
    pub fn hard(mut self) -> Self {
        self.tone = Tone::Hard;
        self
    }

    /// A place where something can be put or will appear.
    pub fn dashed(mut self) -> Self {
        self.tone = Tone::Dashed;
        self
    }

    /// Chosen, or good news.
    pub fn wash(mut self) -> Self {
        self.tone = Tone::Wash;
        self
    }
}

impl Styled for Card {
    fn style(&mut self) -> &mut StyleRefinement {
        &mut self.style
    }
}

impl ParentElement for Card {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(children);
    }
}

impl RenderOnce for Card {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let mut card = div()
            .flex()
            .flex_col()
            .min_w_0()
            .gap(rem(0.2885))
            .py(rem(0.5769))
            .px(rem(0.6731))
            .framed(if self.tone == Tone::Hard { of.line_strong } else { of.line })
            .bg(if self.tone == Tone::Wash { of.wash } else { of.card })
            .text_color(of.ink)
            .when(self.tone == Tone::Dashed, |this| this.border_dashed())
            .when(self.tone == Tone::Hard, |this| this.border(px(1.5)).raised(cx))
            .children(self.children);
        gpui::Refineable::refine(card.style(), &self.style);
        card
    }
}

/// A key on the keyboard: `key("Esc", cx)`.
pub fn key(name: impl Into<SharedString>, cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex_none()
        .px(rem(0.1923))
        .py(px(1.0))
        .border_1()
        .border_color(of.line)
        .rounded(px(3.0))
        .bg(of.paper)
        .text_color(of.ink_faint)
        .mono(0.4567, cx)
        .line_height(relative(1.3))
        .child(name.into())
}

/// A remark under something, with an icon in front.
pub fn note(remark: impl Into<SharedString>, cx: &App) -> Div {
    remark_with(Glyph::Bulb, cx.colours().ink_soft, crate::words(remark).flex_1().min_w_0(), cx)
}

/// A remark that the learner should not overlook.
pub fn warning(remark: impl Into<SharedString>, cx: &App) -> Div {
    remark_with(Glyph::Alert, cx.colours().amber, crate::words(remark).flex_1().min_w_0(), cx)
}

/// What went wrong with something that the learner did. A screen reader says it at once.
pub fn alarm(trouble: impl Into<SharedString>, cx: &App) -> Div {
    let trouble = crate::words(trouble).role(Role::Alert).flex_1().min_w_0().aloud_at_once();
    remark_with(Glyph::Alert, cx.colours().amber, trouble, cx)
}

fn remark_with(glyph: Glyph, colour: Hsla, words: impl IntoElement, cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex()
        .items_start()
        .gap(rem(0.3365))
        .pt(rem(0.4327))
        .border_t_1()
        .border_color(of.line_soft)
        .ui(0.5529, cx)
        .line_height(relative(1.45))
        .text_color(of.ink_soft)
        .child(div().flex_none().mt(px(2.0)).text_color(colour).child(icon(glyph)))
        .child(words)
}

/// How things stand, as a small shape that can be told apart without its colour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Good,
    Attention,
    Idle,
    Bad,
}

pub fn status_dot(status: Status, cx: &App) -> AnyElement {
    let of = cx.colours();
    let size = rem(0.2885);
    match status {
        Status::Good => div().flex_none().size(size).rounded_full().bg(of.green).into_any_element(),
        Status::Attention => icon(Glyph::Alert).size(9.0).into_any_element(),
        Status::Idle => div().flex_none().size(size).rounded(px(1.0)).bg(of.ink_faint).into_any_element(),
        Status::Bad => div().flex_none().text_color(of.red).child(icon(Glyph::X).size(9.0)).into_any_element(),
    }
}

/// How much of something is done, from 0 to `max`. `colour` is one of the look's.
pub fn meter(label: impl Into<SharedString>, value: f32, max: f32, colour: Hsla, cx: &App) -> impl IntoElement {
    let label = label.into();
    let share = if max > 0.0 { (value / max).clamp(0.0, 1.0) } else { 0.0 };
    base::Progress::new(ElementId::Name(format!("meter {label}").into()))
        .accessibility_label(label)
        .value(share * 100.0)
        .flex_1()
        .h(rem(0.2885))
        .min_w(rem(1.4423))
        .overflow_hidden()
        .bg(cx.colours().paper_deep)
        .child(div().h_full().w(relative(share)).bg(colour))
}

/// Somebody's picture, or the first letter of their name.
pub fn avatar(
    name: impl Into<SharedString>,
    picture: Option<gpui::ImageSource>,
    web: f32,
    cx: &App,
) -> impl IntoElement {
    let (name, of) = (name.into(), cx.colours());
    let letter = name.trim().chars().next().map(|letter| letter.to_uppercase().to_string()).unwrap_or_default();
    named(ElementId::Name(format!("avatar {name}").into()), gpui::Role::Image, name)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(rem(web))
        .border_1()
        .border_color(of.line_strong)
        .rounded(px(3.0))
        .overflow_hidden()
        .bg(of.card)
        .text_color(of.ink)
        .mono(web * 0.4545, cx)
        .font_weight(BOLD)
        .map(|this| match picture {
            Some(picture) => this.child(img(picture).size_full().object_fit(gpui::ObjectFit::Cover)),
            None => this.child(letter),
        })
}

/// Facts in two columns: a small name and what it is.
pub fn facts(facts: impl IntoIterator<Item = (impl Into<SharedString>, impl IntoElement)>, cx: &App) -> Div {
    let of = cx.colours();
    let row = |(name, fact): (SharedString, AnyElement)| {
        div()
            .flex()
            .gap(rem(0.5769))
            .child(
                div()
                    .flex_none()
                    .w(rem(4.6))
                    .pt(px(2.0))
                    .mono(0.4808, cx)
                    .text_color(of.ink_faint)
                    .child(crate::words(name)),
            )
            .child(div().flex_1().min_w_0().child(fact))
    };
    div()
        .flex()
        .flex_col()
        .gap(rem(0.1923))
        .ui(0.5769, cx)
        .line_height(relative(1.45))
        .children(facts.into_iter().map(|(name, fact)| row((name.into(), fact.into_any_element()))))
}

/// The bar at the top of a page: a way back, what this is, and what can be done.
#[derive(IntoElement)]
pub struct AppBar {
    title: SharedString,
    subtitle: Option<SharedString>,
    start: Vec<AnyElement>,
    children: SmallVec<[AnyElement; 4]>,
}

pub fn app_bar(title: impl Into<SharedString>) -> AppBar {
    AppBar { title: title.into(), subtitle: None, start: Vec::new(), children: SmallVec::new() }
}

impl AppBar {
    pub fn subtitle(mut self, subtitle: impl Into<SharedString>) -> Self {
        self.subtitle = Some(subtitle.into());
        self
    }

    /// In front of the title: the way back, a button for the sidebar.
    pub fn start(mut self, element: impl IntoElement) -> Self {
        self.start.push(element.into_any_element());
        self
    }
}

impl ParentElement for AppBar {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(children);
    }
}

impl RenderOnce for AppBar {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let title = crate::heading(1, self.title, cx).ui(0.649, cx).font_weight(SEMIBOLD).truncate();
        div()
            .flex()
            .flex_none()
            .items_center()
            .h(rem(2.2115))
            .gap(rem(0.3846))
            .px(rem(0.5769))
            .border_b(px(1.5))
            .border_color(of.line_strong)
            .bg(of.paper)
            .text_color(of.ink)
            .children(self.start)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .line_height(relative(1.25))
                    .child(title)
                    .children(self.subtitle.map(|subtitle| hint(subtitle, cx).text_size(rem(0.4808)).truncate())),
            )
            .child(div().flex().flex_none().items_center().gap(rem(0.3846)).children(self.children))
    }
}

/// A second bar under the first, for what changes with the page.
pub fn sub_bar(cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex()
        .flex_none()
        .items_center()
        .h(rem(1.8269))
        .gap(rem(0.4808))
        .px(rem(0.5769))
        .border_b_1()
        .border_color(of.line)
        .bg(of.paper)
        .text_color(of.ink)
}
