//! Brings the list of models up to date from models.dev, so that a new model
//! can be chosen without a new version of the app. The Rust version of
//! `web/src/lib/models-dev-catalog.ts` and of
//! `packages/runtime-config/src/model-families.ts`.
//!
//! That list is made by strangers. It tells what a model can do and what it
//! costs, but never where a request goes or with which headers.

use std::{
    cmp::Reverse,
    collections::BTreeMap,
    fs,
    io::{self, Read as _},
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

use flate2::read::GzDecoder;
use keating_contracts::{
    model::{Model, ThinkingLevel},
    text::is_blank,
};
use keating_core::failure::{Failure, Result, told};
use regex::Regex;
use reqwest::{
    StatusCode,
    header::{ACCEPT_ENCODING, CONTENT_ENCODING, ETAG, IF_NONE_MATCH},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json, value::RawValue};
use tokio::{
    sync::{Mutex, OnceCell},
    task::spawn_blocking,
};

use crate::clock;

const LIST: &str = "https://models.dev/api.json";
const FILE: &str = "models-dev.json";
/// How long an answer is new enough, in milliseconds.
const FRESH: i64 = 60 * 60 * 1000;
/// How long nobody asks again after a failure.
const RETRY: i64 = 60 * 1000;
const LIMIT: Duration = Duration::from_secs(20);
/// At the end of 2026 the whole list had 7.5 million bytes.
const MOST_BYTES: usize = 64 << 20;

const NO_NEWS: &str = "The newest list of models could not be loaded from models.dev. \
                       You can choose from the last one. Check your connection and try again.";

/// Asks models.dev for new models, and keeps its answer in a file for the next start. What it finds counts for the
/// whole program: [`super::providers`] has it. One is enough for an app.
pub struct News {
    address: String,
    file: PathBuf,
    /// Locked while somebody asks.
    last: OnceCell<Mutex<Last>>,
}

/// What came out when somebody asked the last time.
#[derive(Default)]
struct Last {
    /// The name that the site has for this state of the list.
    tag: Option<String>,
    at: i64,
    /// So long after it nobody asks again.
    pause: i64,
}

/// The list as it came, without the providers that Keating does not know. It is read anew at each start, so that
/// nothing in the file can say where a request goes.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    updated_at: i64,
    tag: Option<String>,
    providers: BTreeMap<String, Box<RawValue>>,
}

impl News {
    /// `folder` is where the app keeps its data.
    pub fn new(folder: &Path) -> Self {
        Self::at(LIST, folder)
    }

    /// The same with the list at another address, for tests.
    pub fn at(address: &str, folder: &Path) -> Self {
        Self { address: address.to_owned(), file: folder.join(FILE), last: OnceCell::new() }
    }

    /// Offers what was found before the app was closed. Only the first call has something to do.
    pub async fn restore(&self) {
        self.last().await;
    }

    async fn last(&self) -> &Mutex<Last> {
        let restored = async {
            let file = self.file.clone();
            let reading = spawn_blocking(move || {
                let kept: Kept = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
                kept.offer().then_some(Last { tag: kept.tag, at: kept.updated_at, pause: FRESH })
            });
            // Without the file, or with a damaged one, the list is the one that came with the app.
            Mutex::new(reading.await.ok().flatten().unwrap_or_default())
        };
        self.last.get_or_init(|| restored).await
    }

    /// Asks for new models, but not more often than once an hour. `force` is for a learner who wants to have them
    /// now. Gives whether the list is another one, so that it must be drawn again.
    pub async fn refresh(&self, force: bool) -> Result<bool> {
        let mut last = self.last().await.lock().await;
        let now = clock::now();
        if !force && (0..last.pause).contains(&(now - last.at)) {
            return Ok(false);
        }
        (last.at, last.pause) = (now, RETRY);
        let found = self.ask(last.tag.as_deref()).await.map_err(|_| told(NO_NEWS))?;
        last.pause = FRESH;
        let Some(kept) = found else { return Ok(false) };
        last.tag = kept.tag;
        Ok(true)
    }

