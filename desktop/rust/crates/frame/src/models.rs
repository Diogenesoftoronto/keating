//! Which model teaches.

use std::sync::Arc;

use gpui::App;
use keating_contracts::model::{Model, ThinkingLevel};
use keating_tutor::{
    conversation::Desk,
    models,
    prompt::{self, Surroundings},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{ActiveKeating as _, Subject, clock};

const PREFERENCES: &str = "keating_model_prefs";
/// The web app remembers so many.
const MOST_RECENT: usize = 8;

/// What the web app remembers about the learner's models. Fields that this app does not know stay as they are.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    recent_models: Vec<Recent>,
    default_chat_model_key: Option<String>,
    #[serde(flatten)]
    rest: Map<String, Value>,
}

#[derive(Deserialize, Serialize)]
struct Recent {
    key: String,
    timestamp: i64,
    /// The web app does not write this, and does not mind it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    thinking: Option<ThinkingLevel>,
}

fn key(model: &Model) -> String {
    format!("{}/{}", model.provider(), model.id())
}

/// The model with this name among everything the learner can ask.
pub fn find(key: &str, cx: &App) -> Option<Model> {
    let connected = cx.keating().connected.as_ref()?;
    let (provider, id) = key.split_once('/')?;
    if connected.keys.contains(provider)
        && let Some(model) = models::find(key)
    {
        return Some(model.clone());
    }
    let (_, models) = connected.servers.iter().find(|(name, _)| name == provider)?;
    models.iter().find(|model| model.id() == id).cloned()
}

/// The model for a new lesson: the learner's standard one, else the one they used last, else the first of a
/// provider that they connected. Nothing while there is nobody to ask.
pub fn chosen(cx: &App) -> Option<(Model, ThinkingLevel)> {
    let preferences: Preferences = cx.keating().store.settings().get(PREFERENCES).unwrap_or_default();
    let standard = preferences.default_chat_model_key.as_deref();
    let mut recent = preferences.recent_models;
    recent.sort_by_key(|recent| std::cmp::Reverse((Some(recent.key.as_str()) == standard, recent.timestamp)));
    let known = standard.into_iter().chain(recent.iter().map(|recent| recent.key.as_str())).find_map(|key| {
        let thinking = recent.iter().find(|recent| recent.key == key).and_then(|recent| recent.thinking);
        Some((find(key, cx)?, thinking.unwrap_or(ThinkingLevel::Medium)))
    });
    known.or_else(|| {
        let connected = cx.keating().connected.as_ref()?;
        let first = models::first_choice(|provider| connected.keys.contains(provider)).cloned();
        let on_server = || connected.servers.iter().find_map(|(_, models)| models.first().cloned());
        Some((first.or_else(on_server)?, ThinkingLevel::Medium))
    })
}

/// Everything the learner can choose from, by provider.
pub fn offered(cx: &App) -> Vec<(String, Vec<Model>)> {
    let Some(connected) = &cx.keating().connected else { return Vec::new() };
    let with_key = models::providers().iter().filter(|provider| connected.keys.contains(&provider.id));
    let with_key = with_key.map(|provider| (provider.name.clone(), provider.models().to_vec()));
    with_key.chain(connected.servers.iter().cloned()).collect()
}

/// Remembers a choice, so that the next lesson begins with it.
pub fn remember(model: &Model, thinking: ThinkingLevel, cx: &App) {
    let settings = cx.keating().store.settings();
    let mut preferences: Preferences = settings.get(PREFERENCES).unwrap_or_default();
    let key = key(model);
    preferences.recent_models.retain(|recent| recent.key != key);
    let recent = Recent { key, timestamp: clock::now(), thinking: Some(thinking) };
    preferences.recent_models.insert(0, recent);
    preferences.recent_models.truncate(MOST_RECENT);
    drop(settings.set(PREFERENCES, &preferences));
}

/// What the tutor brings to each turn of a lesson: who it is, what it knows of the learner, and its tools.
pub(crate) fn desk(session: &str, beside: Option<&Subject>, cx: &App) -> Arc<dyn Desk> {
    let here = Surroundings { beside: beside.map(|subject| subject.tutor.clone()), ..Surroundings::default() };
    prompt::desk(cx.keating().store.clone(), session, here)
}
