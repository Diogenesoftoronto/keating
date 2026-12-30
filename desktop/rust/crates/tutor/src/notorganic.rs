//! The learner's account at Not Organic, where Keating's own models can be asked
//! without a key. The Rust version of `web/src/notorganic-provider/public-client.ts`.
//!
//! The learner signs in with their browser (OAuth with PKCE). What comes of it
//! is a session of this computer: an access token for some minutes, a refresh
//! token that is good for one renewal, and the key that both belong to. They are
//! kept in the app's safe and read anew for each request. The web app has a
//! session of its own, because the key of a browser cannot leave it.

use std::{
    collections::HashMap,
    net::Ipv4Addr,
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use keating_contracts::model::Model;
use keating_core::{
    failure::{Failure, Result, told},
    oauth::{self, Provider},
};
use keating_store::Store;
use reqwest::{
    Client, Method, RequestBuilder,
    header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue},
    redirect::Policy,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    net::TcpListener,
    select,
    sync::mpsc,
    time::{Instant, timeout},
};
use url::Url;

use crate::{
    answers::{Boxed, Step},
    ask::Ask,
    clock, network, provider,
};

mod device;
mod refusal;
#[cfg(all(test, feature = "fake"))]
mod tests;
mod web;

use device::DeviceKey;
pub(crate) use device::{hash, new_id};
pub(crate) use refusal::trouble;
use refusal::{NOT_RENEWED, Refusal, SIGNED_OUT};

/// The provider's id in models and settings.
pub const ID: &str = "notorganic";
/// Its name for the learner.
pub const NAME: &str = "Not Organic";
/// The name of the session in the app's safe.
pub const SAFE_NAME: &str = "notorganic:desktop-session";

/// Lets a tutor answer. Without this permission a sign-in is of no use here.
const TO_ANSWER: &str = "infer:text";
/// Where the learner goes on after the sign-in.
const LESSON: &str = "/chat";
/// A token that ends sooner than this is not used any more.
const MARGIN: i64 = 15_000;
const REQUEST_LIMIT: Duration = Duration::from_secs(30);
const REVOKE_LIMIT: Duration = Duration::from_secs(5);
/// More than any answer about the account needs, and any that a search gives.
const MOST_BYTES: usize = 1 << 20;
/// How long the list of models is not asked for again.
const FRESH: Duration = Duration::from_secs(60);
const MOST_NAME_LETTERS: usize = 80;
/// Headers of OpenAI's that Not Organic does not take.
const FOREIGN_HEADERS: [&str; 4] = ["session_id", "x-client-request-id", "x-session-affinity", "x-session-id"];

/// What `desktop/scripts/record-not-organic.ts` found in the web app.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    issuer: String,
    authorization_url: String,
    account_page: String,
    scope: String,
    lesson_scopes: Vec<String>,
    most_cost_microusd: u64,
    models: Vec<Model>,
}

static FACTS: LazyLock<Facts> = LazyLock::new(|| {
    let recorded = include_str!("../../../../contract/not-organic.json");
    serde_json::from_str(recorded).expect("the recorded facts can be read")
});

/// The page where learners see their wallet and their account.
pub fn account_page() -> &'static str {
    &FACTS.account_page
}

/// Every model there that Keating can ask. [`Account::models`] says which of them this learner may.
pub(crate) fn all_models() -> &'static [Model] {
    &FACTS.models
}

/// Where the app keeps what nobody else may read.
pub trait Safe: Send + Sync {
    fn read<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<Option<String>>>;
    fn write<'a>(&'a self, name: &'a str, secret: String) -> Boxed<'a, Result<()>>;
    fn remove<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<()>>;
}

/// Together with the learner's keys, in the encrypted file of the app.
impl Safe for Store {
    fn read<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<Option<String>>> {
        Box::pin(self.keys().get(name))
    }

    fn write<'a>(&'a self, name: &'a str, secret: String) -> Boxed<'a, Result<()>> {
        Box::pin(async move { self.keys().set(name, &secret).await })
    }

    fn remove<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<()>> {
        Box::pin(self.keys().remove(name))
    }
}

