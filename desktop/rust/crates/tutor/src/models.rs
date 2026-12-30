//! The models a learner can choose: those of the providers that Keating knows,
//! and those on a server of the learner's own. The Rust version of
//! `web/src/lib/provider-models.ts`, `model-catalog.ts` and
//! `provider-key-test.ts`.

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, LazyLock, PoisonError, RwLock},
    time::Duration,
};

use keating_contracts::model::Model;
use keating_core::failure::{Failure, Result, told};
use reqwest::{Client, Method, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{network::Key, notorganic, offline, provider, search::Hosted};

mod news;

pub use news::News;

/// Someone who offers models and wants a key for it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    /// For the learner.
    pub name: String,
    /// The page that explains how to get a key.
    pub key_page: String,
    /// The model for a learner who has just connected this provider, unless there is one of these families of models.
    default: String,
    #[serde(default)]
    families: Vec<String>,
    /// Models that Keating describes itself, whatever others say about them.
    #[serde(default)]
    own: Vec<String>,
    pub(crate) search: Option<Hosted>,
    models: Arc<[Model]>,
}

impl Provider {
    /// In the order of the web app's picker, but the one for a new learner comes first.
    pub fn models(&self) -> &[Model] {
        &self.models
    }
}

/// These need a sign-in. A key that a learner could paste does not exist.
const SIGN_IN_ONLY: [&str; 2] = ["openai-codex", "github-copilot"];
/// The subscriptions with which a learner can sign in to the older app, under their names among the saved keys.
const OLD_SIGN_INS: [(&str, &str); 3] =
    [("oauth:anthropic", "Claude"), ("oauth:openai-codex", "ChatGPT"), ("oauth:github-copilot", "GitHub Copilot")];
/// Who answers a learner that has connected several providers and chosen none.
const FIRST_CHOICES: [&str; 5] = [notorganic::ID, "anthropic", "openai", "google", "inception"];

/// The list that comes with the app, also with models that this app cannot ask.
static RECORDED: LazyLock<Vec<Provider>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Recorded {
        providers: Vec<Provider>,
    }
    let recorded = include_str!("../../../../contract/models.json");
    let mut providers = serde_json::from_str::<Recorded>(recorded).expect("the recorded models can be read").providers;
    providers.retain(|provider| !SIGN_IN_ONLY.contains(&provider.id.as_str()));
    providers
});

/// The list that counts now.
static OFFERED: LazyLock<RwLock<Vec<Arc<Provider>>>> =
    LazyLock::new(|| RwLock::new(brought_up_to_date(&BTreeMap::new()).0));

/// The list with what models.dev says about each provider, and whether it says anything at all.
fn brought_up_to_date(news: &BTreeMap<String, Value>) -> (Vec<Arc<Provider>>, bool) {
    let mut has_news = false;
    let providers = RECORDED.iter().filter_map(|provider| {
        let entry = news.get(&provider.id).unwrap_or(&Value::Null);
        let is_own = |model: &Model| provider.own.iter().any(|id| id == model.id());
        let (own, known): (Vec<_>, Vec<_>) = provider.models.iter().cloned().partition(is_own);
        let published = news::published(&provider.id, entry, &known);
        has_news |= !published.is_empty();
        let mut models = HashMap::new();
        for model in known.into_iter().chain(published).chain(own) {
            // Some want an account or a region in their address, or speak a protocol that this app does not know.
            if provider::speaks(&model) {
                models.insert(model.id().to_owned(), model);
            }
        }
        let mut models: Vec<_> = models.into_values().collect();
        models.sort_by_cached_key(|model| (news::place(model.name()), news::place(model.id())));
        let mut defaults = news::preferred(entry, &provider.families).into_iter().chain([provider.default.as_str()]);
        if let Some(default) = defaults.find_map(|id| models.iter().position(|model| model.id() == id)) {
            models[..=default].rotate_right(1);
        }
        (!models.is_empty()).then(|| Arc::new(Provider { models: models.into(), ..provider.clone() }))
    });
    (providers.collect(), has_news)
}

/// Offers what models.dev says from now on, when it says anything.
fn offer(news: &BTreeMap<String, Value>) -> bool {
    let (providers, has_news) = brought_up_to_date(news);
    if has_news {
        *OFFERED.write().unwrap_or_else(PoisonError::into_inner) = providers;
    }
    has_news
}

/// Everyone whom a learner can connect with a key, in the order of the web app's picker.
pub fn providers() -> Vec<Arc<Provider>> {
    OFFERED.read().unwrap_or_else(PoisonError::into_inner).clone()
}

