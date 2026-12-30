//! Small pieces that the activities share.

use gpui::{
    AnyElement, App, Context, Div, ElementId, EventEmitter, Hsla, IntoElement, RenderOnce, Role, SharedString, Window,
    base, div, prelude::*, relative,
};
use keating_contracts::activity::Deed;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Named, button, dress, glyph, heading, icon, named, rem};

use crate::Act;

/// A ground that lies deeper than the paper, to write on or for plain text.
pub(crate) fn well(cx: &App) -> Div {
    div().px(rem(0.43)).py(rem(0.3)).rounded(rem(0.1923)).bg(cx.colours().paper_deep)
}

/// A small fact at the side or in the foot, such as `2 of 5`.
pub(crate) fn fact(words: impl Into<SharedString>, cx: &App) -> Named {
    keating_kit::words(words).mono(0.5, cx).text_color(cx.colours().ink_soft)
}

/// How something stands, with a small square of its colour in front.
pub(crate) fn state(words: impl Into<SharedString>, colour: Hsla, cx: &App) -> Named {
    let words = words.into();
    named(ElementId::Name(format!("state {words}").into()), Role::Status, words.clone())
        .flex()
        .items_center()
        .gap(rem(0.24))
        .mono(0.5, cx)
        .text_color(colour)
        .child(div().flex_none().size(rem(0.24)).bg(colour))
        .child(words)
}

/// Says that the learner's work is kept.
pub(crate) fn kept(words: impl Into<SharedString>, cx: &App) -> Named {
    state(words, cx.colours().green_deep, cx)
}

/// Puts a part among the learner's materials, or says that it is there.
pub(crate) fn saving<V: EventEmitter<Act>>(
    node: &str,
    title: &str,
    is_saved: bool,
    is_open: bool,
    cx: &Context<V>,
) -> AnyElement {
    if is_saved {
        return kept("Saved to Materials", cx).into_any_element();
    }
    let act = Act { node: node.to_owned(), deed: Deed::SaveArtifact, sentence: format!("Saved {title}") };
    button("save", "Save to Materials")
        .small()
        .glyph(Glyph::Save)
        .disabled(!is_open)
        .on_click(cx.listener(move |_, _, _, cx| cx.emit(act.clone())))
        .into_any_element()
}

/// The last page of an activity: that it is done, and what came of it.
pub(crate) fn finished(title: &'static str, detail: impl Into<SharedString>, cx: &App) -> Named {
    let (of, detail) = (cx.colours(), detail.into());
    named(title, Role::Status, format!("{title}. {detail}"))
        .flex()
        .items_center()
        .gap(rem(0.3))
        .p(rem(0.3))
        .child(div().flex_none().text_color(of.green_deep).child(icon(Glyph::Check).size(22.0)))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(div().ui(0.67, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.4)).child(title))
                .child(div().ui(0.6, cx).line_height(relative(1.45)).text_color(of.ink_soft).child(detail)),
        )
}

/// The title of a part, with an icon in front and something small at its end.
pub(crate) fn part_title(glyph: Glyph, title: impl Into<SharedString>, end: Option<String>, cx: &App) -> Div {
    title_row(glyph, heading(4, title, cx), end, cx)
}

/// The same above a field. The field says the name itself, so a screen reader does not hear it twice.
pub(crate) fn field_title(glyph: Glyph, title: impl Into<SharedString>, end: Option<String>, cx: &App) -> Div {
    title_row(glyph, div().ui(0.625, cx).font_weight(dress::SEMIBOLD).child(title.into()), end, cx)
}

fn title_row(glyph: Glyph, title: impl IntoElement + Styled, end: Option<String>, cx: &App) -> Div {
    div()
        .group(glyph::HOST)
        .flex()
        .items_center()
        .gap(rem(0.3))
        .child(div().flex_none().text_color(cx.colours().green_deep).child(icon(glyph).size(13.0)))
        .child(title.flex_1().min_w_0().text_size(rem(0.625)).line_height(relative(1.4)))
        .children(end.map(|end| fact(end, cx).flex_none()))
}

