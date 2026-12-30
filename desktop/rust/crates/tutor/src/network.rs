//! Asks providers over the network, and asks again when that can help.

use std::{
    collections::hash_map::RandomState,
    fmt,
    hash::{BuildHasher, Hasher},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use keating_contracts::{
    message::{Message, StopReason},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::{Failure, Result, told};
use keating_store::Store;
use reqwest::{
    Client, Response, Url,
    header::{AUTHORIZATION, HeaderMap},
    redirect::{self, Policy},
};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep, sleep_until};

use crate::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
    clock,
    models::{self, KeyCheck},
    names,
    notorganic::{self, Account, Obstacle},
    provider::{self, Incoming, Request},
    trouble::{OWN_WORDS, Trouble},
};

const CONNECT_LIMIT: Duration = Duration::from_secs(30);
/// A model can think for minutes before it sends its first word.
const SILENCE_LIMIT: Duration = Duration::from_secs(600);
/// More than any answer needs. A server that never stops must not fill the memory.
const MOST_BYTES: usize = 64 << 20;
/// An error page needs no more.
const MOST_ERROR_BYTES: usize = 64 << 10;
const MOST_REDIRECTS: usize = 5;

/// A key or a token. It never shows in a debug output.
#[derive(Clone)]
pub struct Key(String);

impl Key {
    pub fn new(key: impl Into<String>) -> Self {
        Self(key.into())
    }

    pub(crate) fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Key {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Key(…)")
    }
}

/// Where the learner's keys are. They are asked for each request, and forgotten after it.
pub trait Keys: Send + Sync {
    /// The key for a provider that Keating knows. Nothing when the learner has none.
    fn key<'a>(&'a self, provider: &'a str) -> Boxed<'a, Result<Option<Key>>>;

    /// The servers that the learner added under this name.
    fn servers<'a>(&'a self, _name: &'a str) -> Boxed<'a, Result<Vec<Server>>> {
        Box::pin(async { Ok(Vec::new()) })
    }
}

/// A server that the learner added.
#[derive(Debug, Clone)]
pub struct Server {
    pub address: String,
    pub key: Option<Key>,
}

/// What a learner chose about models, as the web app keeps it.
pub const MODEL_PREFERENCES: &str = "keating_model_prefs";

/// The keys as this app and the web app save them.
impl Keys for Store {
    fn key<'a>(&'a self, provider: &'a str) -> Boxed<'a, Result<Option<Key>>> {
        Box::pin(async move { Ok(self.keys().get(provider).await?.map(Key::new)) })
    }

    fn servers<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<Vec<Server>>> {
        Box::pin(async move {
            let mut servers = Vec::new();
            for saved in self.providers().all().await?.into_iter().filter(|saved| saved.name == name) {
                // The web app keeps the key beside the address. This app keeps it with the others.
                let key = self.keys().get(&saved.key_name()).await?;
                let key = key.or_else(|| saved.key_beside_it().map(str::to_owned)).map(Key::new);
                servers.push(Server { address: saved.base_url, key });
            }
            // A model that the learner added by hand can be at another address than the provider's others.
            let preferences: Value = self.settings().get(MODEL_PREFERENCES).unwrap_or_default();
            let own = preferences["customModels"].as_array().into_iter().flatten();
            let addresses = own.filter(|model| model["provider"] == name).filter_map(|model| model["baseUrl"].as_str());
            for address in addresses.filter(|address| !address.is_empty()) {
                let key = match servers.first() {
                    Some(server) => server.key.clone(),
                    None => self.keys().get(name).await?.map(Key::new),
                };
                servers.push(Server { address: address.to_owned(), key });
            }
            Ok(servers)
        })
    }
}

/// What a server is told when the learner gave no key for it. Most of them do not look at it, but the protocols want one.
const NEEDS_NONE: &str = "none";

/// For a model at an address that nobody here gave it. The first words say what kind of trouble it is.
const STRANGE_ADDRESS: &str = "This model is unavailable, because Keating does not know the address that the lesson \
                               has for it. Nothing was sent there. Choose a model from the list, or add its server \
                               in Settings.";

/// How often and how patiently a provider is asked again.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    /// How often it is asked at all.
    pub attempts: u32,
    /// The first pause. Each further one is twice as long.
    pub pause: Duration,
    pub longest_pause: Duration,
    /// The least time between the starts of two requests.
    pub gap: Duration,
    /// Up to this part is added to a pause, so that many learners do not come back at the same moment.
    pub jitter: f64,
}

impl Default for Patience {
    fn default() -> Self {
        Self {
            attempts: 4,
            pause: Duration::from_millis(750),
            longest_pause: Duration::from_secs(30),
            gap: Duration::from_millis(500),
            jitter: 0.2,
        }
    }
}

