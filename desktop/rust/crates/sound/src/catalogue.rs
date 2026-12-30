//! What every cue sounds like. The tables are those of the web app, recorded in `desktop/contract/sounds.json` by
//! `bun desktop/scripts/record-sounds.ts`; `docs/design/sound-identity.md` has the reasoning. The rules beside them are
//! the Rust version of `web/src/keating/sound/catalogue.ts`.

use std::{collections::HashMap, sync::LazyLock};

use keating_contracts::sound::SoundCategory;
use serde::Deserialize;

use crate::recipes::Recipe;

#[derive(Debug, Deserialize)]
pub struct Catalogue {
    /// How many takes there are of each recording, so that a sound that repeats never repeats exactly.
    pub recordings: HashMap<String, usize>,
    /// How loud each category sits at the usual volumes, in dB.
    pub mix: HashMap<SoundCategory, f32>,
    cues: HashMap<String, Cue>,
}

#[derive(Debug, Deserialize)]
pub struct Cue {
    pub category: SoundCategory,
    pub layers: Vec<Layer>,
    /// Level of the whole cue in dB, set by measuring it, so that every cue of a category lands where it should.
    #[serde(default)]
    pub level: f32,
    /// Still heard when the learner asks for essential sounds only.
    #[serde(default)]
    pub essential: bool,
    /// Least time between two plays, in milliseconds.
    #[serde(default = "cooldown")]
    pub cooldown: u64,
    /// How many may sound at once before the oldest gives way.
    #[serde(default = "voices")]
    pub voices: usize,
}

fn cooldown() -> u64 {
    30
}

fn voices() -> usize {
    3
}

/// Notes are semitones from the A at 440 Hz.
#[derive(Debug, Deserialize)]
pub struct Layer {
    pub source: Source,
    /// Seconds after the cue starts.
    #[serde(default)]
    pub at: f32,
    /// Level against the cue's other layers, in dB.
    #[serde(default)]
    pub gain: f32,
    /// The note it plays. A layer without one is a noise: it follows the pitch only loosely, and drifts a little on
    /// each play.
    pub note: Option<f32>,
    /// The note a glide ends on.
    pub to: Option<f32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    File(String),
    Recipe(Recipe),
}

pub static CATALOGUE: LazyLock<Catalogue> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../contract/sounds.json")).expect("the recorded sounds can be read")
});

/// The key every note is in, A major pentatonic, as semitones above any A.
const KEY: [i32; 5] = [0, 2, 4, 7, 9];

/// Moves a note by some semitones and on to the nearest note of the key, the upper one of two. A game that raises its
/// pitch by one for every right answer in a row then climbs a scale. The step that says "not quite" is outside the key on
/// purpose, so it moves exactly.
pub fn transpose(note: f32, semitones: f32) -> f32 {
    let is_in_key = |note: f32| note.fract() == 0.0 && KEY.contains(&(note as i32).rem_euclid(12));
    let moved = note + semitones;
    if semitones == 0.0 || !is_in_key(note) {
        return moved;
    }
    let near = (moved + 0.5).floor();
    let steps = (0..12).flat_map(|away| [near + away as f32, near - away as f32]);
    steps.into_iter().find(|note| is_in_key(*note)).unwrap_or(moved)
}

/// Other words that surfaces use for an event the catalogue already names.
fn same_event(event: &str) -> &str {
    match event {
        "incorrect" => "wrong",
        "partly" => "partial",
        "done" | "finish" | "finished" | "completed" => "complete",
        "failed" | "failure" => "error",
        event => event,
    }
}

/// Where to look for an event whose own family has no sound for it, in this order.
const FAMILIES: [&str; 5] = ["quiz", "arcade", "kit", "companion", "chat"];

/// Finds the cue for an id. An id the catalogue does not list falls back to its family and event (`arcade.trace.combo` is
/// `arcade.combo`), then to a shorter form of itself, then to the same event in another family (`question.correct` is
/// `quiz.correct`), then to the family's plain sound. Nothing means silence, which is what an id nobody planned for gets.
pub fn resolve(id: &str) -> Option<(&'static str, &'static Cue)> {
    let id = id.trim().to_lowercase();
    let mut parts = id.split('.');
    let family = parts.next().unwrap_or_default();
    let events: Vec<_> = parts.map(same_event).collect();
    let mut candidates = Vec::new();
    for end in (1..=events.len()).rev() {
        candidates.push(format!("{family}.{}", events[..end].join(".")));
        candidates.push(format!("{family}.{}", events[end - 1]));
    }
    for event in events.iter().rev() {
        candidates.extend(FAMILIES.map(|other| format!("{other}.{event}")));
    }
    candidates.push(family.to_owned());
    candidates
        .iter()
        .find_map(|name| CATALOGUE.cues.get_key_value(name.as_str()))
        .map(|(name, cue)| (name.as_str(), cue))
}

/// Every cue there is, by name.
pub fn cues() -> impl Iterator<Item = (&'static str, &'static Cue)> {
    CATALOGUE.cues.iter().map(|(name, cue)| (name.as_str(), cue))
}