    /// Nothing when the list is still the one with this tag.
    async fn ask(&self, tag: Option<&str>) -> Result<Option<Kept>> {
        let mut request = super::client(LIMIT)?.get(&self.address).header(ACCEPT_ENCODING, "gzip");
        if let Some(tag) = tag {
            request = request.header(IF_NONE_MATCH, tag);
        }
        let response = request.send().await.and_then(reqwest::Response::error_for_status);
        let mut response = response.map_err(Failure::hidden)?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        let tag = response.headers().get(ETAG).and_then(|tag| tag.to_str().ok()).map(str::to_owned);
        let is_packed = response.headers().get(CONTENT_ENCODING).is_some_and(|encoding| encoding == "gzip");
        let mut body = Vec::new();
        while let Some(more) = response.chunk().await.map_err(Failure::hidden)? {
            body.extend_from_slice(&more);
            if body.len() > MOST_BYTES {
                return Err(told(NO_NEWS));
            }
        }
        let file = self.file.clone();
        let reading = spawn_blocking(move || {
            if is_packed {
                let packed = std::mem::take(&mut body);
                GzDecoder::new(&packed[..]).take(MOST_BYTES as u64).read_to_end(&mut body)?;
            }
            let mut providers: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(&body)?;
            providers.retain(|id, _| super::RECORDED.iter().any(|known| known.id == *id));
            let kept = Kept { updated_at: clock::now(), tag, providers };
            if !kept.offer() {
                return Err(io::Error::other("the list has no models"));
            }
            // Without the file the list counts until the app is closed.
            keep(&file, &kept).ok();
            Ok(kept)
        });
        reading.await.map_err(Failure::hidden)?.map(Some).map_err(Failure::hidden)
    }
}

/// Never leaves half a file.
fn keep(file: &Path, kept: &Kept) -> io::Result<()> {
    let new = file.with_extension("new");
    fs::write(&new, serde_json::to_vec(kept)?)?;
    fs::rename(new, file)
}

impl Kept {
    /// Whether there was something to offer.
    fn offer(&self) -> bool {
        let entries =
            self.providers.iter().map(|(id, entry)| Some((id.clone(), serde_json::from_str(entry.get()).ok()?)));
        super::offer(&entries.flatten().collect())
    }
}

/// The models of a provider, as its entry in the list describes them. `known` are those that Keating knows there. A new
/// one is asked in the same way as they are, and is left out when there are several ways.
pub(super) fn published(provider: &str, entry: &Value, known: &[Model]) -> Vec<Model> {
    let read = |(id, data)| read(provider, &entry["npm"], id, data, known);
    named(entry).filter_map(read).collect()
}

fn named(entry: &Value) -> impl Iterator<Item = (&str, &Value)> {
    let models = entry["models"].as_object().into_iter().flatten();
    models.map(|(key, data)| (data["id"].as_str().filter(|id| !is_blank(id)).unwrap_or(key), data))
}

/// Whether it answers in words, and in nothing else.
fn is_chat(data: &Value) -> bool {
    data.get("type").is_none_or(|kind| kind == "chat" || kind == "language")
        && data["modalities"]["output"] == json!(["text"])
}

