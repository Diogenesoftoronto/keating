//! What a learner decides about sound: the Rust version of `web/src/keating/sound/settings.ts`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The kinds of sound, each with a volume of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SoundCategory {
    Interface,
    Learning,
    Companion,
    Games,
    Music,
}

impl SoundCategory {
    pub const ALL: [Self; 5] = [Self::Interface, Self::Learning, Self::Companion, Self::Games, Self::Music];
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundSettings {
    /// The one switch that silences everything Keating plays by itself.
    pub muted: bool,
    /// Keeps only the cues that say how an answer went, that a reply is ready or that something failed.
    pub essential_only: bool,
    /// Overall volume, 0 to 100.
    pub volume: f64,
    /// Volume of each category, 0 to 100.
    pub levels: Levels,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Levels {
    pub interface: f64,
    pub learning: f64,
    pub companion: f64,
    pub games: f64,
    pub music: f64,
}

const VOLUME: f64 = 70.0;
const LEVEL: f64 = 80.0;

impl Default for Levels {
    fn default() -> Self {
        Self { interface: LEVEL, learning: LEVEL, companion: LEVEL, games: LEVEL, music: LEVEL }
    }
}

impl Default for SoundSettings {
    fn default() -> Self {
        Self { muted: false, essential_only: false, volume: VOLUME, levels: Levels::default() }
    }
}

impl Levels {
    pub fn of(&self, category: SoundCategory) -> f64 {
        match category {
            SoundCategory::Interface => self.interface,
            SoundCategory::Learning => self.learning,
            SoundCategory::Companion => self.companion,
            SoundCategory::Games => self.games,
            SoundCategory::Music => self.music,
        }
    }

    pub fn set(&mut self, category: SoundCategory, level: f64) {
        *match category {
            SoundCategory::Interface => &mut self.interface,
            SoundCategory::Learning => &mut self.learning,
            SoundCategory::Companion => &mut self.companion,
            SoundCategory::Games => &mut self.games,
            SoundCategory::Music => &mut self.music,
        } = level;
    }
}

/// How loud a slider at this place is. The usual place changes nothing.
fn slider(position: f64, usual: f64) -> f64 {
    (position / usual).powi(2)
}

impl SoundSettings {
    /// Reads stored choices, whatever shape they are in. Before the sound system there was one switch, for flashcards.
    /// A learner who turned that off asked Keating to be quiet, so for them the sounds start muted.
    pub fn read(stored: &Value, flashcards: &Value) -> Self {
        if !stored.is_object() && !stored.is_array() {
            return Self { muted: *flashcards == Value::Bool(false), ..Self::default() };
        }
        let percent =
            |value: &Value, usual: f64| value.as_f64().map_or(usual, |value| (value.clamp(0.0, 100.0) + 0.5).floor());
        let mut levels = Levels::default();
        for category in SoundCategory::ALL {
            let name = serde_json::to_value(category).unwrap_or_default();
            levels.set(category, percent(&stored["levels"][name.as_str().unwrap_or_default()], LEVEL));
        }
        Self {
            muted: stored["muted"] == true,
            essential_only: stored["essentialOnly"] == true,
            volume: percent(&stored["volume"], VOLUME),
            levels,
        }
    }

    /// The gain of everything together: 1 at the usual volume, 0 while muted.
    pub fn master(&self) -> f64 {
        if self.muted { 0.0 } else { slider(self.volume, VOLUME) }
    }

    /// The gain of one category under the master: 1 at its usual volume.
    pub fn gain(&self, category: SoundCategory) -> f64 {
        slider(self.levels.of(category), LEVEL)
    }
}
