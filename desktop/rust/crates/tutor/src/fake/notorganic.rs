//! A Not Organic on this computer. It is as strict as the real one should be: a
//! code and a refresh token are good for one use, and a token only together with
//! the key that it was given to.

use std::{
    collections::{HashMap, HashSet},
    io,
    time::Duration,
};

use base64::{Engine as _, prelude::BASE64_URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier as _};
use serde_json::{Value, json};
use url::Url;

use super::{Asked, FakeModel, Reply, lock};
use crate::{
    clock,
    notorganic::{Place, hash, new_id},
};

/// What the learner is called there.
pub const LEARNER: &str = "Robin";

pub struct FakeNotOrganic(FakeModel);

impl FakeNotOrganic {
    /// `replies` are for the lessons of those who signed in.
    pub async fn start(replies: impl IntoIterator<Item = Reply>) -> io::Result<Self> {
        let model = FakeModel::start(replies).await?;
        let issuer = format!("http://{}", model.address);
        lock(&model.script).door = Some(Door { issuer, seconds: 300, ..Door::default() });
        Ok(Self(model))
    }

    /// For [`crate::notorganic::Account::at`].
    pub fn place(&self) -> Place {
        let issuer = format!("http://{}", self.0.address);
        Place { authorization: format!("{issuer}/authorize"), issuer, port: 0 }
    }

    /// Does what the learner's browser does when they agree, and gives the page that it shows at the end.
    pub async fn visit(&self, page: &str) -> reqwest::Result<String> {
        let browser = reqwest::Client::builder().no_proxy().build()?;
        browser.get(self.agree(page)).send().await?.text().await
    }

    /// The learner agrees. Gives the address that the browser goes back to.
    pub fn agree(&self, page: &str) -> String {
        let query: HashMap<String, String> =
            Url::parse(page).expect("the page is an address").query_pairs().into_owned().collect();
        assert_eq!(query["response_type"], "code");
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(query["redirect_uri"], format!("{}/notorganic/callback", query["client_id"]));
        let code = new_id();
        let back = format!("{}?code={code}&state={}", query["redirect_uri"], query["state"]);
        let grant = Grant {
            code,
            challenge: query["code_challenge"].clone(),
            client: query["client_id"].clone(),
            scope: query["scope"].clone(),
        };
        self.door(|door| door.grants.push(grant));
        back
    }

    /// How long access lasts from now on.
    pub fn lasts(&self, seconds: i64) {
        self.door(|door| door.seconds = seconds);
    }

    /// Waits before each answer about the account from now on.
    pub fn slowly(&self, pause: Duration) {
        self.door(|door| door.pause = pause);
    }

    /// Ends every session, as a learner can do on the website.
    pub fn end_sessions(&self) {
        self.door(|door| door.sessions.clear());
    }

    /// How many sessions there are.
    pub fn sessions(&self) -> usize {
        self.door(|door| door.sessions.len())
    }

    /// Adds to the end of the script.
    pub fn say(&self, reply: Reply) {
        self.0.say(reply);
    }

    pub fn requests(&self) -> Vec<Asked> {
        self.0.requests()
    }

    fn door<T>(&self, change: impl FnOnce(&mut Door) -> T) -> T {
        change(lock(&self.0.script).door.as_mut().expect("there is a door from the start"))
    }
}

/// What a learner agreed to.
struct Grant {
    code: String,
    challenge: String,
    client: String,
    scope: String,
}

struct Session {
    key: VerifyingKey,
    access: String,
    until: i64,
    refresh: String,
    scope: String,
}

#[derive(Default)]
pub struct Door {
    issuer: String,
    grants: Vec<Grant>,
    sessions: Vec<Session>,
    /// The ids of all proofs until now. None is good twice.
    proofs: HashSet<String>,
    seconds: i64,
    pause: Duration,
}

fn refuse(status: u16, code: &str) -> Reply {
    Reply::raw(status, json!({ "error": { "code": code } }).to_string())
}

fn give(what: Value) -> Reply {
    Reply::raw(200, what.to_string())
}

fn decoded(letters: &str) -> Option<Vec<u8>> {
    BASE64_URL_SAFE_NO_PAD.decode(letters).ok()
}

fn public_key(jwk: &Value) -> Option<VerifyingKey> {
    let half = |name: &str| decoded(jwk[name].as_str()?);
    // The secret half has no business here.
    let is_right = jwk["kty"] == "EC" && jwk["crv"] == "P-256" && jwk.get("d").is_none();
    let point = [vec![4], half("x")?, half("y")?].concat();
    VerifyingKey::from_sec1_bytes(&point).ok().filter(|_| is_right)
}

impl Door {
    /// Answers all but the questions for the tutor, and refuses those that nobody signed.
    pub fn answer(&mut self, asked: &Asked) -> Option<Reply> {
        Some(self.reply(asked)?.slowly(self.pause))
    }

