//! The look that the learner chose, kept under the names and in the form that
//! the web app uses.

use gpui::{App, WindowAppearance};
use keating_contracts::ui_settings::ReplyTypeface;
use keating_kit::{ActiveLook as _, Choices, Scheme, TextScale, Typeface, set_look};
use keating_store::settings::Settings;

use crate::{
    ActiveKeating as _,
    chosen::{change_profile, profile_in, ui_settings_in},
};

const THEME: &str = "theme";
const LAST_DARK: &str = "keating:last-dark-theme";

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
            Self::System => "System",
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

fn choices(settings: &Settings, system_is_dark: bool) -> Choices {
    let profile = profile_in(settings);
    Choices {
        scheme: Theme::of(settings).scheme(system_is_dark),
        high_contrast: profile.is("highContrast"),
        reduce_motion: profile.is("reduceMotion"),
        dyslexia_font: profile.is("dyslexiaFriendlyFont"),
        text_scale: match profile.text("textScale") {
            "large" => TextScale::Large,
            "larger" => TextScale::Larger,
            _ => TextScale::Default,
        },
        reply_typeface: match ui_settings_in(settings).reply_typeface {
            ReplyTypeface::Serif => Typeface::Serif,
            ReplyTypeface::Sans => Typeface::Sans,
            ReplyTypeface::Mono => Typeface::Mono,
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

/// Makes the text one step larger or smaller, or as large as usual when there is no step.
pub(crate) fn resize(step: Option<isize>, cx: &mut App) {
    const SIZES: [&str; 3] = ["default", "large", "larger"];
    change_profile(
        |profile| {
            let now = SIZES.iter().position(|size| profile.text("textScale") == *size).unwrap_or(0);
            let next = step.map_or(0, |step| now.saturating_add_signed(step).min(SIZES.len() - 1));
            profile.set("textScale", SIZES[next]);
        },
        cx,
    );
}

pub(crate) fn follow_settings(cx: &mut App) {
    refresh(cx);
    let mut changes = cx.keating().store.settings().changes();
    cx.spawn(async move |cx| {
        while changes.changed().await.is_ok() {
            cx.update(|cx| {
                refresh(cx);
                keating_sound::configure(ui_settings_in(cx.keating().store.settings()).sound);
            });
        }
    })
    .detach();
}
