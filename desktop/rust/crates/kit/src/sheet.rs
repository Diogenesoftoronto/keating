//! Sheets: a part of the app that lies over the page until the learner is done with it.

use std::rc::Rc;

use gpui::{
    AnyElement, App, ClickEvent, IntoElement, ParentElement, RenderOnce, SharedString, Window, base, black, div,
    prelude::*, px, relative,
};
use smallvec::SmallVec;

use crate::{
    ActiveLook as _,
    button::{button, icon_button},
    dress::{BOLD, Dress as _},
    glyph::Glyph,
    look::rem,
};

type OnClose = Rc<dyn Fn(&mut Window, &mut App)>;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Side {
    #[default]
    Center,
    Right,
}

/// A sheet is open for as long as the page draws it. Escape, the cross and a press beside it call `on_close`.
#[derive(IntoElement)]
pub struct Sheet {
    id: SharedString,
    title: SharedString,
    description: Option<SharedString>,
    side: Side,
    width: f32,
    is_alert: bool,
    footer: Vec<AnyElement>,
    children: SmallVec<[AnyElement; 4]>,
    on_close: OnClose,
}

pub fn sheet(
    id: impl Into<SharedString>,
    title: impl Into<SharedString>,
    on_close: impl Fn(&mut Window, &mut App) + 'static,
) -> Sheet {
    Sheet {
        id: id.into(),
        title: title.into(),
        description: None,
        side: Side::Center,
        width: 21.1538,
        is_alert: false,
        footer: Vec::new(),
        children: SmallVec::new(),
        on_close: Rc::new(on_close),
    }
}

/// Asks before something that cannot be taken back. `verb` says what the learner agrees to: "Delete".
pub fn confirm(
    id: impl Into<SharedString>,
    title: impl Into<SharedString>,
    description: impl Into<SharedString>,
    verb: impl Into<SharedString>,
    on_answer: impl Fn(bool, &mut Window, &mut App) + 'static,
) -> Sheet {
    let answer = Rc::new(on_answer);
    let (no, yes) = (answer.clone(), answer.clone());
    let mut sheet = sheet(id, title, move |window, cx| answer(false, window, cx))
        .description(description)
        .footer(button("cancel", "Cancel").on_click(move |_, window, cx| no(false, window, cx)))
        .footer(button("confirm", verb).primary().on_click(move |_, window, cx| yes(true, window, cx)));
    sheet.is_alert = true;
    sheet
}

impl Sheet {
    pub fn description(mut self, description: impl Into<SharedString>) -> Self {
        self.description = Some(description.into());
        self
    }

    /// Along the right edge of the window, as high as the window.
    pub fn right(mut self) -> Self {
        self.side = Side::Right;
        self
    }

    /// The width in the web app's rem. It never gets wider than the window.
    pub fn width(mut self, web: f32) -> Self {
        self.width = web;
        self
    }

    /// Adds a button to the row at the bottom.
    pub fn footer(mut self, element: impl IntoElement) -> Self {
        self.footer.push(element.into_any_element());
        self
    }
}

impl ParentElement for Sheet {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(children);
    }
}

impl RenderOnce for Sheet {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        // The sheet takes the keyboard when it opens, and gives it back to where it was.
        let keyboard = window.use_keyed_state(self.id.clone(), cx, |window, cx| {
            let (sheet, before) = (cx.focus_handle(), window.focused(cx));
            window.focus(&sheet, cx);
            (sheet, before)
        });
        let (focus, before) = keyboard.read(cx).clone();
        let on_close = self.on_close;
        let close: OnClose = Rc::new(move |window, cx| {
            if let Some(before) = &before {
                window.focus(before, cx);
            }
            on_close(window, cx);
        });
        let is_center = self.side == Side::Center;
        let cross = {
            let close = close.clone();
            icon_button("close", Glyph::X, "Close").on_click(move |_, window, cx| close(window, cx))
        };
        let popup = div()
            .flex()
            .flex_col()
            .w(rem(self.width))
            .max_w(relative(0.96))
            .gap(rem(0.4327))
            .p(rem(0.6731))
            .border(px(1.5))
            .border_color(of.line_strong)
            .bg(of.card)
            .text_color(of.ink)
            .ui(0.625, cx)
            .line_height(relative(1.45))
            .map(|this| if is_center { this.max_h(relative(0.9)).rounded(rem(0.2404)) } else { this.h_full() })
            .raised(cx)
            .occlude()
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(rem(0.3846))
                    .child(
                        crate::heading(2, self.title.clone(), cx)
                            .flex_1()
                            .min_w_0()
                            .font_family(cx.look().fonts.display.clone())
                            .font_weight(BOLD),
                    )
                    .child(cross),
            )
            .children(self.description.clone().map(|text| crate::words(text).flex_none()))
            // A little wider than what stands in it, so that the line around a field with the keyboard is whole.
            .child(
                div()
                    .id("sheet-body")
                    .flex_1()
                    .min_h_0()
                    .m(px(-4.0))
                    .p(px(4.0))
                    .overflow_y_scroll()
                    .children(self.children),
            )
            .children((!self.footer.is_empty()).then(|| {
                div()
                    .flex()
                    .flex_none()
                    .flex_wrap()
                    .justify_end()
                    .gap(rem(0.3846))
                    .pt(rem(0.4327))
                    .border_t_1()
                    .border_color(of.line)
                    .children(self.footer)
            }));
        base::Dialog::new(cx)
            .open(true)
            .focus_handle(focus)
            .accessibility_label(self.title)
            .when_some(self.description, |this, text| this.accessibility_description(text))
            .on_ok(|_: &ClickEvent, _, _| false)
            .on_close(move |_, window, cx| close(window, cx))
            .when(!is_center, |this| this.justify_end())
            .backdrop(div().absolute().inset_0().bg(black().opacity(0.46)))
            .popup(popup)
    }
}
