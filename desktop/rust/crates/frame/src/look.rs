//! The look that the learner chose, kept under the names and in the form that
//! the web app uses.

use gpui::{App, WindowAppearance};
use keating_kit::{ActiveLook as _, Choices, Scheme, TextScale, set_look};
use keating_store::settings::Settings;
use serde::Deserialize;

use crate::ActiveKeating as _;

const THEME: &str = "theme";
const LAST_DARK: &str = "keating:last-dark-theme";
/// The learner's profile. What they need to read well is a part of it.
pub const PROFILE: &str = "keating:learner-profile:v2";

/// The colours the learner asked for: always the same, or those of the system.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Theme {
    #[default]
    System,
    Paper,
    Terminal,
    Midnight,
    Phosphor,
}

impl Theme {
    pub const ALL: [Self; 5] = [Self::System, Self::Paper, Self::Terminal, Self::Midnight, Self::Phosphor];

    /// Its name for the learner.
    pub fn name(self) -> &'static str {
        match self {
            Self::System => "Like the system",
            Self::Paper => "Paper",
            Self::Terminal => "Terminal",
            Self::Midnight => "Midnight",
            Self::Phosphor => "Phosphor",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Paper => "light",
            Self::Terminal => "dark",
            Self::Midnight => "midnight",
            Self::Phosphor => "p3",
        }
    }

    pub fn of(settings: &Settings) -> Self {
        let stored = settings.text(THEME);
        Self::ALL.into_iter().find(|theme| stored.as_deref() == Some(theme.key())).unwrap_or_default()
    }

    pub fn choose(self, settings: &Settings) {
        // The web app returns to this one when it is switched from light to dark.
        if !matches!(self, Self::System | Self::Paper) {
            drop(settings.set_text(LAST_DARK, self.key()));
        }
        drop(settings.set_text(THEME, self.key()));
    }

    fn scheme(self, system_is_dark: bool) -> Scheme {
        match self {
            Self::System if system_is_dark => Scheme::Dark,
            Self::System | Self::Paper => Scheme::Light,
            Self::Terminal => Scheme::Dark,
            Self::Midnight => Scheme::Midnight,
            Self::Phosphor => Scheme::Phosphor,
        }
    }
}

/// The part of the profile that changes how the app looks.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Needs {
    reduce_motion: bool,
    high_contrast: bool,
    dyslexia_friendly_font: bool,
    text_scale: Option<String>,
}

fn choices(settings: &Settings, system_is_dark: bool) -> Choices {
    let needs: Needs = settings.get(PROFILE).unwrap_or_default();
    Choices {
        scheme: Theme::of(settings).scheme(system_is_dark),
        high_contrast: needs.high_contrast,
        reduce_motion: needs.reduce_motion,
        dyslexia_font: needs.dyslexia_friendly_font,
        text_scale: match needs.text_scale.as_deref() {
            Some("large") => TextScale::Large,
            Some("larger") => TextScale::Larger,
            _ => TextScale::Default,
        },
    }
}

/// Draws everything anew if the settings or the system ask for another look.
pub(crate) fn refresh(cx: &mut App) {
    let system_is_dark = matches!(cx.window_appearance(), WindowAppearance::Dark | WindowAppearance::VibrantDark);
    let choices = choices(cx.keating().store.settings(), system_is_dark);
    if cx.look().choices != choices {
        set_look(choices, cx);
    }
}

pub(crate) fn follow_settings(cx: &mut App) {
    refresh(cx);
    let mut changes = cx.keating().store.settings().changes();
    cx.spawn(async move |cx| {
        while changes.changed().await.is_ok() {
            cx.update(refresh);
        }
    })
    .detach();
}
