//! The models a learner can choose, held to what the web app offers and finds:
//! `desktop/contract/models.json` and `servers.json`.

use std::sync::{Arc, Mutex};

use keating_cases::{contract, list, text};
use keating_contracts::model::Model;
use keating_tutor::{ask::Ask, models, network::Key, provider};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

/// A server that answers from a function, and remembers what it was asked and with which key.
async fn server(answer: impl Fn(&str) -> (u16, String) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    tokio::spawn(async move {
        while let Ok((mut connection, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut buffer = [0; 4096];
            // The questions are short: head and body are here when the body is whole.
            let (head, body) = loop {
                let count = connection.read(&mut buffer).await.unwrap();
                request.extend_from_slice(&buffer[..count]);
                let whole = String::from_utf8_lossy(&request).into_owned();
                let Some((head, body)) = whole.split_once("\r\n\r\n") else { continue };
                let length =
                    head.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length: ")?.parse().ok());
                if body.len() >= length.unwrap_or(0) {
                    break (head.to_owned(), body.to_owned());
                }
            };
            let model = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|body| Some(format!(" {}", body["model"].as_str()?)));
            let first: Vec<_> = head.lines().next().unwrap().split(' ').collect();
            let question = format!("{} {}{}", first[0], first[1], model.unwrap_or_default());
            let key = head.lines().find(|line| {
                let line = line.to_lowercase();
                line.starts_with("authorization:") || line.starts_with("x-api-key:")
            });
            log.lock().unwrap().push(format!("{question} {}", key.unwrap_or("nobody")));
            let (status, body) = answer(&question);
            let reply =
                format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            connection.write_all(reply.as_bytes()).await.unwrap();
        }
    });
    (address, asked)
}

#[test]
fn the_list_of_the_web_app_with_the_first_choice_in_front() {
    let recorded = contract("models.json");
    let providers = models::providers();
    let first: Vec<_> = providers.iter().take(3).map(|provider| provider.id.as_str()).collect();
    assert_eq!(first, ["anthropic", "openai", "google"]);
    for id in ["openai-codex", "github-copilot"] {
        assert!(models::provider(id).is_none(), "a pasted key does not help there");
    }
    for provider in providers {
        let entry = list(&recorded["providers"]).iter().find(|entry| entry["id"] == *provider.id).unwrap();
        let known: Vec<_> = list(&entry["models"]).iter().map(|model| text(&model["id"])).collect();
        let models = provider.models();
        if let Some(default) = models.iter().position(|model| entry["default"] == model.id()) {
            assert_eq!(default, 0, "{}", provider.id);
        }
        // The others keep the order of the picker.
        let places: Vec<_> = models[1..].iter().map(|model| known.iter().position(|id| *id == model.id())).collect();
        assert!(places.is_sorted() && places.iter().all(Option::is_some), "{}", provider.id);
        assert!(provider.key_page.starts_with("https://"));
        for model in models {
            assert!(!model.base_url().contains('{'), "{}", model.id());
            provider::request(&Ask::new(model, &[]), Some("key")).unwrap();
            assert_eq!(models::find(&format!("{}/{}", provider.id, model.id())).as_ref(), Some(model));
        }
    }
    assert_eq!(models::find("openrouter/no/such"), None);
    assert_eq!(models::find("openai"), None);
    assert!(models::of("nobody").is_empty());
}

#[test]
fn a_new_learner_gets_a_model_of_a_connected_provider() {
    let choice = |connected: &[&str]| {
        let model = models::first_choice(|id| connected.contains(&id));
        model.map_or("nobody".to_owned(), |model| model.provider().to_owned())
    };
    assert_eq!(choice(&["groq", "inception", "anthropic"]), "anthropic");
    assert_eq!(choice(&["zai", "groq"]), "groq", "then the order of the picker counts");
    assert_eq!(choice(&[]), "nobody");
    assert_eq!(choice(&["somebody"]), "nobody");
}

