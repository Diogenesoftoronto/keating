//! Which model teaches.

use std::sync::Arc;

use gpui::{App, AsyncApp, Task};
use keating_contracts::model::{Model, ThinkingLevel};
use keating_core::failure::Result;
use keating_store::providers::Provider;
use keating_tutor::{
    conversation::Desk,
    models, notorganic,
    prompt::{self, Surroundings},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{ActiveKeating as _, Subject, clock, work};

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
        return Some(model);
    }
    let (_, models) = connected.servers.iter().find(|(name, _)| name == provider)?;
    models.iter().find(|model| model.id() == id).cloned()
}

/// The model of a saved lesson, as the learner's own lists describe it. What the lesson itself says about it can come
/// from somebody else's file, and the learner's key would go to the address in it.
pub(crate) fn of_lesson(saved: &Model, servers: &[Provider]) -> Option<Model> {
    if saved.provider() == notorganic::ID || models::provider(saved.provider()).is_some() {
        return models::find(&key(saved));
    }
    let server = servers.iter().find(|server| server.name == saved.provider())?;
    let by_hand = server.models.iter().flatten().find(|model| model.id() == saved.id()).cloned();
    let harmless = |(name, _): &(&String, &Value)| !["api", "baseUrl", "headers"].contains(&name.as_str());
    let fields = saved.fields().iter().filter(harmless).map(|(name, value)| (name.clone(), value.clone()));
    let model = by_hand.unwrap_or_else(|| Model::new(fields.collect()));
    models::by_hand(&server.name, &server.kind, &server.base_url, &[model]).pop()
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
        let first = models::first_choice(|provider| connected.keys.contains(provider));
        let on_server = || connected.servers.iter().find_map(|(_, models)| models.first().cloned());
        Some((first.or_else(on_server)?, ThinkingLevel::Medium))
    })
}

/// Everything the learner can choose from, by provider.
pub fn offered(cx: &App) -> Vec<(String, Vec<Model>)> {
    let Some(connected) = &cx.keating().connected else { return Vec::new() };
    let of_account = connected.account.iter().map(|models| (notorganic::NAME.to_owned(), models.clone()));
    let providers = models::providers();
    let with_key = providers.iter().filter(|provider| connected.keys.contains(&provider.id));
    let with_key = with_key.map(|provider| (provider.name.clone(), provider.models().to_vec()));
    let all = of_account.chain(with_key).chain(connected.servers.iter().cloned());
    all.filter(|(_, models)| !models.is_empty()).collect()
}

/// Asks models.dev for new models, and draws again when there are some. It asks at most once an hour, unless `force`
/// says that the learner wants to know now. When nobody answers, the list stays as it is.
pub fn refresh(force: bool, cx: &mut App) -> Task<Result<()>> {
    let Some(news) = cx.keating().news.clone() else { return Task::ready(Ok(())) };
    let asking = work(async move { news.refresh(force).await }, cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        if asking.await? {
            cx.update(|cx| cx.refresh_windows());
        }
        Ok(())
    })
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
    let keating = cx.keating();
    let here = Surroundings {
        search: keating.search.clone(),
        workspace: keating.workspace.clone(),
        beside: beside.map(|subject| subject.tutor.clone()),
        ..Surroundings::default()
    };
    prompt::desk(keating.store.clone(), session, here)
}