    fn reply(&mut self, asked: &Asked) -> Option<Reply> {
        let body = &asked.body;
        let text = |name: &str| body[name].as_str().unwrap_or_default();
        let header = |name: &str| asked.headers.get(name).map(String::as_str).unwrap_or_default();
        let refresh = |door: &Self| door.sessions.iter().position(|session| session.refresh == text("refresh_token"));
        Some(match asked.path.as_str() {
            "/v1/public/token" => {
                let grant = self.grants.iter().position(|grant| grant.code == text("code"));
                let grant = grant.map(|at| self.grants.remove(at)).filter(|grant| {
                    let redirect = format!("{}/notorganic/callback", grant.client);
                    let is_the_app = text("client_id") == grant.client && text("redirect_uri") == redirect;
                    is_the_app && hash(text("code_verifier")) == grant.challenge && body["device_session"] == true
                });
                match grant.zip(public_key(&body["dpop_jwk"])) {
                    Some((grant, key)) => self.open(key, grant.scope),
                    None => refuse(400, "invalid_authorization"),
                }
            }
            "/v1/public/device/token" => match refresh(self) {
                Some(at) if self.is_signed(asked, at, text("refresh_token")) => {
                    let old = self.sessions.remove(at);
                    self.open(old.key, old.scope)
                }
                _ => refuse(401, "invalid_token"),
            },
            "/v1/public/device/revoke" => match refresh(self) {
                Some(at) if self.is_signed(asked, at, text("refresh_token")) => {
                    self.sessions.remove(at);
                    give(json!({}))
                }
                _ => refuse(401, "invalid_token"),
            },
            path => {
                let access = header("authorization").strip_prefix("DPoP ").unwrap_or_default();
                let now = clock::now();
                let at = self.sessions.iter().position(|session| session.access == access && session.until > now);
                if !at.is_some_and(|at| self.is_signed(asked, at, access)) {
                    return Some(refuse(401, "invalid_token"));
                }
                let has_limits = header("idempotency-key").starts_with("keating_")
                    && header("x-notorganic-max-cost-microusd").parse::<u64>().is_ok_and(|most| most > 0);
                match path {
                    "/v1/responses" | "/v1/chat/completions" if has_limits => return None,
                    "/v1/models" => {
                        let models = ["infer-image", "inkling-2-small", "gpt-6-luna"].map(|id| json!({ "id": id }));
                        give(json!({ "object": "list", "data": models }))
                    }
                    "/v1/web/search" if has_limits => {
                        let title = format!("About {}", text("query"));
                        let page =
                            json!({ "url": "https://example.com/found", "title": title, "snippet": "The moon." });
                        give(json!({ "results": [page] }))
                    }
                    "/v1/account" => {
                        give(json!({ "account": { "id": "learner-1", "profile": { "displayName": LEARNER } } }))
                    }
                    _ => refuse(400, "bad_request"),
                }
            }
        })
    }

    fn open(&mut self, key: VerifyingKey, scope: String) -> Reply {
        let (access, refresh) = (format!("access-{}", new_id()), format!("refresh-{}", new_id()));
        let tokens = json!({
            "access_token": access, "token_type": "DPoP", "expires_in": self.seconds, "scope": scope,
            "refresh_token": refresh, "refresh_expires_in": 30 * 24 * 3600, "email_verified": true,
        });
        let until = clock::now() + self.seconds * 1000;
        self.sessions.push(Session { key, access, until, refresh, scope });
        give(tokens)
    }

    /// Whether the holder of this session's key signed the request, now, for this token, and only once.
    fn is_signed(&mut self, asked: &Asked, session: usize, token: &str) -> bool {
        let key = &self.sessions[session].key;
        let read = |part: &str| serde_json::from_slice::<Value>(&decoded(part)?).ok();
        let claims = || {
            let (words, signature) = asked.headers.get("dpop")?.rsplit_once('.')?;
            let (head, claims) = words.split_once('.')?;
            key.verify(words.as_bytes(), &Signature::from_slice(&decoded(signature)?).ok()?).ok()?;
            let head = read(head)?;
            let is_right = head["typ"] == "dpop+jwt" && head["alg"] == "ES256" && public_key(&head["jwk"])? == *key;
            read(claims).filter(|_| is_right)
        };
        let Some(claims) = claims() else { return false };
        let is_now = claims["iat"].as_i64().is_some_and(|at| (clock::now() / 1000 - at).abs() < 60);
        is_now
            && claims["htm"] == asked.method
            && claims["htu"] == format!("{}{}", self.issuer, asked.path)
            && claims["ath"] == hash(token)
            && self.proofs.insert(claims["jti"].to_string())
    }
}
