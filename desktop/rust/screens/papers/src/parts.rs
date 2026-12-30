//! Small parts that the views of a paper share.

use std::rc::Rc;

use gpui::{
    App, Div, ElementId, Entity, Focusable as _, IntoElement, RenderOnce, SharedString, Window, base,
    component::{
        Sizable as _,
        input::{Textarea, TextareaState},
    },
    div,
    prelude::*,
    px, relative,
};
use keating_contracts::paper::{Passage, Summary};
use keating_frame::browse;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Named, dress::SEMIBOLD, icon, rem, words};

use crate::{
    desk::{Desk, Target, Wish},
    set::readable,
};

pub(crate) fn plural(count: usize, one: &str) -> String {
    format!("{count} {one}{}", if count == 1 { "" } else { "s" })
}

/// How far the learner is with a paper, on its card.
pub(crate) fn said(summary: &Summary) -> String {
    let parts = [
        (summary.sections > 0).then(|| format!("{} of {}", summary.read, plural(summary.sections, "section"))),
        (summary.answered > 0).then(|| format!("{} of {} right", summary.right, plural(summary.answered, "answer"))),
        (summary.due > 0).then(|| format!("{} due", summary.due)),
    ];
    parts.into_iter().flatten().collect::<Vec<_>>().join(" · ")
}

pub(crate) type OnClick = Rc<dyn Fn(&mut Window, &mut App)>;

/// Words that lead somewhere: green and underlined, in the text of their place.
#[derive(IntoElement)]
pub(crate) struct Link {
    id: ElementId,
    label: SharedString,
    name: Option<SharedString>,
    is_out: bool,
    is_quiet: bool,
    on_click: OnClick,
}

pub(crate) fn link(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    act: impl Fn(&mut Window, &mut App) + 'static,
) -> Link {
    Link { id: id.into(), label: label.into(), name: None, is_out: false, is_quiet: false, on_click: Rc::new(act) }
}

/// A link that opens in the learner's own browser.
pub(crate) fn web_link(id: impl Into<ElementId>, label: impl Into<SharedString>, url: SharedString) -> Link {
    let mut link = link(id, label, move |_, cx| browse(&url, cx));
    link.is_out = true;
    link
}

impl Link {
    /// What is read out, when the words alone do not say where it leads.
    pub(crate) fn name(mut self, name: impl Into<SharedString>) -> Self {
        self.name = Some(name.into());
        self
    }

    /// In the colour of the text around it, for a title.
    pub(crate) fn quiet(mut self) -> Self {
        self.is_quiet = true;
        self
    }
}

impl RenderOnce for Link {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let name = self.name.unwrap_or_else(|| self.label.clone());
        let act = self.on_click;
        base::Button::new(self.id)
            .accessibility_label(name)
            .role(gpui::Role::Link)
            .max_w_full()
            .rounded(px(2.0))
            .text_color(if self.is_quiet { of.ink } else { of.green_deep })
            .cursor_pointer()
            .hover(|style| style.text_color(of.green_deep))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(move |_, window, cx| act(window, cx))
            .child(
                div()
                    .min_w_0()
                    .when(self.is_quiet, |this| this.line_height(relative(1.3)))
                    .underline()
                    .text_decoration_color(if self.is_quiet { of.line } else { of.green_deep.opacity(0.55) })
                    .child(self.label),
            )
            .children(self.is_out.then(|| icon(Glyph::Ext).size(11.0)))
    }
}

/// `cx.listener` hears a reference; the kit's controls tell a value.
pub(crate) fn told<T>(listener: impl Fn(&T, &mut Window, &mut App)) -> impl Fn(T, &mut Window, &mut App) {
    move |value, window, cx| listener(&value, window, cx)
}

/// Text to read, in the typeface for it.
pub(crate) trait Reading: Styled + Sized {
    fn reading(self, web: f32, leading: f32, cx: &App) -> Self {
        self.font_family(cx.look().fonts.reading.clone()).text_size(rem(web)).line_height(relative(leading))
    }

    /// A title in the same typeface.
    fn reading_title(self, web: f32, cx: &App) -> Self {
        self.reading(web, 1.35, cx).font_weight(SEMIBOLD)
    }
}

impl<T: Styled> Reading for T {}

/// Words of the paper, or of the learner, set apart from Keating's.
pub(crate) fn cited(text: impl Into<SharedString>, cx: &App) -> Named {
    words(readable(&text.into()))
        .pl(rem(0.55))
        .border_l_2()
        .border_color(cx.colours().line_strong)
        .reading(0.7, 1.55, cx)
}

/// A field for several lines, in the typeface for reading.
pub(crate) fn writing(
    label: &'static str,
    text: &Entity<TextareaState>,
    window: &Window,
    cx: &App,
) -> impl IntoElement + use<> {
    let of = cx.colours();
    let has_keyboard = text.focus_handle(cx).is_focused(window);
    div()
        .px(rem(0.5))
        .py(rem(0.4))
        .framed(of.line)
        .bg(of.card)
        .when(has_keyboard, |this| this.focus_line(cx))
        .reading(0.721, 1.5, cx)
        .child(Textarea::new(text).appearance(false).xsmall().aria_label(label))
}

/// The words of the paper that settle a question, each with the way to its page. `on_leave` is called before the page
/// is shown.
pub(crate) fn passages(desk: &Entity<Desk>, passages: &[Passage], on_leave: Option<OnClick>, cx: &App) -> Div {
    let rows = passages.iter().enumerate().map(|(at, passage)| {
        let (desk, on_leave) = (desk.clone(), on_leave.clone());
        let target = Target { page: passage.page, block: None, quote: Some(passage.quote.clone()) };
        let begins = passage.quote.chars().take(40).collect::<String>();
        let show = link(("passage", at), format!("Show it on p. {}", passage.page), move |window, cx| {
            if let Some(leave) = &on_leave {
                leave(window, cx);
            }
            desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target: target.clone(), returns: true }));
        });
        let show = show.name(format!("Show “{begins}…” on p. {}", passage.page));
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.15))
            .child(cited(passage.quote.clone(), cx))
            .child(div().pl(rem(0.65)).ui(0.5769, cx).child(show))
    });
    div().flex().flex_col().gap(rem(0.5)).children(rows)
}
