//! What the learner chose and said about themselves, kept as the web app keeps
//! it. A change is saved at once and drawn in every window.

use gpui::App;
use keating_contracts::{
    profile::{OLD_NOTES, PROFILE, Profile},
    time,
    ui_settings::{UI_SETTINGS, UiSettings},
};
use keating_store::settings::Settings;
use serde_json::Value;

use crate::{ActiveKeating as _, now};

/// The languages in which Keating can explain, as far as a learner need not write them.
pub const LANGUAGES: [&str; 33] = [
    "Arabic",
    "Bengali",
    "Cantonese",
    "Dutch",
    "English",
    "Farsi",
    "French",
    "German",
    "Greek",
    "Gujarati",
    "Hebrew",
    "Hindi",
    "Indonesian",
    "Italian",
    "Japanese",
    "Korean",
    "Malay",
    "Mandarin Chinese",
    "Polish",
    "Portuguese",
    "Punjabi",
    "Romanian",
    "Russian",
    "Somali",
    "Spanish",
    "Swahili",
    "Tagalog",
    "Tamil",
    "Thai",
    "Turkish",
    "Ukrainian",
    "Urdu",
    "Vietnamese",
];

/// The answers to the question for the age: what the profile keeps, and the words for the learner.
pub const AGES: [(&str, &str); 8] = [
    ("under-13", "Under 13"),
    ("13-17", "13–17"),
    ("18-24", "18–24"),
    ("25-34", "25–34"),
    ("35-49", "35–49"),
    ("50-64", "50–64"),
    ("65-plus", "65 or older"),
    ("prefer-not-to-say", "Prefer not to say"),
];

fn read(name: &str, settings: &Settings) -> Value {
    settings.get(name).unwrap_or_default()
}

pub(crate) fn ui_settings_in(settings: &Settings) -> UiSettings {
    UiSettings::read(&read(UI_SETTINGS, settings))
}

pub(crate) fn profile_in(settings: &Settings) -> Profile {
    let mut profile = Profile::read(&read(PROFILE, settings));
    // The web app writes the note to its old place as well, and that one counts.
    if let Some(notes) = settings.text(OLD_NOTES) {
        profile.set("notes", notes);
    }
    profile
}

pub fn ui_settings(cx: &App) -> UiSettings {
    ui_settings_in(cx.keating().store.settings())
}

pub fn change_ui_settings(change: impl FnOnce(&mut UiSettings), cx: &mut App) {
    let settings = cx.keating().store.settings();
    let mut chosen = ui_settings_in(settings);
    change(&mut chosen);
    // The shell says when something cannot be saved.
    drop(settings.set(UI_SETTINGS, &chosen.to_value()));
    cx.refresh_windows();
}

pub fn profile(cx: &App) -> Profile {
    profile_in(cx.keating().store.settings())
}

pub fn change_profile(change: impl FnOnce(&mut Profile), cx: &mut App) {
    let settings = cx.keating().store.settings();
    let mut profile = profile_in(settings);
    let before = profile.clone();
    change(&mut profile);
    if profile == before {
        return;
    }
    profile.stamp(&time::format(now()).unwrap_or_default());
    drop(match profile.text("notes") {
        "" => settings.remove(OLD_NOTES),
        notes => settings.set_text(OLD_NOTES, notes),
    });
    drop(settings.set(PROFILE, &profile.to_value()));
    cx.refresh_windows();
}

/// Forgets everything the learner said about themselves in the profile.
pub fn clear_profile(cx: &mut App) {
    let settings = cx.keating().store.settings();
    drop((settings.remove(PROFILE), settings.remove(OLD_NOTES)));
    cx.refresh_windows();
}