fn read(provider: &str, program: &Value, id: &str, data: &Value, known: &[Model]) -> Option<Model> {
    let old = known.iter().find(|model| model.id() == id);
    let takes = data["modalities"]["input"].as_array()?;
    if !is_chat(data) || !takes.contains(&"text".into()) || (old.is_none() && data["status"] == "deprecated") {
        return None;
    }
    let way = old.or_else(|| way(provider, program, data, known))?;
    let is_same_way = |model: &&Model| (model.api(), model.base_url()) == (way.api(), way.base_url());
    let alike: Vec<_> = known.iter().filter(is_same_way).collect();

    let size = |said: &str, field: &str| {
        let sizes = [Some(&data["limit"][said]), old.map(|old| old.get(field))];
        sizes.into_iter().flatten().find(|size| is_positive(size)).cloned()
    };
    let (window, most) = (size("context", "contextWindow")?, size("output", "maxTokens")?);

    // Some models are told in words how much to think, and others in tokens.
    let options = || data["reasoning_options"].as_array().into_iter().flatten();
    let has_option = |kind: &str| options().any(|option| option["type"] == kind);
    let effort = options().find(|option| option["type"] == "effort").and_then(|option| option["values"].as_array());
    let efforts: Vec<_> = effort.into_iter().flatten().filter_map(Value::as_str).collect();
    let thinks_in_words = !efforts.is_empty() && !has_option("budget_tokens");

    let mut model = old.cloned().unwrap_or_else(|| Model::new(Map::new()));
    model.set("id", id);
    model.set("name", data["name"].as_str().filter(|name| !is_blank(name)).unwrap_or(id));
    model.set("provider", provider);
    model.set("api", way.api());
    model.set("baseUrl", way.base_url());
    model.set("reasoning", data["reasoning"].as_bool().unwrap_or(model.can_think()));
    model.set("input", takes.iter().filter(|kind| *kind == "text" || *kind == "image").cloned().collect::<Value>());
    model.set("contextWindow", window);
    model.set("maxTokens", most);
    model.set("cost", cost(&data["cost"], old.map_or(&Value::Null, |old| old.get("cost"))));
    if old.is_none() && thinks_in_words {
        let level = |level: ThinkingLevel| match level.name() {
            "off" if has_option("toggle") => "off".into(),
            "off" if efforts.contains(&"none") => "none".into(),
            name => efforts.contains(&name).then_some(name).into(),
        };
        let levels = ThinkingLevel::ALL.map(|each| (each.name().to_owned(), level(each)));
        model.set("thinkingLevelMap", Map::from_iter(levels));
    }
    if model.get("compat").is_null() {
        let mut compat = shared(&alike, "compat");
        if data["temperature"] == false {
            compat.insert("supportsTemperature".into(), false.into());
        }
        if way.api() == "anthropic-messages" && thinks_in_words && NEW_CLAUDE.is_match(id) {
            compat.insert("forceAdaptiveThinking".into(), true.into());
        }
        set_some(&mut model, "compat", compat);
    }
    if model.get("headers").is_null() {
        set_some(&mut model, "headers", shared(&alike, "headers"));
    }
    Some(model)
}

static NEW_CLAUDE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^claude-(fable|opus|sonnet|haiku)-[5-9]([.-]|$)").unwrap());

/// A known model that is asked in the same way as this new one.
fn way<'a>(provider: &str, program: &Value, data: &Value, known: &'a [Model]) -> Option<&'a Model> {
    // The list has other names for the models of this one than it takes itself.
    if provider == "cloudflare-ai-gateway" {
        return None;
    }
    // The program for the provider, or another one for this model, tells the protocol.
    let own = Some(&data["provider"]["npm"]).filter(|own| !own.is_null()).unwrap_or(program);
    let api = match own.as_str() {
        Some("@ai-sdk/anthropic") => Some("anthropic-messages"),
        Some("@ai-sdk/openai") => Some("openai-responses"),
        Some("@ai-sdk/openai-compatible") => Some("openai-completions"),
        Some("@ai-sdk/google") => Some("google-generative-ai"),
        // Such as Claude at Google, which does not speak Google's protocol there.
        _ if own != program => return None,
        _ => None,
    };
    let mut ways = known.iter().filter(|model| api.is_none_or(|api| model.api() == api));
    let first = ways.next()?;
    ways.all(|model| (model.api(), model.base_url()) == (first.api(), first.base_url())).then_some(first)
}

fn is_positive(number: &Value) -> bool {
    number.as_f64().is_some_and(|number| number > 0.0)
}

