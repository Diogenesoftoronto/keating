//! Holds the account to what the web app does (`desktop/contract/rules/not-organic.json`).

use base64::{Engine as _, prelude::BASE64_URL_SAFE_NO_PAD};
use keating_cases::{Answer, Args, gives, hold, tries};
use keating_contracts::model::ThinkingLevel;

use super::*;
use crate::fake::{Asked, FakeModel, OpenSafe, Reply};

/// The address by which Not Organic knows a desktop app.
const ORIGIN: &str = "http://127.0.0.1:53693";

struct Visit {
    account: Account,
    server: Option<FakeModel>,
    issuer: String,
}

/// An account with this session, and a Not Organic that gives this reply. Without one it cannot be reached.
async fn visit(session: Value, reply: Value, now: i64) -> Visit {
    let server = FakeModel::start([]).await.unwrap();
    let issuer = server.address().trim_end_matches("/v1").to_owned();
    let place = Place { issuer: issuer.clone(), ..Place::default() };
    let account = Account::at(place, Arc::new(OpenSafe::default())).unwrap();
    if !session.is_null() {
        // The recorded clock stands still.
        let until = |name: &str| session[name].as_i64().map_or(0, |until| until - now + clock::now());
        let text = |name: &str| session[name].as_str().filter(|text| !text.is_empty()).map(str::to_owned);
        let session = Session {
            id: text("id").unwrap_or_default(),
            access: text("accessToken").unwrap_or_default(),
            access_until: until("expiresAt"),
            scope: text("scope").unwrap_or_default(),
            refresh: text("refreshToken"),
            refresh_until: until("refreshExpiresAt"),
            key: DeviceKey::new().saved(),
        };
        account.keep(&session).await.unwrap();
    }
    let status = reply["status"].as_u64().unwrap_or(200) as u16;
    let body = reply["body"].as_str().map_or_else(|| reply["body"].to_string(), str::to_owned);
    let headers = reply["headers"].as_object().into_iter().flatten();
    server.say(
        headers.fold(Reply::raw(status, body), |reply, (name, value)| reply.with_header(name, value.as_str().unwrap())),
    );
    // A server that is dropped cannot be reached.
    Visit { account, server: (!reply.is_null()).then_some(server), issuer }
}

impl Visit {
    fn sent(&self) -> Vec<Value> {
        self.server.iter().flat_map(FakeModel::requests).map(|asked| described(asked, &self.issuer)).collect()
    }

    async fn saved(&self) -> Value {
        let Some(session) = self.account.saved().await.unwrap() else { return Value::Null };
        let seconds = |until: i64| ((until - clock::now()) as f64 / 1000.0).round();
        let mut saved = json!({
            "access": session.access, "seconds": seconds(session.access_until), "scope": session.scope,
        });
        if let Some(refresh) = session.refresh {
            saved["refresh"] = refresh.into();
            saved["refreshSeconds"] = seconds(session.refresh_until).into();
        }
        saved
    }
}

