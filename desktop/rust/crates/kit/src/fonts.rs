//! The typefaces that travel with the app, and which one speaks where.

use std::borrow::Cow;

use gpui::{FontFallbacks, SharedString};

macro_rules! faces {
    ($($name:literal)*) => {
        [$(Cow::Borrowed(include_bytes!(concat!("../assets/fonts/", $name, ".ttf")).as_slice())),*]
    };
}

/// Every face. GPUI draws a variable font only at its own weight, so each weight is a file of its own.
pub fn all() -> Vec<Cow<'static, [u8]>> {
    let mut faces =
        Vec::from(faces!["AtkinsonHyperlegible-Regular" "AtkinsonHyperlegible-Bold" "KeatingBroadside-Regular"
        "KeatingMargin-Regular" "JetBrainsMono-Regular" "JetBrainsMono-Medium" "JetBrainsMono-SemiBold"
        "JetBrainsMono-Bold" "Literata-Regular" "Literata-Italic" "Literata-SemiBold" "Literata-Bold"
        "MonaspaceNeon-Regular" "SpaceMono-Regular" "SpaceMono-Bold"]);
    faces.extend(crate::maths::faces());
    if cfg!(target_os = "linux") {
        // Many Linux systems have only variable fonts, which would leave the interface without bold words,
        // and an emoji font in a form that GPUI cannot draw.
        faces.extend(faces!["NotoSans-Regular" "NotoSans-Italic" "NotoSans-SemiBold" "NotoSans-Bold" "TwemojiMozilla"]);
    }
    faces
}

/// Where to look for letters that a typeface does not have, before the system's own choice.
pub fn fallbacks() -> Option<FontFallbacks> {
    cfg!(target_os = "linux").then(|| FontFallbacks::from_fonts(vec!["Twemoji Mozilla".into()]))
}

/// The family for each job.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fonts {
    /// Sentences, titles, fields.
    pub ui: SharedString,
    /// Buttons, labels, small facts.
    pub mono: SharedString,
    /// Titles of dialogs.
    pub display: SharedString,
    /// Program text.
    pub code: SharedString,
    /// Long passages to read.
    pub reading: SharedString,
    /// The pen: the tutor's questions, and notes in a margin.
    pub margin: SharedString,
    /// One headline per page, 38 pixels or more.
    pub broadside: SharedString,
}

impl Fonts {
    pub(crate) fn new(dyslexia_font: bool, high_contrast: bool) -> Self {
        let atkinson = "Atkinson Hyperlegible";
        let ui = match () {
            () if dyslexia_font => atkinson,
            () if cfg!(target_os = "linux") => "Noto Sans",
            () => ".SystemUIFont",
        };
        let brand = |family: &'static str| if dyslexia_font { atkinson } else { family };
        Self {
            ui: ui.into(),
            mono: brand("JetBrains Mono").into(),
            display: brand("Space Mono").into(),
            code: "Monaspace Neon".into(),
            reading: brand("Literata").into(),
            // The pen is thin, so it gives way when the learner asked for more contrast.
            margin: if high_contrast { ui } else { brand("Keating Margin") }.into(),
            broadside: brand("Keating Broadside").into(),
        }
    }
}
