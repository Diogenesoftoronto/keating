//! What everything is drawn with: the web app's colours and measures, changed
//! by what the learner asked for.

use gpui::{App, Global, Hsla, Pixels, Rems, Rgba, px, rems};

use crate::fonts::Fonts;

/// One `rem` of the web app's style sheets, whose pages are set 30 % larger than usual. Measures
/// can be copied from there as they are: `rem(0.4808)`.
pub fn rem(web: f32) -> Rems {
    rems(web * 1.3)
}

/// The four colour schemes of the web app.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Scheme {
    #[default]
    Light,
    Dark,
    Midnight,
    /// An amber screen.
    Phosphor,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TextScale {
    #[default]
    Default,
    Large,
    Larger,
}

/// The typeface of what the tutor writes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Typeface {
    /// The one for long passages.
    #[default]
    Serif,
    Sans,
    Mono,
}

/// What the learner asked for. These are needs, so they win over the brand.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Choices {
    pub scheme: Scheme,
    pub high_contrast: bool,
    pub reduce_motion: bool,
    pub dyslexia_font: bool,
    pub text_scale: TextScale,
    pub reply_typeface: Typeface,
}

/// The colours by their names in the web app's style sheets.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Colours {
    /// The page.
    pub paper: Hsla,
    /// A sunken part of the page.
    pub paper_deep: Hsla,
    /// A raised part of the page.
    pub card: Hsla,
    pub ink: Hsla,
    pub ink_soft: Hsla,
    pub ink_faint: Hsla,
    pub green: Hsla,
    /// Green that can be read as text.
    pub green_deep: Hsla,
    /// Behind what is chosen.
    pub wash: Hsla,
    pub line: Hsla,
    pub line_soft: Hsla,
    /// Around fields, menus and dialogs.
    pub line_strong: Hsla,
    /// The hard shadow without blur.
    pub shadow: Hsla,
    pub accent: Hsla,
    pub on_accent: Hsla,
    pub red: Hsla,
    pub amber: Hsla,
    /// Three colours for charts that can be told apart.
    pub series: [Hsla; 3],
    /// The terminal keeps its own dark paper in every scheme.
    pub terminal: Hsla,
    pub terminal_edge: Hsla,
    pub phosphor: Hsla,
    pub phosphor_dim: Hsla,
}

/// A colour as the style sheets write it: `0x1c211b`, and how much of it shows.
fn tint(rgb: u32, alpha: f32) -> Hsla {
    Rgba { a: alpha, ..gpui::rgb(rgb) }.into()
}

/// `color-mix(in srgb, over share, under)` of two solid colours.
fn mix(over: u32, share: f32, under: u32) -> Hsla {
    let (over, under) = (gpui::rgb(over), gpui::rgb(under));
    let part = |over: f32, under: f32| over * share + under * (1.0 - share);
    Rgba { r: part(over.r, under.r), g: part(over.g, under.g), b: part(over.b, under.b), a: 1.0 }.into()
}

