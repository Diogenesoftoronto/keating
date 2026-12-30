//! The columns of a view: what there is, the page, and what is worth saying about it. In a small window the first one
//! opens over the page.

use gpui::{
    AnyElement, App, IntoElement, Pixels, RenderOnce, Role, SharedString, Window, div, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, Glyph, button, named, rem, sheet};

/// Below this the list opens over the page instead of beside it.
const WIDE: f32 = 1100.0;
/// Below this the margin stands under the page.
const NARROW: f32 = 900.0;

type OnSide = Box<dyn Fn(bool, &mut Window, &mut App)>;

/// `panes("Files", tree, page).margin(note)`. The view keeps whether the list is open over the page, and closes it
/// when something in it was chosen.
#[derive(IntoElement)]
pub struct Panes {
    label: SharedString,
    side: Option<AnyElement>,
    main: AnyElement,
    margin: Option<AnyElement>,
    is_open: bool,
    is_even: bool,
    on_side: OnSide,
}

pub fn panes(
    label: impl Into<SharedString>,
    side: impl IntoElement,
    main: impl IntoElement,
    is_open: bool,
    on_side: impl Fn(bool, &mut Window, &mut App) + 'static,
) -> Panes {
    Panes {
        label: label.into(),
        side: Some(side.into_any_element()),
        main: main.into_any_element(),
        margin: None,
        is_open,
        is_even: false,
        on_side: Box::new(on_side),
    }
}

/// A page that has no list beside it.
pub fn page(label: impl Into<SharedString>, main: impl IntoElement) -> Panes {
    Panes {
        label: label.into(),
        side: None,
        main: main.into_any_element(),
        margin: None,
        is_open: false,
        is_even: false,
        on_side: Box::new(|_, _, _| ()),
    }
}

impl Panes {
    pub fn margin(mut self, margin: Option<impl IntoElement>) -> Self {
        self.margin = margin.map(IntoElement::into_any_element);
        self
    }

    /// Gives the margin as much room as the page, for a lesson beside its code.
    pub fn even(self) -> Self {
        Self { is_even: true, ..self }
    }
}

/// Whether the window has room for a list beside the page.
pub fn is_wide(window: &Window) -> bool {
    window.viewport_size().width >= px(WIDE)
}

/// A share of the window, as the web app's columns are.
pub(crate) fn share(window: &Window, least: f32, part: f32, most: f32) -> Pixels {
    let size = window.rem_size();
    (window.viewport_size().width * part).clamp(rem(least).to_pixels(size), rem(most).to_pixels(size))
}

/// The width of the column for the list.
pub(crate) fn side_width(window: &Window) -> Pixels {
    share(window, 10.5, 0.17, 13.5)
}

impl RenderOnce for Panes {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let on_side = std::rc::Rc::new(self.on_side);
        let is_wide = is_wide(window);
        let mut page = div().size_full().relative().flex();
        let mut over = None;
        let has_side = self.side.is_some();
        if let Some(side) = self.side.filter(|_| is_wide || self.is_open) {
            if is_wide {
                let side = named("side", Role::Complementary, self.label.clone()).size_full().child(side);
                page = page.child(
                    div().flex_none().w(side_width(window)).h_full().border_r_1().border_color(of.line).child(side),
                );
            } else {
                let close = on_side.clone();
                over = Some(
                    sheet("side-sheet", self.label.clone(), move |window, cx| close(false, window, cx))
                        .width(20.0)
                        .child(div().h(window.viewport_size().height * 0.7).child(side)),
                );
            }
        }
        let open = (!is_wide && has_side).then(|| {
            let open = button("open-side", self.label.clone()).small().glyph(Glyph::Menu);
            div()
                .flex_none()
                .px(rem(0.4))
                .py(rem(0.24))
                .border_b_1()
                .border_color(of.line_soft)
                .child(div().flex().child(open.on_click(move |_, window, cx| on_side(true, window, cx))))
        });
        let is_under = window.viewport_size().width < px(NARROW);
        let margin = self.margin.map(|margin| match is_under {
            true => {
                div().w_full().h(relative(0.4)).flex_none().border_t(px(1.5)).border_color(of.line_strong).child(margin)
            }
            false => div()
                .map(|this| match self.is_even {
                    true => this.flex_1().min_w_0(),
                    false => this.flex_none().w(share(window, 15.0, 0.27, 19.5)),
                })
                .h_full()
                .border_l_1()
                .border_color(of.line)
                .child(margin),
        });
        page.when(is_under, |this| this.flex_col())
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .map(|this| if is_under { this.w_full() } else { this.h_full() })
                    .flex()
                    .flex_col()
                    .children(open)
                    .child(div().flex_1().min_h_0().child(self.main)),
            )
            .children(margin)
            .children(over)
    }
}