/// Where Not Organic is. The default is the real one.
#[derive(Debug, Clone)]
pub struct Place {
    pub issuer: String,
    /// The page where a learner signs in.
    pub authorization: String,
    /// Where this computer waits for the browser to come back. Zero, for tests, is any free port.
    pub port: u16,
}

impl Default for Place {
    fn default() -> Self {
        let port = Provider::NotOrganic.port();
        Self { issuer: FACTS.issuer.clone(), authorization: FACTS.authorization_url.clone(), port }
    }
}

/// What the safe keeps of a sign-in. Whoever has it is the learner.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    /// The same after every renewal.
    id: String,
    access: String,
    access_until: i64,
    scope: String,
    refresh: Option<String>,
    refresh_until: i64,
    key: String,
}

impl Session {
    fn new(key: &DeviceKey) -> Self {
        Self {
            id: new_id(),
            access: String::new(),
            access_until: 0,
            scope: String::new(),
            refresh: None,
            refresh_until: 0,
            key: key.saved(),
        }
    }

    /// The same session with new tokens. Nothing when there is no access among them.
    fn with(&self, tokens: &Value) -> Option<Self> {
        let (access, access_until) = token(tokens, "access_token", "expires_in")?;
        if tokens["token_type"] != "DPoP" {
            return None;
        }
        let scope = tokens["scope"].as_str().unwrap_or_default().to_owned();
        let mut next = Self { access, access_until, scope, ..self.clone() };
        if let Some((refresh, until)) = token(tokens, "refresh_token", "refresh_expires_in") {
            (next.refresh, next.refresh_until) = (Some(refresh), until);
        }
        Some(next)
    }

    fn has_access(&self) -> bool {
        self.access_until > clock::now() + MARGIN
    }

    /// Whether the learner gave this permission.
    fn may(&self, scope: &str) -> bool {
        self.scope.split_whitespace().any(|granted| granted == scope)
    }

    fn can_renew(&self) -> bool {
        self.refresh.is_some() && self.refresh_until > clock::now() + MARGIN
    }

    fn proof(&self, method: &Method, url: &str, token: &str) -> Result<HeaderValue> {
        let key = DeviceKey::read(&self.key).ok_or_else(|| Failure::hidden("The saved device key is broken."))?;
        secret(key.proof(method.as_str(), url, token))
    }

    /// Adds who asks to one request.
    fn sign(&self, headers: &mut HeaderMap, method: &Method, url: &str) -> Result<()> {
        headers.insert(AUTHORIZATION, secret(format!("DPoP {}", self.access))?);
        headers.insert("dpop", self.proof(method, url, &self.access)?);
        Ok(())
    }
}

/// One of the tokens in an answer, and when it ends.
fn token(tokens: &Value, name: &str, lasts: &str) -> Option<(String, i64)> {
    let token = tokens[name].as_str().filter(|token| !token.is_empty())?;
    let seconds = tokens[lasts].as_f64().filter(|seconds| *seconds > 0.0)?;
    Some((token.to_owned(), clock::now().saturating_add((seconds * 1000.0) as i64)))
}

/// A header that no debug output shows.
fn secret(value: String) -> Result<HeaderValue> {
    let mut value = HeaderValue::try_from(value).map_err(Failure::hidden)?;
    value.set_sensitive(true);
    Ok(value)
}

/// One sign-in, until the browser has come back.
struct Attempt {
    /// The address that this computer listens on. By it Not Organic knows the app.
    origin: String,
    invite: Option<String>,
    verifier: String,
    state: String,
    key: DeviceKey,
}

impl Attempt {
    fn new(origin: String, invite: Option<&str>) -> Self {
        let (verifier, state) = (device::secret(), device::secret());
        Self { origin, invite: invite.map(str::to_owned), verifier, state, key: DeviceKey::new() }
    }

    fn redirect(&self) -> String {
        format!("{}{}", self.origin, Provider::NotOrganic.path())
    }