impl Colours {
    pub fn new(scheme: Scheme, high_contrast: bool) -> Self {
        let solid = |rgb| tint(rgb, 1.0);
        let light = Self {
            paper: solid(0xf1ece0),
            paper_deep: solid(0xe9e2d2),
            card: solid(0xf6f2e8),
            ink: solid(0x1c211b),
            ink_soft: solid(0x4a5247),
            ink_faint: solid(0x6c7468),
            green: solid(0x1e9b50),
            green_deep: solid(0x14743c),
            wash: solid(0xddebdd),
            line: tint(0x1c211b, 0.22),
            line_soft: tint(0x1c211b, 0.12),
            line_strong: solid(0x1c211b),
            shadow: solid(0x1c211b),
            accent: solid(0x14743c),
            on_accent: solid(0xffffff),
            red: solid(0xd5604b),
            amber: solid(0xe8a33d),
            series: [0x14743c, 0x2f6fed, 0xc2610c].map(solid),
            terminal: solid(0x0c1510),
            terminal_edge: solid(0x1b2a1f),
            phosphor: solid(0x4be388),
            phosphor_dim: solid(0x2e9a5c),
        };
        let dark = Self {
            paper: solid(0x0c1510),
            paper_deep: solid(0x0a110d),
            card: solid(0x11201a),
            ink: solid(0xdcefe0),
            ink_soft: solid(0x9dbfa8),
            ink_faint: solid(0x7ea58c),
            green_deep: solid(0x4be388),
            wash: mix(0x4be388, 0.15, 0x0c1510),
            line: tint(0x4be388, 0.28),
            line_soft: tint(0x4be388, 0.14),
            line_strong: tint(0x4be388, 0.28),
            shadow: tint(0x4be388, 0.32),
            accent: solid(0x4be388),
            on_accent: solid(0x0c1510),
            series: [0x25a05a, 0x4f8fe6, 0xcf7d24].map(solid),
            ..light
        };
        let mut colours = match scheme {
            Scheme::Light => light,
            Scheme::Dark => dark,
            Scheme::Midnight => Self {
                paper: solid(0x0b1220),
                paper_deep: solid(0x080e1a),
                card: solid(0x111a2c),
                ink: solid(0xe8edf5),
                ink_soft: solid(0xb0bccd),
                green: solid(0x3d8fe8),
                green_deep: solid(0x7cc0ff),
                wash: mix(0x7cc0ff, 0.15, 0x0b1220),
                line: tint(0x96b4e1, 0.24),
                line_soft: tint(0x96b4e1, 0.13),
                line_strong: tint(0x96b4e1, 0.24),
                shadow: tint(0x7cc0ff, 0.32),
                series: [0x6cb6ff, 0xb391ff, 0xe9a250].map(solid),
                terminal: solid(0x0b1220),
                terminal_edge: solid(0x1a2740),
                phosphor: solid(0x8ccaff),
                phosphor_dim: solid(0x3f86c9),
                ..dark
            },
            Scheme::Phosphor => Self {
                paper: solid(0x120c05),
                paper_deep: solid(0x0d0803),
                card: solid(0x1a1208),
                ink: solid(0xffd89a),
                ink_soft: solid(0xd9a85c),
                green: solid(0xe89a00),
                green_deep: solid(0xffb000),
                wash: mix(0xffb000, 0.13, 0x120c05),
                line: tint(0xffb000, 0.24),
                line_soft: tint(0xffb000, 0.12),
                line_strong: tint(0xffb000, 0.24),
                shadow: tint(0xffb000, 0.32),
                series: [0xffb000, 0x8fd3c8, 0xff7a45].map(solid),
                terminal: solid(0x120c05),
                terminal_edge: solid(0x2a1d0c),
                phosphor: solid(0xffb000),
                phosphor_dim: solid(0xb37a00),
                ..dark
            },
        };
        if high_contrast {
            let ink = colours.ink;
            colours.line = ink.opacity(0.55);
            colours.line_soft = ink.opacity(0.34);
            colours.ink_soft = ink.opacity(0.88);
            (colours.ink_faint, colours.line_strong) = (ink, ink);
        }
        colours
    }
}

/// The look of the whole app. Change it with [`crate::set_look`]; read it with [`ActiveLook::look`].
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub choices: Choices,
    pub colours: Colours,
    pub fonts: Fonts,
}

impl Global for Look {}

impl Look {
    pub fn new(choices: Choices) -> Self {
        Self { choices, colours: Colours::new(choices.scheme, choices.high_contrast), fonts: Fonts::new(&choices) }
    }

    pub fn is_dark(&self) -> bool {
        self.choices.scheme != Scheme::Light
    }

    /// The size of ordinary text. Every measure is a part of it, so that all grows together.
    pub fn text_size(&self) -> Pixels {
        px(16.0 * self.scale())
    }

    /// How much larger than usual the learner wants the text.
    pub fn scale(&self) -> f32 {
        match self.choices.text_scale {
            TextScale::Default => 1.0,
            TextScale::Large => 1.15,
            TextScale::Larger => 1.3,
        }
    }
}

/// How any part of the app gets at the look: `cx.look()`, `cx.colours()`.
pub trait ActiveLook {
    fn look(&self) -> &Look;

    fn colours(&self) -> Colours {
        self.look().colours
    }
}

impl ActiveLook for App {
    fn look(&self) -> &Look {
        self.global()
    }
}