pub fn provider(id: &str) -> Option<Arc<Provider>> {
    providers().into_iter().find(|provider| provider.id == id)
}

/// The models of a provider. The one for a new learner comes first.
pub fn of(provider: &str) -> Arc<[Model]> {
    match provider {
        notorganic::ID => return notorganic::all_models().into(),
        offline::ID => return offline::models(),
        _ => {}
    }
    self::provider(provider).map(|provider| provider.models.clone()).unwrap_or_default()
}

/// Finds a model by its name in settings, `provider/id`.
pub fn find(name: &str) -> Option<Model> {
    let (provider, id) = name.split_once('/')?;
    of(provider).iter().find(|model| model.id() == id).cloned()
}

/// The learner's sign-ins that only the older app can use, as the learner knows them. `keys` are the names of all
/// saved keys. The sign-ins themselves stay as they are, for a learner who goes back.
pub fn unusable_sign_ins(keys: impl IntoIterator<Item = impl AsRef<str>>) -> Vec<&'static str> {
    let known = |key: &str| OLD_SIGN_INS.iter().find(|(name, _)| *name == key).map(|(_, subscription)| *subscription);
    keys.into_iter().filter_map(|key| known(key.as_ref())).collect()
}

/// The model for a learner who has not chosen one, of the providers that are connected.
pub fn first_choice(is_connected: impl Fn(&str) -> bool) -> Option<Model> {
    let all = providers();
    let all = all.iter().map(|provider| provider.id.as_str());
    let mut candidates = FIRST_CHOICES.into_iter().chain(all).filter(|id| is_connected(id));
    candidates.find_map(|id| of(id).first().cloned())
}

/// What came out when a key was tried.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyCheck {
    /// Whether the provider takes the key. Nothing when that could not be found out.
    pub is_accepted: Option<bool>,
    pub sentence: &'static str,
}

impl KeyCheck {
    pub fn unknown(sentence: &'static str) -> Self {
        Self { is_accepted: None, sentence }
    }
}

const KEY_LIMIT: Duration = Duration::from_secs(20);
const SERVER_LIMIT: Duration = Duration::from_secs(20);

fn client(limit: Duration) -> Result<Client> {
    let client = Client::builder().user_agent("Keating").connect_timeout(Duration::from_secs(10)).timeout(limit);
    client.build().map_err(Failure::hidden)
}

/// Tries a key for the provider of this model, with the cheapest question there is: which models it has.
pub async fn check_key(model: &Model, key: &Key) -> KeyCheck {
    let unknown = KeyCheck::unknown;
    let (Some(probe), Ok(client)) = (probe(model, key), client(KEY_LIMIT)) else {
        return unknown("This provider can't be checked automatically; send a message to try it.");
    };
    match client.get(probe.0).headers(probe.1).send().await.map(|response| response.status()) {
        Ok(status) if status.is_success() => {
            KeyCheck { is_accepted: Some(true), sentence: "The provider accepts this key." }
        }
        Ok(StatusCode::TOO_MANY_REQUESTS) => {
            KeyCheck { is_accepted: Some(true), sentence: "Key accepted (provider is rate limiting)." }
        }
        Ok(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) => {
            KeyCheck { is_accepted: Some(false), sentence: "The provider rejected this key." }
        }
        // Google says so in other words.
        Ok(StatusCode::BAD_REQUEST) if model.provider() == "google" => {
            KeyCheck { is_accepted: Some(false), sentence: "The provider rejected this key." }
        }
        Ok(_) => unknown("The provider gave no clear answer. Send a message to try the key."),
        Err(_) => unknown("Couldn't reach the provider. Check your connection and try again."),
    }
}

fn probe(model: &Model, key: &Key) -> Option<(String, reqwest::header::HeaderMap)> {
    // The list of Inception's models is public, so it says nothing about a key.
    if model.provider() == "inception" || (model.api() == "anthropic-messages" && model.provider() != "anthropic") {
        return None;
    }
    let path = match model.api() {
        "openai-completions" | "openai-responses" | "google-generative-ai" => "models",
        "mistral-conversations" | "anthropic-messages" => "v1/models",
        _ => return None,
    };
    let headers = provider::key_headers(model, key.reveal()).ok()?;
    Some((format!("{}/{path}", model.base_url().trim_end_matches('/')), headers))
}