    /// The page for the learner's browser.
    fn address(&self, page: &str) -> Result<String> {
        let mut address = Url::parse(page).map_err(Failure::hidden)?;
        let redirect = self.redirect();
        let mut scope: Vec<&str> = FACTS.scope.split_whitespace().collect();
        for one in &FACTS.lesson_scopes {
            if !scope.contains(&one.as_str()) {
                scope.push(one);
            }
        }
        let (prompt, return_to) = match &self.invite {
            Some(_) => {
                let back = Url::parse_with_params(&redirect, [("returnTo", LESSON)]).map_err(Failure::hidden)?;
                ("create", back.into())
            }
            None => ("select_account", LESSON.to_owned()),
        };
        let mut query = address.query_pairs_mut();
        query
            .append_pair("prompt", prompt)
            .append_pair("client_id", &self.origin)
            .append_pair("redirect_uri", &redirect)
            .append_pair("response_type", "code")
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &hash(&self.verifier))
            .append_pair("scope", &scope.join(" "))
            .append_pair("state", &self.state)
            .append_pair("return_to", &return_to);
        if let Some(invite) = &self.invite {
            query.append_pair("invite", invite).append_pair("app", "keating");
        }
        drop(query);
        Ok(address.into())
    }
}

/// What Not Organic answered, whether it was willing or not.
struct Answered {
    status: u16,
    support: Option<String>,
    page: String,
}

impl Answered {
    fn is_good(&self) -> bool {
        (200..300).contains(&self.status)
    }

    fn json(&self) -> Value {
        serde_json::from_str(&self.page).unwrap_or_default()
    }

    fn refusal(&self) -> Refusal {
        Refusal::of(self.status, self.support.as_deref(), &self.page)
    }
}

/// Names a refused request to those who can help.
pub(crate) fn support_id(headers: &HeaderMap) -> Option<String> {
    headers.get("x-notorganic-support-id")?.to_str().ok().map(str::to_owned)
}

/// Why nothing can be asked with this account now.
#[derive(Debug)]
pub(crate) enum Obstacle {
    SignedOut,
    /// The session is still there, but Not Organic could not be reached.
    NotRenewed,
    Refused(Refusal),
    Fault(Failure),
}

impl From<Failure> for Obstacle {
    fn from(failure: Failure) -> Self {
        Self::Fault(failure)
    }
}

impl Obstacle {
    /// The error of an answer that could not be asked for.
    pub fn error(self) -> String {
        match self {
            Self::SignedOut => SIGNED_OUT.to_owned(),
            Self::NotRenewed => NOT_RENEWED.to_owned(),
            Self::Refused(refusal) => refusal.error().unwrap_or_else(|| NOT_RENEWED.to_owned()),
            Self::Fault(failure) => failure.for_learner("Keating could not use your sign-in. Try again.").into_owned(),
        }
    }

    /// The same for somebody who reads it as it is.
    fn told(self) -> Failure {
        match self {
            Self::SignedOut => told(SIGNED_OUT),
            Self::NotRenewed => told(NOT_RENEWED),
            Self::Refused(refusal) => refusal.told(NOT_RENEWED),
            Self::Fault(failure) => failure,
        }
    }
}

/// The models that Not Organic offered to a session, and when.
#[derive(Clone)]
struct Listed {
    session: (String, String),
    at: Instant,
    models: Vec<Model>,
}

/// The learner's account. One is enough for a whole app; its clones are the same one.
#[derive(Clone)]
pub struct Account(Arc<Inner>);

struct Inner {
    place: Place,
    client: Client,
    safe: Arc<dyn Safe>,
    /// Each renewal uses up the token before it, so there is only one at a time.
    renewing: tokio::sync::Mutex<()>,
    /// Held while the session in the safe is looked at and changed.
    changing: tokio::sync::Mutex<()>,
    listed: Mutex<Option<Listed>>,
}

const PORT_TAKEN: &str = "Could not open desktop sign-in. Close other Keating sign-in attempts and try again.";
const TOO_LATE: &str = "The browser did not come back within ten minutes, so this sign-in has ended. Start it again.";
const NOT_APPROVED: &str = "Not Organic sign-in was not approved. Try connecting again.";
const NOT_REACHED: &str = "Not Organic could not finish sign-in. Check your connection and try again.";
const NOT_FINISHED: &str = "Not Organic could not finish sign-in. Try connecting again.";
const NOT_VERIFIED: &str = "Not Organic couldn’t verify your sign-in. Try again in a moment.";
const NOT_ALLOWED: &str = "Not Organic could not authorize Keating lesson access. Try signing in again.";