#[tokio::test]
async fn a_sign_in_of_the_older_app_is_named_and_kept() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    let names =
        ["anthropic", "oauth:anthropic", "oauth:github-copilot", "oauth:openai-codex", "openai", "oauth:nobody"];
    for name in names {
        store.keys().set(name, "secret").await.unwrap();
    }
    let keys = store.keys().ids().await.unwrap();
    assert_eq!(models::unusable_sign_ins(&keys), ["Claude", "GitHub Copilot", "ChatGPT"]);
    assert!(models::unusable_sign_ins(["anthropic", "openai"]).is_empty());
    assert_eq!(store.keys().ids().await.unwrap().len(), names.len());
}

#[tokio::test]
async fn finds_the_models_on_a_learners_own_server() {
    for case in list(&contract("servers.json")["cases"]) {
        let replies = case["replies"].clone();
        let (address, _) = server(move |question| match replies.get(question) {
            Some(reply) => (200, reply.to_string()),
            None => (404, String::new()),
        })
        .await;
        let here = |text: &str| text.replace("http://192.0.2.1:1234", &address);
        let provider = &case["provider"];
        let (name, kind) = (text(&provider["name"]), text(&provider["type"]));
        let base = here(text(&provider["baseUrl"]));
        let found = if kind == "anthropic-messages" {
            let models: Vec<Model> = serde_json::from_value(provider["models"].clone()).unwrap();
            assert!(models::on_server(name, kind, &base, None).await.is_err());
            models::by_hand(name, kind, &base, &models)
        } else {
            models::on_server(name, kind, &base, None).await.unwrap()
        };
        let expected: Value = serde_json::from_str(&here(&case["models"].to_string())).unwrap();
        assert_eq!(json!(found), expected, "{}", case["name"]);
    }
}

#[tokio::test]
async fn says_what_is_wrong_with_a_server() {
    let key = Key::new("k1");
    let (address, asked) = server(|_| (401, String::new())).await;
    let problem = models::on_server("S", "vllm", &address, Some(&key)).await.unwrap_err().to_string();
    assert!(problem.contains("wants a key"), "{problem}");
    assert_eq!(asked.lock().unwrap()[0].to_lowercase(), "get /v1/models authorization: bearer k1");
    let (address, _) = server(|_| (200, "<html>".to_owned())).await;
    let problem = models::on_server("S", "gateway", &address, None).await.unwrap_err().to_string();
    assert!(problem.contains("does not answer like a model server"), "{problem}");
    let problem = models::on_server("S", "ollama", "http://127.0.0.1:1", None).await.unwrap_err().to_string();
    assert!(problem.contains("could not reach") && !problem.contains("127.0.0.1"), "{problem}");
}

#[tokio::test]
async fn tries_a_key() {
    let model = |address: &str, api: &str, provider: &str| -> Model {
        serde_json::from_value(json!({ "id": "m", "api": api, "provider": provider, "baseUrl": address })).unwrap()
    };
    let key = Key::new("k1");
    for (status, accepted) in
        [(200, Some(true)), (429, Some(true)), (401, Some(false)), (403, Some(false)), (500, None)]
    {
        let (address, asked) = server(move |_| (status, "{}".to_owned())).await;
        let check = models::check_key(&model(&address, "openai-completions", "x"), &key).await;
        assert_eq!(check.is_accepted, accepted, "{status}: {}", check.sentence);
        let check = models::check_key(&model(&address, "anthropic-messages", "anthropic"), &key).await;
        assert_eq!(check.is_accepted, accepted);
        let asked: Vec<_> = asked.lock().unwrap().iter().map(|question| question.to_lowercase()).collect();
        assert_eq!(asked, ["get /models authorization: bearer k1", "get /v1/models x-api-key: k1"]);
    }
    let unsure = models::check_key(&model("http://127.0.0.1:1", "openai-completions", "inception"), &key).await;
    assert_eq!(unsure.is_accepted, None, "its list is public, so it says nothing about a key");
    let away = models::check_key(&model("http://127.0.0.1:1", "openai-completions", "x"), &key).await;
    assert!(away.sentence.contains("Couldn't reach"));
}
