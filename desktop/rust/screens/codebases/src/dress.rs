//! What the pages of a codebase wear besides the styles of the kit.

use gpui::{App, IntoElement, SharedString, StatefulInteractiveElement as _, Styled, base, div, prelude::*, px, relative};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Named, heading, icon, rem};

/// Long passages, and the titles over them, in the typeface for reading.
pub(crate) trait Reading: Styled + Sized {
    fn reading(self, web: f32, cx: &App) -> Self {
        self.font_family(cx.look().fonts.reading.clone()).text_size(rem(web))
    }

    /// Program text, paths and names.
    fn code(self, web: f32, cx: &App) -> Self {
        self.font_family(cx.look().fonts.code.clone()).text_size(rem(web))
    }
}

impl<T: Styled> Reading for T {}

/// A title in the typeface for reading.
pub(crate) fn title(level: usize, words: impl Into<SharedString>, web: f32, cx: &App) -> Named {
    heading(level, words, cx).reading(web, cx).line_height(relative(1.25))
}

/// A line of a page that leads somewhere, as wide as its place.
pub(crate) fn way(id: impl Into<gpui::ElementId>, name: impl Into<SharedString>, cx: &App) -> base::Button {
    let of = cx.colours();
    base::Button::new(id)
        .accessibility_label(name)
        .justify_start()
        .text_left()
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.inner_focus_line(of.green_deep))
}

/// Where a repository lies, with the mark of its forge.
pub(crate) fn forge(of: &crate::data::Forge, rest: &str, cx: &App) -> impl IntoElement + use<> {
    div()
        .flex()
        .items_center()
        .gap(rem(0.24))
        .mono(0.5048, cx)
        .text_color(cx.colours().ink_faint)
        .line_height(relative(1.5))
        .children(Glyph::named(&of.glyph).map(|glyph| icon(glyph).size(12.0)))
        .child(format!("{}{rest}", of.name))
}

/// A part of the page that scrolls. The names of two on one page must differ.
pub(crate) fn scrolls(id: impl Into<gpui::ElementId>) -> gpui::Stateful<gpui::Div> {
    div().id(id).size_full().overflow_y_scroll()
}

/// The thin line between two rows.
pub(crate) fn rule(cx: &App) -> gpui::Div {
    div().h(px(1.0)).w_full().bg(cx.colours().line_soft)
}

/// Tells how large the element is in which it stands, whenever that has changed.
pub(crate) fn measure(on: impl Fn(gpui::Size<gpui::Pixels>, &mut gpui::Window, &mut App) + 'static) -> impl IntoElement {
    gpui::canvas(move |bounds, window, cx| on(bounds.size, window, cx), |_, (), _, _| ()).absolute().inset_0().size_full()
}