impl Account {
    pub fn new(safe: Arc<dyn Safe>) -> Result<Self> {
        Self::at(Place::default(), safe)
    }

    /// The account at another place than the real one, for tests.
    pub fn at(place: Place, safe: Arc<dyn Safe>) -> Result<Self> {
        let client = Client::builder().user_agent("Keating").timeout(REQUEST_LIMIT).redirect(Policy::none());
        Ok(Self(Arc::new(Inner {
            place,
            client: client.build().map_err(Failure::hidden)?,
            safe,
            renewing: tokio::sync::Mutex::default(),
            changing: tokio::sync::Mutex::default(),
            listed: Mutex::default(),
        })))
    }

    /// Signs the learner in with their browser. `open` gets the page for it as soon as this computer waits for the
    /// answer. The future ends when the learner is signed in, and dropping it gives the sign-in up.
    pub async fn sign_in(&self, invite: Option<&str>, open: impl FnOnce(&str) + Send) -> Result<()> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, self.0.place.port)).await;
        let listener = listener.map_err(|_| told(PORT_TAKEN))?;
        let origin = format!("http://{}", listener.local_addr().map_err(Failure::hidden)?);
        let attempt = Attempt::new(origin, invite);
        let page = attempt.address(&self.0.place.authorization)?;
        let (sender, mut callbacks) = mpsc::unbounded_channel();
        let deliver = move |callback| sender.send(callback).is_ok();
        let waiting = oauth::serve(listener, Provider::NotOrganic, attempt.state.clone(), deliver);
        open(&page);
        let callback = select! {
            Some(callback) = callbacks.recv() => callback,
            () = waiting => return Err(told(TOO_LATE)),
        };
        let session = self.finish(&attempt, &callback).await?;
        let _changing = self.0.changing.lock().await;
        self.keep(&session).await
    }

    /// Changes what the browser brought back into a session.
    async fn finish(&self, attempt: &Attempt, callback: &str) -> Result<Session> {
        let callback = Url::parse(callback).map_err(Failure::hidden)?;
        let brought: HashMap<_, _> = callback.query_pairs().collect();
        let brought = |name: &str| brought.get(name).map(AsRef::as_ref);
        let Some(code) = brought("code").filter(|_| brought("error").is_none()) else {
            return Err(Refusal::named(brought("error"), brought("support_id")).told(NOT_APPROVED));
        };
        let request = json!({
            "code": code,
            "code_verifier": attempt.verifier,
            "client_id": attempt.origin,
            "redirect_uri": attempt.redirect(),
            "dpop_jwk": attempt.key.public(),
            "device_session": true,
            "device_name": "Keating desktop",
        });
        let request = self.post("/v1/public/token", &request);
        let answered = self.send(request).await.map_err(|_| told(NOT_REACHED))?;
        if !answered.is_good() {
            return Err(answered.refusal().told(NOT_FINISHED));
        }
        let or = |sentence| Refusal::named(None, answered.support.as_deref()).told(sentence);
        let tokens = answered.json();
        let session = Session::new(&attempt.key).with(&tokens).ok_or_else(|| or(NOT_FINISHED))?;
        if tokens["email_verified"] != true {
            return Err(or(NOT_VERIFIED));
        }
        // An invite is for whole lessons.
        let may_learn = || FACTS.lesson_scopes.iter().all(|scope| session.may(scope));
        if !session.may(TO_ANSWER) || (attempt.invite.is_some() && !may_learn()) {
            return Err(or(NOT_ALLOWED));
        }
        Ok(session)
    }

    /// Whether the learner is signed in. This asks nobody.
    pub async fn is_signed_in(&self) -> bool {
        self.saved().await.is_ok_and(|session| session.is_some())
    }

    /// Forgets the sign-in here first, and then tells Not Organic.
    pub async fn sign_out(&self) -> Result<()> {
        let session = {
            let _changing = self.0.changing.lock().await;
            let session = self.saved().await;
            self.forget().await?;
            session.ok().flatten()
        };
        if let Some((session, refresh)) = session.and_then(|session| Some((session.clone(), session.refresh?))) {
            let path = "/v1/public/device/revoke";
            let proof = session.proof(&Method::POST, &self.url(path), &refresh)?;
            let request = self.post(path, &json!({ "refresh_token": refresh })).header("dpop", proof);
            // If this does not arrive, the session there ends by itself.
            let _ = timeout(REVOKE_LIMIT, self.send(request)).await;
        }
        Ok(())
    }

    /// The models that this learner may ask, in the order for them to choose from. While Not Organic does not say,
    /// the last ones it named, or else the usual one.
    pub async fn models(&self) -> Vec<Model> {
        let usual = || FACTS.models[..1].to_vec();
        let Ok(Some(session)) = self.saved().await else { return usual() };
        let session = (session.id, session.scope);
        let known = lock(&self.0.listed).clone().filter(|listed| listed.session == session);
        if let Some(listed) = known.as_ref().filter(|listed| listed.at.elapsed() < FRESH) {
            return listed.models.clone();
        }
        let answer = self.get("/v1/models").await.unwrap_or_default();
        let Some(offered) = answer["data"].as_array() else {
            return known.map_or_else(usual, |listed| listed.models);
        };
        let is_offered = |model: &&Model| offered.iter().any(|one| one["id"] == model.id());
        let models: Vec<_> = FACTS.models.iter().filter(is_offered).cloned().collect();
        *lock(&self.0.listed) = Some(Listed { session, at: Instant::now(), models: models.clone() });
        models
    }

    /// What the learner is called there. Nothing when Not Organic does not say.
    pub async fn name(&self) -> Option<String> {
        let answer = self.get("/v1/account").await?;
        let account = answer.get("account").unwrap_or(&answer);
        let names = ["displayName", "display_name", "name", "preferred_name", "handle"];
        let name = names.iter().find_map(|field| {
            let found = [&account["profile"][field], &account[field]].into_iter().find_map(Value::as_str)?;
            Some(found.trim()).filter(|name| !name.is_empty())
        })?;
        Some(name.chars().take(MOST_NAME_LETTERS).collect())
    }

    /// Makes the request for an answer. `id` stays the same when the same answer is asked for again.
    pub(crate) async fn request(&self, step: &Step, id: &str) -> Result<provider::Request, Obstacle> {
        let session = self.session().await?;
        // A model from a saved lesson can name any address. The token goes only to the learner's own.
        let mut model = step.model.clone();
        model.set("baseUrl", self.url("/v1"));
        let ask = Ask { model: &model, ..step.ask() };
        let mut request = provider::request(&ask, Some(&session.access))?;
        for name in FOREIGN_HEADERS {
            request.headers.remove(name);
        }
        session.sign(&mut request.headers, &Method::POST, &request.url)?;
        request.headers.insert("idempotency-key", HeaderValue::try_from(id).map_err(Failure::hidden)?);
        request.headers.insert("x-notorganic-max-cost-microusd", FACTS.most_cost_microusd.into());
        Ok(request)
    }

    /// Reads why an answer was refused, and gives the page that the reader of the protocol gets. `used` is the
    /// authorization of the request: a late refusal for an older session says nothing about this one.
    pub(crate) async fn refused(&self, used: &HeaderValue, status: u16, support: Option<&str>, page: String) -> String {
        self.heed(&Refusal::of(status, support, &page), used).await;
        refusal::page_for_answer(status, support, &page).unwrap_or(page)
    }

    async fn heed(&self, refusal: &Refusal, used: &HeaderValue) {
        if refusal.ends_the_session() {
            let _changing = self.0.changing.lock().await;
            if let Ok(Some(session)) = self.saved().await
                && used.as_bytes() == format!("DPoP {}", session.access).as_bytes()
            {
                let _ = self.forget().await;
            }
        }
    }

    /// Reads something about the account.
    async fn get(&self, path: &str) -> Option<Value> {
        let session = self.session().await.ok()?;
        let answered = self.ask(&session, Method::GET, path, None).await.ok()??;
        answered.is_good().then(|| answered.json())
    }

    /// Asks for something that is not an answer to the learner. Nothing when Not Organic cannot be reached.
    async fn ask(
        &self,
        session: &Session,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Option<Answered>> {
        let mut headers = HeaderMap::new();
        session.sign(&mut headers, &method, &self.url(path))?;
        let used = headers[AUTHORIZATION].clone();
        let request = match body {
            // This may cost something.
            Some(body) => {
                let id = format!("keating_{}", new_id());
                let request = self.post(path, body).header("idempotency-key", id);
                request.header("x-notorganic-max-cost-microusd", FACTS.most_cost_microusd)
            }
            None => self.0.client.request(method, self.url(path)),
        };
        let Ok(answered) = self.send(request.headers(headers)).await else { return Ok(None) };
        if !answered.is_good() {
            self.heed(&answered.refusal(), &used).await;
        }
        Ok(Some(answered))
    }

    /// A session with access for now, renewed when there is need.
    async fn session(&self) -> Result<Session, Obstacle> {
        let account = self.clone();
        // On a task of its own: a learner who stops the answer meanwhile must not lose the new token.
        let current = tokio::spawn(async move {
            let _one_at_a_time = account.0.renewing.lock().await;
            match account.saved().await? {
                Some(session) if session.has_access() => Ok(session),
                Some(session) => account.renew(session).await,
                None => Err(Obstacle::SignedOut),
            }
        });
        current.await.unwrap_or_else(|broken| Err(Failure::hidden(broken).into()))
    }

    async fn renew(&self, old: Session) -> Result<Session, Obstacle> {
        let refresh = old.refresh.as_deref().unwrap_or_default();
        let path = "/v1/public/device/token";
        let proof = old.proof(&Method::POST, &self.url(path), refresh)?;
        let request = self.post(path, &json!({ "grant_type": "refresh_token", "refresh_token": refresh }));
        let answered = self.send(request.header("dpop", proof)).await.map_err(|_| Obstacle::NotRenewed)?;

        let _changing = self.0.changing.lock().await;
        // The learner may have signed out meanwhile, or signed in anew. What they did last counts.
        let saved = self.saved().await?.ok_or(Obstacle::SignedOut)?;
        if saved.refresh != old.refresh {
            return Ok(saved);
        }
        if answered.is_good() {
            let tokens = answered.json();
            let has_part_of_one = ["refresh_token", "refresh_expires_in"].iter().any(|name| tokens.get(name).is_some());
            let is_whole = !has_part_of_one || token(&tokens, "refresh_token", "refresh_expires_in").is_some();
            let is_verified = tokens["email_verified"] == true;
            if let Some(next) = old.with(&tokens).filter(|_| is_whole && is_verified) {
                self.keep(&next).await?;
                return Ok(next);
            }
            // The old token may be used up already.
            self.forget().await?;
            return Err(Obstacle::Refused(Refusal::without_proof(answered.support.as_deref())));
        }
        let refusal = answered.refusal();
        let is_overlap = answered.status == 409 && refusal.reason == Some(refusal::Reason::RequestFailed);
        if refusal.ends_the_session() {
            self.forget().await?;
            Err(Obstacle::Refused(refusal))
        } else if [400, 401, 403].contains(&answered.status) {
            self.forget().await?;
            Err(Obstacle::SignedOut)
        } else if is_overlap {
            Err(Obstacle::Refused(refusal))
        } else {
            Err(Obstacle::NotRenewed)
        }
    }

    /// The session in the safe, as long as it is good for something.
    async fn saved(&self) -> Result<Option<Session>> {
        let saved = self.0.safe.read(SAFE_NAME).await?;
        let session = saved.and_then(|saved| serde_json::from_str::<Session>(&saved).ok());
        Ok(session.filter(|session| session.has_access() || session.can_renew()))
    }

    async fn keep(&self, session: &Session) -> Result<()> {
        self.0.safe.write(SAFE_NAME, json!(session).to_string()).await
    }

    async fn forget(&self) -> Result<()> {
        self.0.safe.remove(SAFE_NAME).await
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.0.place.issuer)
    }

    fn post(&self, path: &str, body: &Value) -> RequestBuilder {
        self.0.client.post(self.url(path)).header(CONTENT_TYPE, "application/json").body(body.to_string())
    }

    async fn send(&self, request: RequestBuilder) -> reqwest::Result<Answered> {
        let mut response = request.send().await?;
        let support = support_id(response.headers());
        Ok(Answered {
            status: response.status().as_u16(),
            support,
            page: network::page(&mut response, MOST_BYTES).await,
        })
    }
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}