impl Patience {
    fn pause(&self, attempt: u32, wanted: Option<Duration>) -> Duration {
        let pause = wanted.unwrap_or_else(|| self.pause.saturating_mul(1 << attempt.min(16)));
        let chance = RandomState::new().build_hasher().finish() as f64 / u64::MAX as f64;
        pause.min(self.longest_pause).mul_f64(1.0 + self.jitter * chance)
    }
}

/// Asks the model's own provider. One is enough for a whole app.
pub struct Direct {
    client: Client,
    pub(crate) keys: Arc<dyn Keys>,
    patience: Patience,
    next: Mutex<Instant>,
    pub(crate) account: Option<Account>,
}

/// An attempt that did not bring a whole answer.
struct Broken {
    /// Nothing when the provider was not even asked.
    incoming: Option<Box<Incoming>>,
    error: String,
    pause: Option<Duration>,
}

impl Broken {
    fn off(incoming: Incoming, error: String, pause: Option<Duration>) -> Self {
        Self { incoming: Some(Box::new(incoming)), error, pause }
    }

    fn unasked(failure: &Failure) -> Self {
        let error = failure.clone().for_learner("Keating could not prepare this request. Try again.");
        Self { incoming: None, error: error.into_owned(), pause: None }
    }
}

/// An answer that could not even be asked for, in Keating's own words.
pub fn failure(model: &Model, sentence: &str) -> Message {
    let mut message = Message::failure(model, StopReason::Error, sentence, clock::now());
    message.set(OWN_WORDS, true);
    message
}

impl Direct {
    pub fn new(keys: Arc<dyn Keys>, patience: Patience) -> Result<Self> {
        let client = Client::builder().connect_timeout(CONNECT_LIMIT).read_timeout(SILENCE_LIMIT);
        let client = client.redirect(Policy::custom(to_the_same_host)).build().map_err(Failure::hidden)?;
        Ok(Self { client, keys, patience, next: Mutex::new(Instant::now()), account: None })
    }

    /// Lets the learner's account at Not Organic be asked too.
    pub fn with_account(self, account: Account) -> Self {
        Self { account: Some(account), ..self }
    }

    /// The key for this model. A lesson from somebody else can name a provider and the address of a stranger, who
    /// would get the learner's key and words. So the address must be the learner's own, or on Keating's list.
    async fn key(&self, model: &Model) -> Result<Option<Key>> {
        if !provider::speaks(model) {
            return Err(told(provider::CANNOT_SPEAK));
        }
        let name = model.provider();
        let servers = self.keys.servers(name).await?;
        if let Some(server) = servers.into_iter().find(|server| is_on(model, &server.address)) {
            return Ok(Some(server.key.unwrap_or_else(|| Key::new(NEEDS_NONE))));
        }
        if models::of(name).iter().any(|known| known.base_url() == model.base_url()) {
            return self.keys.key(name).await;
        }
        Err(told(STRANGE_ADDRESS))
    }

    async fn turn(&self) {
        let start = {
            let mut next = self.next.lock().unwrap_or_else(PoisonError::into_inner);
            let start = Instant::now().max(*next);
            *next = start + self.patience.gap;
            start
        };
        sleep_until(start).await;
    }

    /// `id` names the answer. For Not Organic all attempts at it are one request.
    async fn request(&self, step: &Step, id: &str) -> Result<Request, Broken> {
        if step.model.provider() == notorganic::ID {
            let request = match &self.account {
                Some(account) => account.request(step, id).await,
                None => Err(Obstacle::SignedOut),
            };
            return request.map_err(|obstacle| Broken { incoming: None, error: obstacle.error(), pause: None });
        }
        let key = self.key(&step.model).await;
        let request = key.and_then(|key| provider::request(&step.ask(), key.as_ref().map(Key::reveal)));
        request.map_err(|failure| Broken::unasked(&failure))
    }