/// What a million tokens cost. `old` is what Keating knew about it.
fn cost(said: &Value, old: &Value) -> Map<String, Value> {
    let rates = |said: &Value| {
        let names =
            [("input", "input"), ("output", "output"), ("cacheRead", "cache_read"), ("cacheWrite", "cache_write")];
        let rates = names.map(|(name, theirs)| {
            let rate =
                [&said[theirs], &old[name]].into_iter().find(|rate| rate.as_f64().is_some_and(|rate| rate >= 0.0));
            (name.to_owned(), rate.cloned().unwrap_or(0.into()))
        });
        Map::from_iter(rates)
    };
    let tier = |tier: &Value| {
        let size = &tier["tier"]["size"];
        (tier["tier"]["type"] == "context" && is_positive(size)).then(|| {
            let mut rates = rates(tier);
            rates.insert("inputTokensAbove".into(), size.clone());
            rates
        })
    };
    let tiers: Value = match &said["tiers"] {
        Value::Array(tiers) => tiers.iter().filter_map(tier).collect(),
        _ => old["tiers"].clone(),
    };
    let mut cost = rates(said);
    if tiers.as_array().is_some_and(|tiers| !tiers.is_empty()) {
        cost.insert("tiers".into(), tiers);
    }
    cost
}

/// What all these models have in this field.
fn shared(models: &[&Model], field: &str) -> Map<String, Value> {
    let mut shared = models.first().and_then(|first| first.get(field).as_object()).cloned().unwrap_or_default();
    shared.retain(|name, value| models.iter().all(|model| model.get(field).get(name) == Some(value)));
    shared
}

fn set_some(model: &mut Model, field: &str, fields: Map<String, Value>) {
    if !fields.is_empty() {
        model.set(field, fields);
    }
}

/// The models of these families, the best one first: the order of the families counts, and in each the newest model.
pub(super) fn preferred<'a>(entry: &'a Value, families: &[String]) -> Vec<&'a str> {
    static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$").unwrap());
    static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$").unwrap());
    // Names that stand for another model every month, and models for one trade.
    static SPECIAL: LazyLock<Regex> = LazyLock::new(|| Regex::new("(^|-)latest(-|$)|healthcare|customtools").unwrap());
    let is_current = |(id, data): &(&str, &Value)| {
        is_chat(data)
            && ID.is_match(id)
            && !SPECIAL.is_match(id)
            && data["status"] != "deprecated"
            && data["status"] != "alpha"
    };
    let mut models: Vec<_> = named(entry).filter(is_current).collect();
    models.sort_by_cached_key(|(id, data)| {
        let released = data["release_date"].as_str().filter(|date| DATE.is_match(date));
        (Reverse(released), id.len(), place(id))
    });
    let ranked = families.iter().flat_map(|family| models.iter().filter(move |(_, data)| data["family"] == *family));
    ranked.map(|(id, _)| *id).collect()
}

/// Sorts names as the web app does: signs, then digits, then letters. A capital counts only between names that are
/// otherwise the same.
pub(super) fn place(name: &str) -> impl Ord + use<> {
    const SIGNS: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let letter = |letter: char| match SIGNS.find(letter) {
        Some(place) => (0, place as u32),
        None => (1, u32::from(letter)),
    };
    let letters: Vec<_> = name.chars().flat_map(char::to_lowercase).map(letter).collect();
    (letters, name.chars().map(char::is_uppercase).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;

    #[test]
    fn the_list_is_read_as_by_the_web_app() {
        hold("models-dev", |call, args, _| match call {
            "parseModelsDevCatalog" => {
                let (list, known) = (args.get::<Value>(0), args.get::<Vec<Model>>(1));
                let mut providers: Vec<_> = known.iter().map(Model::provider).collect();
                providers.dedup();
                let of = |provider: &&str| {
                    let known: Vec<_> = known.iter().filter(|model| model.provider() == *provider).cloned().collect();
                    published(provider, &list[*provider], &known)
                };
                gives(providers.iter().flat_map(of).collect::<Vec<_>>())
            }
            "preferred" => {
                let list = args.get::<Value>(0);
                gives(preferred(&list[args.get::<String>(1)], &args.get::<Vec<_>>(2)))
            }
            "inOrder" => {
                let mut names = args.get::<Vec<String>>(0);
                names.sort_by_cached_key(|name| place(name));
                gives(names)
            }
            other => panic!("{other} is not a call of this file"),
        });
    }
}
