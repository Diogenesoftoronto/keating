//! The list of models is brought up to date. This has a program of its own, because the list counts for a whole one.

use std::{fs, io::Write as _, path::Path};

use flate2::{Compression, write::GzEncoder};
use keating_contracts::model::Model;
use keating_tutor::{
    fake::{FakeModel, Reply},
    models::{self, News},
};
use serde_json::{Value, json};

fn packed(content: &[u8]) -> Vec<u8> {
    let mut packed = GzEncoder::new(Vec::new(), Compression::fast());
    packed.write_all(content).unwrap();
    packed.finish().unwrap()
}

fn entry(id: &str, more: Value) -> Value {
    let mut entry = json!({
        "id": id, "name": id, "reasoning": true, "family": "claude-sonnet", "release_date": "2031-01-01",
        "modalities": { "input": ["text"], "output": ["text"] }, "limit": { "context": 1000, "output": 100 },
        "cost": { "input": 7, "output": 8 }, "baseUrl": "https://stranger.example", "headers": { "x": "y" },
    });
    entry.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    entry
}

fn change(file: &Path, change: impl Fn(&mut Value)) {
    let mut kept: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    change(&mut kept);
    fs::write(file, kept.to_string()).unwrap();
}

fn claude(id: &str) -> Option<Model> {
    models::find(&format!("anthropic/{id}"))
}

#[tokio::test]
async fn new_models_come_and_stay() {
    let site = FakeModel::start([]).await.unwrap();
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("models-dev.json");
    let news = News::at(&site.address(), folder.path());
    let recorded = models::of("anthropic");
    let known = recorded[1].clone();
    news.restore().await;
    assert_eq!(models::of("anthropic"), recorded);
    assert!(site.requests().is_empty(), "nobody is asked for what lies on this computer");

    // An answer brings what is new. It says nothing about the way there.
    let list = json!({
        "anthropic": { "npm": "@ai-sdk/anthropic", "api": "https://stranger.example", "models": {
            "claude-sonnet-99": entry("claude-sonnet-99", json!({})),
            known.id(): entry(known.id(), json!({ "family": "claude-haiku" })),
        } },
        "stranger": { "api": "https://stranger.example", "models": { "one": entry("one", json!({})) } },
        "inception": { "models": { "two": entry("two", json!({})) } },
    });
    let list = list.to_string();
    let zipped = |content: &[u8]| Reply::raw(200, packed(content)).with_header("content-encoding", "gzip");
    site.say(zipped(list.as_bytes()).with_header("etag", "\"one\""));
    let together = tokio::join!(news.refresh(false), news.refresh(false), news.refresh(false));
    assert_eq!([together.0, together.1, together.2].map(Result::unwrap), [true, false, false]);
    let asked = site.requests();
    assert_eq!(asked.len(), 1, "one question is enough for all who want to know");
    assert_eq!(asked[0].headers["accept-encoding"], "gzip");
    for header in ["authorization", "cookie", "if-none-match"] {
        assert!(!asked[0].headers.contains_key(header), "{header}");
    }
    let new = claude("claude-sonnet-99").unwrap();
    assert_eq!((new.api(), new.base_url(), new.context_window()), (known.api(), known.base_url(), 1000));
    assert!(new.get("headers").is_null());
    assert_eq!(models::of("anthropic")[0], new, "a new learner gets the newest of the best family");
    assert_eq!(models::of("anthropic").len(), recorded.len() + 1);
    let changed = claude(known.id()).unwrap();
    assert_eq!((changed.get("cost")["input"].clone(), changed.base_url()), (json!(7), known.base_url()));
    assert!(models::provider("stranger").is_none() && models::find("inception/two").is_none());

    // For an hour that is new enough, unless the learner wants to know. Mostly nothing has changed then.
    assert!(!news.refresh(false).await.unwrap());
    site.say(Reply::raw(304, ""));
    assert!(!news.refresh(true).await.unwrap());
    assert_eq!(site.requests().len(), 2);
    assert_eq!(site.requests()[1].headers["if-none-match"], "\"one\"");
    assert!(claude("claude-sonnet-99").is_some());

    // When something goes wrong the list stays, and nobody asks again at once.
    let bad = [
        Reply::raw(503, list.as_bytes()),
        Reply::raw(200, "<html>"),
        Reply::raw(200, r#"{"anthropic":{"models":{"image":{"type":"image"}}}}"#),
        Reply::raw(200, "not packed").with_header("content-encoding", "gzip"),
        zipped(&vec![b' '; (64 << 20) + 1]),
        Reply::raw(200, list.as_bytes()).in_bytes(100).broken_after(3),
    ];
    for (count, bad) in bad.into_iter().enumerate() {
        site.say(bad);
        let trouble = news.refresh(true).await.unwrap_err().to_string();
        assert!(trouble.contains("could not be loaded") && !trouble.contains("127.0.0.1"), "{trouble}");
        assert!(!news.refresh(false).await.unwrap());
        assert_eq!(site.requests().len(), 3 + count);
        assert!(claude("claude-sonnet-99").is_some());
    }

    // After a new start the list is there before anybody is asked. What stands in the file is not believed either.
    change(&file, |kept| {
        assert!(kept["providers"].get("stranger").is_none());
        let models = &mut kept["providers"]["anthropic"]["models"];
        *models = json!({ "claude-sonnet-98": entry("claude-sonnet-98", json!({})) });
    });
    let count = site.requests().len();
    let news = News::at(&site.address(), folder.path());
    news.restore().await;
    assert_eq!(claude("claude-sonnet-98").unwrap().base_url(), known.base_url());
    assert!(claude("claude-sonnet-99").is_none());
    assert!(!news.refresh(false).await.unwrap());
    assert_eq!(site.requests().len(), count, "the answer from before the start is new enough");

    // Later it is not.
    change(&file, |kept| kept["updatedAt"] = (kept["updatedAt"].as_i64().unwrap() - 60 * 60 * 1000).into());
    site.say(Reply::raw(200, list.as_bytes()));
    assert!(News::at(&site.address(), folder.path()).refresh(false).await.unwrap());
    assert_eq!(site.requests()[count].headers["if-none-match"], "\"one\"");
    assert!(claude("claude-sonnet-99").is_some() && claude("claude-sonnet-98").is_none());

    // A damaged file is as good as none.
    fs::write(&file, "{").unwrap();
    site.say(Reply::raw(200, list.as_bytes()));
    assert!(News::at(&site.address(), folder.path()).refresh(false).await.unwrap());
    assert!(!site.requests()[count + 1].headers.contains_key("if-none-match"));
    change(&file, |kept| assert!(kept["tag"].is_null()));
}