    /// One attempt. What changes is held back until there is something to read,
    /// so that an attempt that fails before that leaves no trace.
    async fn attempt(&self, step: &Step, request: Request, live: &mut Held<'_>) -> Result<Message, Broken> {
        let mut incoming = Incoming::new(&step.ask(), clock::now()).map_err(|failure| Broken::unasked(&failure))?;
        let body = serde_json::to_vec(&request.body).unwrap_or_default();
        let used = request.headers.get(AUTHORIZATION).cloned();
        let sent = self.client.post(&request.url).headers(request.headers).body(body).send().await;
        let mut response = match sent {
            Ok(response) => response,
            Err(error) => return Err(Broken::off(incoming, in_words(&error), None)),
        };
        if !response.status().is_success() {
            let (status, pause) = (response.status().as_u16(), pause(response.headers()));
            let support = notorganic::support_id(response.headers());
            let mut page = page(&mut response, MOST_ERROR_BYTES).await;
            if let (Some(account), Some(used)) = (&self.account, used)
                && step.model.provider() == notorganic::ID
            {
                page = account.refused(&used, status, support.as_deref(), page).await;
            }
            let error = incoming.refusal(status, &page);
            return Err(Broken::off(incoming, error, pause));
        }
        let mut size = 0;
        let outcome = loop {
            match response.chunk().await {
                Ok(Some(bytes)) if size + bytes.len() > MOST_BYTES => {
                    break Err("The provider sent more than an answer can hold.".to_owned());
                }
                Ok(Some(bytes)) => {
                    size += bytes.len();
                    let outcome = incoming.feed(&bytes);
                    incoming.take_changes().into_iter().for_each(|change| live.changed(change));
                    if outcome.is_err() {
                        break outcome;
                    }
                }
                Ok(None) => {
                    let outcome = incoming.end();
                    incoming.take_changes().into_iter().for_each(|change| live.changed(change));
                    break outcome;
                }
                Err(error) => break Err(in_words(&error)),
            }
        };
        match outcome {
            Ok(()) => Ok(incoming.message()),
            Err(error) => Err(Broken::off(incoming, error, None)),
        }
    }

    /// Asks until there is an answer, or until asking again cannot help. `hosted` is a tool that the provider runs
    /// itself, in the words of its protocol.
    pub(crate) async fn ask(&self, step: Step, hosted: Option<&Value>, live: &mut dyn Live) -> Message {
        let step = fitted(step);
        let id = format!("keating_{}", notorganic::new_id());
        let mut attempt = 0;
        let mut answer = loop {
            let mut held = Held { live: &mut *live, tools: &step, changes: Some(Vec::new()) };
            self.turn().await;
            let outcome = match self.request(&step, &id).await {
                Ok(mut request) => {
                    if let Some(tool) = hosted {
                        request.body["tools"] = json!([tool]);
                    }
                    self.attempt(&step, request, &mut held).await
                }
                Err(broken) => Err(broken),
            };
            let broken = match outcome {
                Ok(message) => {
                    held.release();
                    break message;
                }
                Err(broken) => broken,
            };
            attempt += 1;
            let own = notorganic::trouble(step.model.provider(), &broken.error);
            let trouble = own.unwrap_or_else(|| Trouble::of(&broken.error)).after(broken.pause);
            let is_last = attempt >= self.patience.attempts;
            if held.is_empty_handed() && trouble.may_pass && !is_last {
                let pause = self.patience.pause(attempt - 1, trouble.pause);
                live.waits(&trouble, pause);
                sleep(pause).await;
                continue;
            }
            held.release();
            let mut message = match broken.incoming {
                Some(incoming) => incoming.fail(StopReason::Error, &broken.error),
                None => failure(&step.model, &broken.error),
            };
            message.set("__keatingRetryAttempts", attempt);
            message.set("__keatingRetryExhausted", trouble.may_pass && is_last);
            break message;
        };
        names::settle(&mut answer, &step.tools);
        answer
    }
}

impl Answers for Direct {
    fn check_key<'a>(&'a self, model: &'a Model, key: &'a Key) -> Boxed<'a, KeyCheck> {
        Box::pin(models::check_key(model, key))
    }

    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        Box::pin(self.ask(step, None, live))
    }
}

/// What a few models want, whoever offers them.
fn fitted(mut step: Step) -> Step {
    match (step.model.provider(), step.model.api(), step.model.id()) {
        // It can only write the likeliest word.
        (notorganic::ID, _, "flint") => step.temperature = Some(0.0),
        // They always think, and then they take no temperature.
        (_, "openai-responses", "gpt-6-luna" | "gpt-6.1-sol") => {
            step.temperature = None;
            step.thinking = step.thinking.max(ThinkingLevel::Low);
        }
        _ => {}
    }
    step
}

/// Whether this model is on this server, and not on one whose address only begins in the same way.
fn is_on(model: &Model, server: &str) -> bool {
    let (Ok(model), Ok(server)) = (Url::parse(model.base_url()), Url::parse(server.trim())) else { return false };
    let below = model.path().strip_prefix(server.path().trim_end_matches('/'));
    model.origin() == server.origin() && below.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// A server can send a request on to another address of its own. A key goes to nobody else.
fn to_the_same_host(attempt: redirect::Attempt<'_>) -> redirect::Action {
    let host = |url: &reqwest::Url| url.host_str().map(str::to_owned);
    let is_safe = attempt.previous().last().is_some_and(|before| {
        host(before) == host(attempt.url()) && (before.scheme() == "http" || attempt.url().scheme() == "https")
    });
    if is_safe && attempt.previous().len() <= MOST_REDIRECTS { attempt.follow() } else { attempt.stop() }
}

/// Holds changes back until the first one that a learner can see.
struct Held<'a> {
    live: &'a mut dyn Live,
    tools: &'a Step,
    /// Nothing once they are released.
    changes: Option<Vec<Change>>,
}

