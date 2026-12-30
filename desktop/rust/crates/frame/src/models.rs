//! Which model teaches.

use std::sync::Arc;

use gpui::{App, AsyncApp, Task};
use keating_contracts::model::{Model, ThinkingLevel};
use keating_core::failure::Result;
use keating_store::providers::Provider;
use keating_tutor::{
    conversation::Desk,
    models, notorganic,
    offline::ID as OFFLINE,
    prompt::{self, Surroundings},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{ActiveKeating as _, Connected, Subject, clock, offline, work};

const PREFERENCES: &str = keating_tutor::network::MODEL_PREFERENCES;
/// The web app remembers so many.
const MOST_RECENT: usize = 7;

/// What the web app remembers about the learner's models. Fields that this app does not know stay as they are.
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    hidden_providers: Vec<String>,
    recent_models: Vec<Recent>,
    custom_models: Vec<OwnModel>,
    #[serde(skip_serializing_if = "Option::is_none")]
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

/// A model that the learner added by hand, as the web app keeps it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OwnModel {
    /// Its name in the settings. [`add_own`] makes it.
    pub key: String,
    pub id: String,
    pub name: String,
    /// Whose key it is asked with.
    pub provider: String,
    /// `openai-completions`, `openai-responses`, `anthropic-messages` or `google`.
    pub api: String,
    /// Nothing for the usual address of the provider.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    pub reasoning: bool,
    pub vision: bool,
}

/// Nobody said how much a model that was added by hand can write.
const USUAL_ANSWER: u64 = 4096;

impl OwnModel {
    /// The model as it is asked. Nothing when nobody knows where it is.
    fn model(&self, connected: &Connected) -> Option<Model> {
        let api = if self.api == "google" { "google-generative-ai" } else { &self.api };
        let siblings = connected.servers.iter().find(|(name, _)| *name == self.provider).map(|(_, models)| &models[..]);
        let of_provider = models::of(&self.provider);
        let siblings = siblings.unwrap_or(&of_provider);
        let address = self.base_url.as_deref().filter(|address| !address.is_empty()).or_else(|| {
            let same = siblings.iter().find(|model| model.api() == api).or(siblings.first())?;
            Some(same.base_url())
        })?;
        let model = json!({
            "id": self.id,
            "name": self.name,
            "provider": self.provider,
            "api": api,
            "baseUrl": address,
            "reasoning": self.reasoning,
            "input": if self.vision { vec!["text", "image"] } else { vec!["text"] },
            "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
            "contextWindow": 0,
            "maxTokens": USUAL_ANSWER,
        });
        Some(Model::new(model.as_object().cloned()?))
    }
}

fn preferences(cx: &App) -> Preferences {
    cx.keating().store.settings().get(PREFERENCES).unwrap_or_default()
}

fn change_preferences(change: impl FnOnce(&mut Preferences), cx: &mut App) {
    let mut preferences = preferences(cx);
    change(&mut preferences);
    // The shell says when something cannot be saved.
    drop(cx.keating().store.settings().set(PREFERENCES, &preferences));
    cx.refresh_windows();
}

/// The name of a model in the settings, as in the web app.
fn key(model: &Model) -> String {
    format!("{}::{}::{}", model.provider(), model.api(), model.id())
}

/// The provider and the id in such a name. The first versions of this app wrote `provider/id`.
fn read_key(key: &str) -> Option<(&str, &str)> {
    match key.split_once("::") {
        Some((provider, rest)) => Some((provider, rest.split_once("::")?.1)),
        None => key.split_once('/'),
    }
}

/// The model with this name among everything the learner can ask.
pub fn find(key: &str, cx: &App) -> Option<Model> {
    find_in(key, &preferences(cx), cx)
}

fn find_in(key: &str, preferences: &Preferences, cx: &App) -> Option<Model> {
    let connected = cx.keating().connected.as_ref()?;
    let (provider, id) = read_key(key)?;
    let here = |models: &[Model]| models.iter().find(|model| model.id() == id).cloned();
    if provider == OFFLINE {
        return here(&offline::models_here(cx));
    }
    if provider == notorganic::ID {
        // Until Not Organic has said which models there are, the usual ones can be asked.
        return here(connected.account.as_ref()?).or_else(|| here(&models::of(provider)));
    }
    let server = connected.servers.iter().find(|(name, _)| name == provider);
    let known = match server {
        Some((_, models)) => here(models),
        None if connected.keys.contains(provider) => here(&models::of(provider)),
        None => return None,
    };
    known.or_else(|| {
        let own = preferences.custom_models.iter().find(|own| own.provider == provider && own.id == id)?;
        own.model(connected)
    })
}

/// The model of a saved lesson, as the learner's own lists describe it. What the lesson itself says about it can come
/// from somebody else's file, and the learner's key would go to the address in it.
pub(crate) fn of_lesson(saved: &Model, servers: &[Provider], cx: &App) -> Option<Model> {
    let of_learner = || {
        let own = own(cx).into_iter().find(|own| own.provider == saved.provider() && own.id == saved.id())?;
        own.model(cx.keating().connected.as_ref()?)
    };
    // A tutor on this computer keeps its lesson also when it is gone. It says then how to get it back.
    if [notorganic::ID, OFFLINE].contains(&saved.provider()) || models::provider(saved.provider()).is_some() {
        let known = models::of(saved.provider()).iter().find(|model| model.id() == saved.id()).cloned();
        return known.or_else(of_learner);
    }
    let server = servers.iter().find(|server| server.name == saved.provider())?;
    let by_hand = server.models.iter().flatten().find(|model| model.id() == saved.id()).cloned();
    let harmless = |(name, _): &(&String, &Value)| !["api", "baseUrl", "headers"].contains(&name.as_str());
    let fields = saved.fields().iter().filter(harmless).map(|(name, value)| (name.clone(), value.clone()));
    let model = by_hand.unwrap_or_else(|| Model::new(fields.collect()));
    models::by_hand(&server.name, &server.kind, &server.base_url, &[model]).pop()
}