/// A question in a list of all of them, with words that say how it stands. A press leads to it.
pub(crate) fn question_row(
    index: usize,
    title: SharedString,
    marks: impl IntoIterator<Item = (&'static str, Hsla)>,
    cx: &App,
) -> base::Button {
    let of = cx.colours();
    let marks: Vec<_> = marks.into_iter().collect();
    let said = marks.iter().map(|(word, _)| *word).collect::<Vec<_>>().join(", ");
    base::Button::new(("question", index))
        .accessibility_label(format!("Question {}, {said}: {title}", index + 1))
        .justify_start()
        .gap(rem(0.34))
        .py(rem(0.3))
        .px(rem(0.1))
        .border_t_1()
        .border_color(of.line_soft)
        .ui(0.6, cx)
        .line_height(relative(1.45))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.inner_focus_line(of.green_deep))
        .child(div().flex_none().w(rem(0.95)).mono(0.5, cx).text_color(of.ink_soft).child(format!("{}.", index + 1)))
        .child(div().flex_1().min_w_0().truncate().child(title))
        .children(
            marks.into_iter().map(|(word, colour)| div().flex_none().mono(0.5, cx).text_color(colour).child(word)),
        )
}

type OnTick = Box<dyn Fn(&mut Window, &mut App)>;

/// A step to tick off, with its words and what stands under them.
#[derive(IntoElement)]
pub(crate) struct Step {
    id: ElementId,
    title: SharedString,
    detail: Option<SharedString>,
    is_strong: bool,
    is_done: bool,
    is_locked: bool,
    on_tick: Option<OnTick>,
}

pub(crate) fn step(id: impl Into<ElementId>, title: impl Into<SharedString>) -> Step {
    Step {
        id: id.into(),
        title: title.into(),
        detail: None,
        is_strong: false,
        is_done: false,
        is_locked: false,
        on_tick: None,
    }
}

impl Step {
    pub fn detail(mut self, detail: Option<impl Into<SharedString>>) -> Self {
        self.detail = detail.map(Into::into);
        self
    }

    pub fn strong(mut self) -> Self {
        self.is_strong = true;
        self
    }

    pub fn done(mut self, is_done: bool) -> Self {
        self.is_done = is_done;
        self
    }

    pub fn locked(mut self, is_locked: bool) -> Self {
        self.is_locked = is_locked;
        self
    }

    pub fn on_tick(mut self, act: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        self.on_tick = Some(Box::new(act));
        self
    }
}

impl RenderOnce for Step {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let (edge, ground) = if self.is_done { (of.green_deep, of.green_deep) } else { (of.ink_soft, of.paper) };
        base::Checkbox::new(self.id)
            .accessibility_label(self.title.clone())
            .checked(self.is_done)
            .disabled(self.is_locked)
            .flex()
            .flex_1()
            .min_w_0()
            .items_start()
            .gap(rem(0.36))
            .py(rem(0.32))
            .px(rem(0.2))
            .ui(0.6, cx)
            .line_height(relative(1.45))
            .when(!self.is_locked, |this| this.cursor_pointer().hover(|style| style.bg(of.wash)))
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .when_some(self.on_tick, |this, act| this.on_change(move |_, _, window, cx| act(window, cx)))
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .mt(rem(0.1))
                    .size(rem(0.673))
                    .border_1()
                    .border_color(edge)
                    .rounded(gpui::px(2.0))
                    .bg(ground)
                    .text_color(of.paper)
                    .when(self.is_locked && !self.is_done, |this| this.opacity(0.55))
                    .when(self.is_done, |this| this.child(icon(Glyph::Check).size(11.0).inverse(true))),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(
                        div().when(self.is_strong, |this| this.font_weight(dress::SEMIBOLD)).child(self.title.clone()),
                    )
                    .children(self.detail.map(|detail| {
                        div().mono(0.5, cx).line_height(relative(1.5)).text_color(of.ink_soft).child(detail)
                    })),
            )
    }
}