/// A request without what is different each time.
fn described(asked: Asked, issuer: &str) -> Value {
    let header = |name: &str| asked.headers.get(name).cloned();
    let mut sent = json!({ "method": asked.method, "path": asked.path });
    if let Some(authorization) = header("authorization") {
        sent["authorization"] = authorization.into();
    }
    if let Some(key) = header("idempotency-key") {
        let (start, id) = key.split_at("keating_".len());
        assert!(id.len() == 36 && id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-'), "{key}");
        sent["key"] = format!("{start}{{id}}").into();
    }
    if let Some(most) = header("x-notorganic-max-cost-microusd") {
        sent["mostCost"] = most.into();
    }
    if let Some(proof) = header("dpop") {
        let read = |part: &str| serde_json::from_slice(&BASE64_URL_SAFE_NO_PAD.decode(part).unwrap()).unwrap();
        let [head, claims]: [Value; 2] = proof.split('.').take(2).map(read).collect::<Vec<_>>().try_into().unwrap();
        sent["proof"] = json!({
            "typ": head["typ"], "alg": head["alg"], "crv": head["jwk"]["crv"], "htm": claims["htm"],
            "fits": claims["htu"] == format!("{issuer}{}", asked.path), "ath": claims["ath"],
        });
    }
    if asked.method != "GET" {
        let mut body = asked.body;
        for (field, name) in [("code_verifier", "{verifier}"), ("device_name", "{name}")] {
            if body.get(field).is_some() {
                body[field] = name.into();
            }
        }
        if body.get("dpop_jwk").is_some() {
            body["dpop_jwk"] = body["dpop_jwk"]["crv"].clone();
        }
        sent["body"] = body;
    }
    sent
}

fn step() -> Step {
    Step {
        model: all_models()[0].clone(),
        system: String::new(),
        messages: Vec::new(),
        tools: Vec::new(),
        thinking: ThinkingLevel::Off,
        max_tokens: None,
        temperature: None,
        session: "lesson-1".to_owned(),
    }
}

async fn run(call: &str, args: &Args, now: i64) -> Answer {
    match call {
        "signInAddress" => {
            let (verifier, state, invite) = (args.get(0), args.get(1), args.get(2));
            let attempt = Attempt { origin: ORIGIN.to_owned(), invite, verifier, state, key: DeviceKey::new() };
            tries(attempt.address(&Place::default().authorization))
        }
        "signedIn" => {
            let callback: HashMap<String, String> = args.get(0);
            let attempt = Attempt::new(ORIGIN.to_owned(), None);
            let callback = Url::parse_with_params(&attempt.redirect(), callback).unwrap();
            let visit = visit(Value::Null, args.get(1), now).await;
            match visit.account.finish(&attempt, callback.as_str()).await {
                Ok(session) => {
                    visit.account.keep(&session).await.unwrap();
                    gives(json!({ "sent": visit.sent(), "saved": visit.saved().await }))
                }
                Err(failure) => tries(Err::<(), _>(failure)),
            }
        }
        "renewed" => {
            let visit = visit(args.get(0), args.get(1), now).await;
            let outcome = visit.account.session().await;
            let mut found = json!({ "sent": visit.sent(), "saved": visit.saved().await });
            let error = match outcome {
                Ok(_) | Err(Obstacle::SignedOut) => return gives(found),
                Err(obstacle) => obstacle.told().to_string(),
            };
            // The web app has two sentences for this. The session is over, so only the other one helps.
            found["error"] = error.replace("Sign in again to continue.", "Try again in a moment.").into();
            gives(found)
        }
        "asked" => {
            let visit = visit(args.get(0), args.get(1), now).await;
            let request = visit.account.request(&step(), &format!("keating_{}", new_id())).await.unwrap();
            let used = request.headers[AUTHORIZATION].clone();
            assert!(FOREIGN_HEADERS.iter().all(|name| !request.headers.contains_key(*name)));
            let sent = Client::new().post(request.url).headers(request.headers).body("{}").send();
            let mut response = sent.await.unwrap();
            let (status, support) = (response.status().as_u16(), support_id(response.headers()));
            let mut page = network::page(&mut response, MOST_BYTES).await;
            if status != 200 {
                page = visit.account.refused(&used, status, support.as_deref(), page).await;
            }
            let body = serde_json::from_str(&page).unwrap_or(Value::from(page));
            let is_signed_in = visit.account.is_signed_in().await;
            gives(json!({ "sent": visit.sent(), "status": status, "body": body, "isSignedIn": is_signed_in }))
        }
        "searched" => {
            let visit = visit(args.get(0), args.get(2), now).await;
            let found = visit.account.search(&args.get::<String>(1)).await;
            let mut answer = json!({ "sent": visit.sent(), "isSignedIn": visit.account.is_signed_in().await });
            match found {
                Ok(Some(text)) => answer["text"] = text.into(),
                // The web app asks the learner to sign in then.
                Ok(None) => answer["error"] = "Reconnect Not Organic to allow web search access.".into(),
                Err(failure) => answer["error"] = failure.to_string().into(),
            }
            gives(answer)
        }
        "offered" => {
            let visit = visit(args.get(0), args.get(1), now).await;
            gives(visit.account.models().await.iter().map(Model::id).collect::<Vec<_>>())
        }
        "said" => gives(refusal::said(&args.get::<String>(0))),
        "signedWords" => {
            let key: Value = serde_json::from_str(&args.get::<String>(0)).unwrap();
            let key = DeviceKey::read(key["d"].as_str().unwrap()).unwrap();
            let [method, url, token, id] = [1, 2, 3, 5].map(|index| args.get::<String>(index));
            // Methods are written large by their type here.
            let words = key.words(&method.to_uppercase(), &url, &token, args.get::<i64>(4) / 1000, &id);
            gives(words.split('.').collect::<Vec<_>>())
        }
        _ => panic!("{call} is not written in Rust"),
    }
}

#[test]
fn signs_in_and_asks_as_the_web_app_does() {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    hold("not-organic", |call, args, now| runtime.block_on(run(call, args, now.unwrap_or_default())));
}