impl Held<'_> {
    fn changed(&mut self, change: Change) {
        let is_visible = match &change {
            Change::Text(_, more) | Change::Thinking(_, more) => !more.is_empty(),
            Change::ToolCallEnded(..) => true,
            _ => false,
        };
        let change = names::settle_change(change, &self.tools.tools);
        match &mut self.changes {
            Some(changes) => changes.push(change),
            None => self.live.changed(change),
        }
        if is_visible {
            self.release();
        }
    }

    fn release(&mut self) {
        self.changes.take().into_iter().flatten().for_each(|change| self.live.changed(change));
    }

    fn is_empty_handed(&self) -> bool {
        self.changes.is_some()
    }
}

/// The pause that the provider asks for, in seconds or thousandths.
fn pause(headers: &HeaderMap) -> Option<Duration> {
    let number = |name: &str| headers.get(name)?.to_str().ok()?.trim().parse::<f64>().ok();
    let seconds = number("retry-after-ms").map(|millis| millis / 1000.0).or_else(|| number("retry-after"))?;
    Duration::try_from_secs_f64(seconds.max(0.0)).ok()
}

/// A page, or about as much of a longer one as is worth reading.
pub(crate) async fn page(response: &mut Response, most: usize) -> String {
    let mut page = Vec::new();
    while let Ok(Some(bytes)) = response.chunk().await {
        page.extend_from_slice(&bytes);
        if page.len() >= most {
            break;
        }
    }
    String::from_utf8_lossy(&page).into_owned()
}

/// A failure of the connection, without the address: a learner's own server can have a private one.
fn in_words(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "Request timed out.".to_owned()
    } else if error.is_connect() {
        "Network error: the provider could not be reached.".to_owned()
    } else {
        "Network error: the connection to the provider broke off.".to_owned()
    }
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;

    #[test]
    fn failures_are_told_apart_as_in_the_web_app() {
        let millis = |pause: Duration| (pause.as_secs_f64() * 1000.0).round();
        hold("api-errors", |call, args, _| match call {
            "classifyLlmError" => {
                let trouble = Trouble::of(&args.get::<String>(0));
                gives(json!({
                    "category": trouble.kind,
                    "statusCode": trouble.status,
                    "title": trouble.title,
                    // There is no browser here.
                    "description": trouble.description.replace("Keating lost its", "The browser lost its"),
                    "recovery": trouble.recovery,
                    "automaticRetry": trouble.may_pass,
                    "retryAfterMs": trouble.pause.map(millis),
                }))
            }
            "retryDelayMs" => {
                let patience = Patience { jitter: 0.0, ..Patience::default() };
                gives(millis(patience.pause(args.get(0), Trouble::of(&args.get::<String>(1)).pause)))
            }
            _ => panic!("{call} is not written in Rust"),
        });
    }

    #[test]
    fn a_server_is_not_mistaken_for_another() {
        let is_on = |address: &str, server: &str| {
            let model = json!({ "baseUrl": address });
            is_on(&Model::new(model.as_object().cloned().unwrap_or_default()), server)
        };
        for (address, server) in [
            ("http://localhost:11434/v1", "http://localhost:11434"),
            ("http://localhost:11434/v1", " http://LOCALHOST:11434/ "),
            ("https://example.com/team/v1", "https://example.com/team/"),
            ("https://example.com/team", "https://example.com:443/team"),
        ] {
            assert!(is_on(address, server), "{address} is on {server}");
        }
        for address in [
            "http://example.com/team",
            "https://example.com:444/team",
            "https://example.com.evil.test/team",
            "https://example.com@evil.test/team",
            "https://example.com\\@evil.test/team",
            "https://evil.test/example.com/team",
            "https://example.com/teams",
            "https://example.com/team/../other",
            "https://example.com",
            "//example.com/team",
            "",
        ] {
            assert!(!is_on(address, "https://example.com/team"), "{address}");
        }
        // What a learner has saved before they were done.
        for server in ["", "https:", "https://", "example.com", "file:///"] {
            assert!(!is_on("https://example.com/team", server), "{server}");
        }
    }

    #[test]
    fn a_pause_grows_and_never_passes_its_limit() {
        let patience = Patience::default();
        for attempt in 0..40 {
            let least = Duration::from_millis(750).saturating_mul(1 << attempt.min(16)).min(patience.longest_pause);
            let pause = patience.pause(attempt, None);
            assert!((least..=least.mul_f64(1.2)).contains(&pause), "{attempt}: {pause:?}");
        }
    }
}
