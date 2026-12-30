//! What many controls wear: frames, the hard shadow, the line around the one that
//! has the keyboard.

use gpui::{App, BoxShadow, Div, Font, FontWeight, Hsla, Pixels, Styled, div, point, px};

use crate::{ActiveLook as _, fonts, look::rem};

pub const MEDIUM: FontWeight = FontWeight::MEDIUM;
pub const SEMIBOLD: FontWeight = FontWeight::SEMIBOLD;
pub const BOLD: FontWeight = FontWeight::BOLD;

fn shadow(colour: Hsla, offset: Pixels, spread: Pixels) -> BoxShadow {
    BoxShadow {
        color: colour,
        offset: point(offset, offset),
        blur_radius: px(0.0),
        spread_radius: spread,
        inset: false,
    }
}

/// The ground of a window: paper, ink and the typeface for sentences. Everything else stands on it.
pub fn page(cx: &App) -> Div {
    let look = cx.look();
    let font = Font { fallbacks: fonts::fallbacks(), ..gpui::font(look.fonts.ui.clone()) };
    div().size_full().flex().flex_col().bg(look.colours.paper).text_color(look.colours.ink).font(font)
}

/// Styles by their role in Keating's look.
pub trait Dress: Styled + Sized {
    /// Sentences, titles and fields.
    fn ui(self, web: f32, cx: &App) -> Self {
        self.font_family(cx.look().fonts.ui.clone()).text_size(rem(web))
    }

    /// Buttons, labels and small facts.
    fn mono(self, web: f32, cx: &App) -> Self {
        self.font_family(cx.look().fonts.mono.clone()).text_size(rem(web))
    }

    /// A thin line around, with the corners that every control has.
    fn framed(self, colour: Hsla) -> Self {
        self.border_1().border_color(colour).rounded(rem(0.1923))
    }

    /// The hard shadow of cards and menus that stand out from the page.
    fn raised(self, cx: &App) -> Self {
        self.shadow(vec![shadow(cx.colours().shadow, px(3.0), px(0.0))])
    }

    /// The small shadow of a filled button under the pointer.
    fn lifted(self, colour: Hsla) -> Self {
        self.shadow(vec![shadow(colour, px(2.0), px(0.0))])
    }

    /// The line around the control that has the keyboard. It needs four pixels of room.
    fn focus_line(self, cx: &App) -> Self {
        let colours = cx.colours();
        let (colour, width) =
            if cx.look().choices.high_contrast { (colours.ink, 5.0) } else { (colours.green_deep, 4.0) };
        self.shadow(vec![shadow(colour, px(0.0), px(width)), shadow(colours.paper, px(0.0), px(2.0))])
    }

    /// The same inside the control's edge, for one that touches its neighbours.
    fn inner_focus_line(self, colour: Hsla) -> Self {
        self.shadow(vec![BoxShadow { inset: true, ..shadow(colour, px(0.0), px(2.0)) }])
    }
}

impl<T: Styled> Dress for T {}