/// The model for a new lesson: the learner's standard one, else the one they used last, else the first of a
/// provider that they connected, else a tutor on this computer. Nothing while there is nobody to ask.
pub fn chosen(cx: &App) -> Option<(Model, ThinkingLevel)> {
    let mut preferences = preferences(cx);
    let usual = crate::ui_settings(cx).reasoning_level;
    preferences.recent_models.sort_by_key(|recent| std::cmp::Reverse(recent.timestamp));
    let recent = &preferences.recent_models;
    let standard = preferences.default_chat_model_key.as_deref();
    for key in standard.into_iter().chain(recent.iter().map(|recent| recent.key.as_str())) {
        if let Some(model) = find_in(key, &preferences, cx) {
            let thinking = recent.iter().find(|recent| recent.key == key).and_then(|recent| recent.thinking);
            return Some((model, thinking.unwrap_or(usual)));
        }
        // What was meant for a tutor on this computer goes to nobody else while nobody has looked whether it is there.
        if !offline::is_known(cx) && read_key(key).is_some_and(|(provider, _)| provider == OFFLINE) {
            return None;
        }
    }
    let connected = cx.keating().connected.as_ref()?;
    let account = connected.account.as_ref().and_then(|models| models.first().cloned());
    let with_key = || models::first_choice(|provider| connected.keys.contains(provider));
    let on_server = || connected.servers.iter().find_map(|(_, models)| models.first().cloned());
    let on_this_computer = || offline::models_here(cx).into_iter().next();
    Some((account.or_else(with_key).or_else(on_server).or_else(on_this_computer)?, usual))
}

/// Everything the learner can choose from, by provider. Providers that they hid are left out. A tutor for this
/// computer is there before it is downloaded, and its group says so: ask [`offline::is_missing`] before you use it.
pub fn offered(cx: &App) -> Vec<(String, Vec<Model>)> {
    let Some(connected) = &cx.keating().connected else { return Vec::new() };
    let preferences = preferences(cx);
    let account = connected.account.iter().map(|models| (notorganic::ID, notorganic::NAME, &models[..]));
    let providers = models::providers();
    let with_key = providers.iter().filter(|provider| connected.keys.contains(&provider.id));
    let with_key = with_key.map(|provider| (provider.id.as_str(), provider.name.as_str(), provider.models()));
    let servers = connected.servers.iter().map(|(name, models)| (name.as_str(), name.as_str(), &models[..]));
    let all = account.chain(with_key).chain(servers);
    let shown = all.filter(|(id, ..)| !preferences.hidden_providers.iter().any(|hidden| hidden == id));
    let here = offline::tutors(cx).iter().map(|(model, status)| (offline::place(status), vec![model.clone()]));
    shown
        .map(|(id, name, models)| {
            let own = preferences.custom_models.iter().filter(|own| own.provider == id);
            let own = own.filter(|own| models.iter().all(|model| model.id() != own.id));
            let own = own.filter_map(|own| own.model(connected));
            (name.to_owned(), models.iter().cloned().chain(own).collect())
        })
        .filter(|(_, models): &(String, Vec<Model>)| !models.is_empty())
        .chain(here)
        .collect()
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
    let mut preferences = preferences(cx);
    let known = (model.provider(), model.id());
    preferences.recent_models.retain(|recent| read_key(&recent.key) != Some(known));
    let recent = Recent { key: key(model), timestamp: clock::now(), thinking: Some(thinking) };
    preferences.recent_models.insert(0, recent);
    preferences.recent_models.truncate(MOST_RECENT);
    drop(cx.keating().store.settings().set(PREFERENCES, &preferences));
}

/// The model that the learner wants for every new lesson. Nothing when it is the one they used last.
pub fn standard(cx: &App) -> Option<String> {
    preferences(cx).default_chat_model_key
}

pub fn set_standard(model: Option<&Model>, cx: &mut App) {
    change_preferences(|preferences| preferences.default_chat_model_key = model.map(key), cx);
}

/// How long models think in new lessons, whatever was chosen in one before.
pub fn set_thinking(level: ThinkingLevel, cx: &mut App) {
    crate::change_ui_settings(|settings| settings.reasoning_level = level, cx);
    change_preferences(
        |preferences| preferences.recent_models.iter_mut().for_each(|recent| recent.thinking = None),
        cx,
    );
}

/// Whether the models of this provider are offered where a learner chooses one.
pub fn is_shown(provider: &str, cx: &App) -> bool {
    !preferences(cx).hidden_providers.iter().any(|hidden| hidden == provider)
}

pub fn set_shown(provider: &str, is_shown: bool, cx: &mut App) {
    change_preferences(
        |preferences| {
            preferences.hidden_providers.retain(|hidden| hidden != provider);
            if !is_shown {
                preferences.hidden_providers.push(provider.to_owned());
            }
        },
        cx,
    );
}

/// The models that the learner added by hand.
pub fn own(cx: &App) -> Vec<OwnModel> {
    preferences(cx).custom_models
}

pub fn add_own(model: OwnModel, cx: &mut App) {
    let model = OwnModel { key: format!("{}::{}::{}", model.provider, model.api, model.id), ..model };
    change_preferences(
        |preferences| {
            preferences.custom_models.retain(|known| known.key != model.key);
            preferences.custom_models.push(model);
        },
        cx,
    );
}

pub fn remove_own(model: &OwnModel, cx: &mut App) {
    change_preferences(|preferences| preferences.custom_models.retain(|known| known.key != model.key), cx);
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