/// The models on a server that the learner added. `kind` is what the web app
/// calls it: `ollama`, `llama.cpp`, `vllm`, `lmstudio`, `gateway`,
/// `openai-completions`, `openai-responses` or `synthetic`. The models belong
/// to a provider with the name that the learner gave the server.
pub async fn on_server(name: &str, kind: &str, address: &str, key: Option<&Key>) -> Result<Vec<Model>> {
    let server = Server { client: client(SERVER_LIMIT)?, address: address.trim().trim_end_matches('/'), key };
    let models = match kind {
        "ollama" => server.ollama().await?,
        "llama.cpp" => server.list("/v1", llama_cpp).await?,
        "vllm" => server.list("/v1", vllm).await?,
        "lmstudio" => server.list("/v1", lm_studio).await?,
        "gateway" => server.first_of(&["/v1", "/openai/v1", ""], kind).await?,
        "openai-completions" | "openai-responses" | "synthetic" => server.first_of(&["", "/v1"], kind).await?,
        _ => return Err(told("This server does not say which models it has. Add them by hand.")),
    };
    Ok(models.into_iter().map(|model| named(model, name)).collect())
}

fn named(mut model: Value, provider: &str) -> Model {
    model["provider"] = provider.into();
    Model::new(model.as_object().cloned().unwrap_or_default())
}

struct Server<'a> {
    client: Client,
    address: &'a str,
    key: Option<&'a Key>,
}

impl Server<'_> {
    async fn ask(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
        let mut request = self.client.request(method, format!("{}{path}", self.address));
        if let Some(key) = self.key {
            request = request.bearer_auth(key.reveal());
        }
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.map_err(|_| {
            told("Keating could not reach this server. Check that it is running and that its address is right.")
        })?;
        match response.status() {
            status if status.is_success() => {}
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(told("This server wants a key, or refused the one it got. Check the key and try again."));
            }
            _ => return Err(told("This server does not answer like a model server. Check its address and its kind.")),
        }
        let text = response.bytes().await.map_err(Failure::hidden)?;
        serde_json::from_slice(&text)
            .map_err(|_| told("This server does not answer like a model server. Check its address and its kind."))
    }

    /// Its list of models, each read by `read`.
    async fn list(&self, path: &str, read: fn(&Value, String) -> Option<Value>) -> Result<Vec<Value>> {
        let answer = self.ask(Method::GET, &format!("{path}/models"), None).await?;
        let models = answer["data"].as_array().or(answer.as_array()).map_or(&[][..], Vec::as_slice);
        Ok(models.iter().filter_map(|model| read(model, format!("{}{path}", self.address))).collect())
    }

    /// Servers put their list under different paths. The first that has models counts.
    async fn first_of(&self, paths: &[&str], kind: &str) -> Result<Vec<Value>> {
        let paths = if self.address.ends_with("/v1") { &[""][..] } else { paths };
        let api = if kind == "openai-responses" { "openai-responses" } else { "openai-completions" };
        let mut outcome = None;
        for path in paths {
            match self.list(path, compatible).await {
                Ok(models) if !models.is_empty() => {
                    let with_api = |mut model: Value| {
                        model["api"] = api.into();
                        model
                    };
                    return Ok(models.into_iter().map(with_api).collect());
                }
                Ok(none) => outcome = Some(Ok(none)),
                Err(failure) if outcome.is_none() => outcome = Some(Err(failure)),
                Err(_) => {}
            }
        }
        outcome.unwrap_or(Ok(Vec::new()))
    }

    /// Ollama tells about each model only when it is asked for it.
    async fn ollama(&self) -> Result<Vec<Value>> {
        let tags = self.ask(Method::GET, "/api/tags", None).await?;
        let names = tags["models"].as_array().into_iter().flatten().filter_map(|model| model["name"].as_str());
        let mut models = Vec::new();
        for name in names {
            // One model that cannot be read does not hide the others.
            let Ok(details) = self.ask(Method::POST, "/api/show", Some(json!({ "model": name }))).await else {
                continue;
            };
            let can =
                |what: &str| details["capabilities"].as_array().is_some_and(|all| all.iter().any(|one| one == what));
            // Without tools it cannot be Keating's tutor.
            if !can("tools") {
                continue;
            }
            let info = &details["model_info"];
            let architecture = info["general.architecture"].as_str().unwrap_or_default();
            let window = count(&info[format!("{architecture}.context_length")]).unwrap_or(8192);
            models.push(model(name, name, format!("{}/v1", self.address), can("thinking"), &["text"], window, window));
        }
        Ok(models)
    }
}

fn model(id: &str, name: &str, address: String, can_think: bool, input: &[&str], window: u64, most: u64) -> Value {
    json!({
        "id": id,
        "name": name,
        "api": "openai-completions",
        "provider": "",
        "baseUrl": address,
        "reasoning": can_think,
        "input": input,
        "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
        "contextWindow": window,
        "maxTokens": most,
    })
}

