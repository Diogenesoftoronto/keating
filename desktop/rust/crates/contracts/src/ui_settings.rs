//! What a learner chose about the interface, kept under one name in the web
//! app's local storage. The Rust version of the part of
//! `web/src/keating/ui-settings.ts` that this app uses. Choices it does not
//! know stay as they are.

use serde::Deserialize as _;
use serde_json::{Map, Value};

use crate::{model::ThinkingLevel, sound::SoundSettings};

/// The name in the local storage.
pub const UI_SETTINGS: &str = "keating_ui_settings";

/// The typeface of what the tutor writes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ReplyTypeface {
    #[default]
    Serif,
    Sans,
    Mono,
}

impl ReplyTypeface {
    pub const ALL: [Self; 3] = [Self::Serif, Self::Sans, Self::Mono];

    fn key(self) -> &'static str {
        match self {
            Self::Serif => "serif",
            Self::Sans => "sans",
            Self::Mono => "mono",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct UiSettings {
    pub reply_typeface: ReplyTypeface,
    /// How long a model thinks in a new lesson.
    pub reasoning_level: ThinkingLevel,
    /// Shows which tools the tutor used.
    pub show_tool_ui: bool,
    /// Shows what the model thought.
    pub show_reasoning: bool,
    /// Shows it open.
    pub auto_expand_reasoning: bool,
    /// Lets the tutor look something up on the web.
    pub may_search: bool,
    /// Mute, volumes and what plays, for every sound that Keating makes by itself.
    pub sound: SoundSettings,
    /// Sparks, confetti and the like. Without them the games are calm.
    pub visual_effects: bool,
    /// Everything as it is stored.
    all: Map<String, Value>,
}

impl Default for UiSettings {
    fn default() -> Self {
        Self::read(&Value::Null)
    }
}

impl UiSettings {
    /// Reads what is stored. Anything that is wrong counts as not chosen.
    pub fn read(stored: &Value) -> Self {
        let is = |name: &str, usual: bool| stored[name].as_bool().unwrap_or(usual);
        let typeface = stored["replyTypeface"].as_str();
        // The other one is an older name.
        let search = stored.get("webSearch").or_else(|| stored.get("googleGrounding"));
        Self {
            reply_typeface: ReplyTypeface::ALL
                .into_iter()
                .find(|known| Some(known.key()) == typeface)
                .unwrap_or_default(),
            reasoning_level: ThinkingLevel::deserialize(&stored["reasoningLevel"]).unwrap_or(ThinkingLevel::Medium),
            show_tool_ui: is("showToolUi", false),
            show_reasoning: is("showReasoning", true),
            auto_expand_reasoning: is("autoExpandReasoning", false),
            may_search: search.is_none_or(|search| search != "off"),
            sound: SoundSettings::read(&stored["sound"], &stored["flashcardSoundEnabled"]),
            visual_effects: is("visualEffects", true),
            all: stored.as_object().cloned().unwrap_or_default(),
        }
    }

    /// As the web app stores it.
    pub fn to_value(&self) -> Value {
        let mut all = self.all.clone();
        let chosen: [(&str, Value); 8] = [
            ("replyTypeface", self.reply_typeface.key().into()),
            ("reasoningLevel", self.reasoning_level.name().into()),
            ("showToolUi", self.show_tool_ui.into()),
            ("showReasoning", self.show_reasoning.into()),
            ("autoExpandReasoning", self.auto_expand_reasoning.into()),
            ("webSearch", if self.may_search { "auto" } else { "off" }.into()),
            ("sound", serde_json::to_value(&self.sound).unwrap_or_default()),
            ("visualEffects", self.visual_effects.into()),
        ];
        all.extend(chosen.map(|(name, value)| (name.to_owned(), value)));
        Value::Object(all)
    }
}