/// A number, or a text that begins with one.
fn count(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number.as_u64().or_else(|| number.as_f64().map(|number| number as u64)),
        Value::String(text) => {
            let digits = text.trim().chars().take_while(char::is_ascii_digit).collect::<String>();
            digits.parse().ok()
        }
        _ => None,
    }
}

fn first<'a>(model: &'a Value, fields: &[&str]) -> &'a Value {
    fields.iter().map(|field| &model[*field]).find(|value| !value.is_null()).unwrap_or(&Value::Null)
}

fn words(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn llama_cpp(entry: &Value, address: String) -> Option<Value> {
    let id = words(&entry["id"])?;
    let (window, most) = (count(&entry["context_length"]).unwrap_or(8192), count(&entry["max_tokens"]).unwrap_or(4096));
    Some(model(&id, &id, address, false, &["text"], window, most))
}

fn vllm(entry: &Value, address: String) -> Option<Value> {
    let id = words(&entry["id"])?;
    let window = count(&entry["max_model_len"]).unwrap_or(8192);
    Some(model(&id, &id, address, false, &["text"], window, window.min(4096)))
}

fn lm_studio(entry: &Value, address: String) -> Option<Value> {
    let id = words(&entry["id"])?;
    let window = count(first(entry, &["context_length", "max_context_length"])).unwrap_or(8192);
    let name = words(&entry["name"]).unwrap_or_else(|| id.clone());
    let most = count(&entry["max_tokens"]).unwrap_or(window);
    Some(with_inputs(model(&id, &name, address, can_think(entry), &[], window, most), entry))
}

fn compatible(entry: &Value, address: String) -> Option<Value> {
    let id = words(first(entry, &["id", "name"]))?.trim().to_owned();
    if id.is_empty() {
        return None;
    }
    let sizes = ["context_window", "context_length", "max_context_length", "max_model_len"];
    let window = count(first(entry, &sizes)).unwrap_or(0);
    let name = words(first(entry, &["display_name", "name"])).unwrap_or_else(|| id.clone());
    let usual = if window == 0 { 4096 } else { window };
    let most = count(first(entry, &["max_tokens", "max_output_tokens"])).unwrap_or(usual);
    Some(with_inputs(model(&id, &name, address, can_think(entry), &[], window, most), entry))
}

fn can_think(entry: &Value) -> bool {
    let said = entry["reasoning"].as_bool().or(entry["supports_reasoning"].as_bool());
    said.unwrap_or_else(|| match entry["capabilities"].as_array() {
        Some(all) => all.iter().any(|one| one == "thinking"),
        None => {
            let name = words(first(entry, &["id", "name"])).unwrap_or_default().to_lowercase();
            name.contains("thinking") || name.contains("reasoning")
        }
    })
}

/// What the model takes besides text. Servers have many names for it.
fn with_inputs(mut model: Value, entry: &Value) -> Value {
    let lists = [
        &entry["input"],
        &entry["inputModalities"],
        &entry["input_modalities"],
        &entry["modalities"],
        &entry["architecture"]["input_modalities"],
    ];
    let mut inputs: Vec<&str> = Vec::new();
    let named = lists.into_iter().filter_map(Value::as_array).flatten().filter_map(Value::as_str);
    let vision = (entry["vision"] == true).then_some("image");
    let id = entry["id"].as_str().unwrap_or_default().to_lowercase();
    let hears = ["thinkingmachines/inkling", "thinkingmachines/inkling:free"].contains(&id.as_str()).then_some("audio");
    for input in named.chain(vision).chain(hears) {
        if ["text", "image", "audio"].contains(&input) && !inputs.contains(&input) {
            inputs.push(input);
        }
    }
    if inputs.is_empty() {
        inputs.push("text");
    }
    let without_sound: Vec<_> = inputs.iter().filter(|input| **input != "audio").copied().collect();
    model["input"] = if without_sound.is_empty() { json!(["text"]) } else { json!(without_sound) };
    model["inputModalities"] = json!(inputs);
    model
}

/// Models that the learner added by hand to a server that does not list its own.
pub fn by_hand(name: &str, kind: &str, address: &str, models: &[Model]) -> Vec<Model> {
    let api = match kind {
        "openai-responses" | "anthropic-messages" => kind,
        _ => "openai-completions",
    };
    let complete = |model: &Model| {
        let mut model = model.clone();
        model.set("provider", name);
        if model.base_url().is_empty() {
            model.set("baseUrl", address);
        }
        if model.api().is_empty() {
            model.set("api", api);
        }
        model
    };
    models.iter().map(complete).collect()
}
