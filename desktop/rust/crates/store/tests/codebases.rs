//! What the learner has done with codebases is kept as the web app wrote it.

use keating_store::fake::Memory;
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn a_record_stays_as_the_web_app_wrote_it() {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    assert_eq!(store.codebases().progress("ada/tiny").await.unwrap(), None);
    let record = json!({ "key": "ada/tiny", "sha": "abc", "stops": { "main": 1 }, "questions": {}, "later": [1.5] });
    store.codebases().keep(&record).await.unwrap();
    assert!(store.codebases().keep(&json!({ "stops": {} })).await.is_err());
    store.close().await.unwrap();

    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    assert_eq!(store.codebases().progress("ada/tiny").await.unwrap(), Some(record.clone()));
    assert_eq!(store.codebases().all_progress().await.unwrap(), [record]);
    let reader = store.codebases().reader();
    assert_eq!(reader.copies, store.codebases().reader().copies);
    assert!(reader.copies.starts_with(folder.path().canonicalize().unwrap()));
    store.close().await.unwrap();
}

#[tokio::test]
async fn two_windows_change_one_record_in_turn() {
    let folder = tempfile::tempdir().unwrap();
    let store = Arc::new(Memory::default()).store(folder.path());
    store.ready().await.unwrap();
    let mut news = store.codebases().news();
    let count = |by: i64| {
        let codebases = store.codebases();
        async move {
            let change = async |stored: Option<serde_json::Value>| {
                let before = stored.map_or(0, |record| record["count"].as_i64().unwrap());
                // The rules take a while. Whoever comes in between has to wait for them.
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                Ok((Some(json!({ "key": "ada/tiny", "count": before + by })), before))
            };
            codebases.change("ada/tiny", change).await.unwrap()
        }
    };
    assert_eq!(tokio::join!(count(1), count(10), count(100)), (0, 1, 11));
    assert_eq!(store.codebases().progress("ada/tiny").await.unwrap().unwrap()["count"], 111);
    assert!(news.has_changed().unwrap());
    assert_eq!(news.borrow_and_update()["ada/tiny"]["count"], 111);

    // What stays as it is wakes nobody, and what fails changes nothing.
    store.codebases().change("ada/tiny", async |_| Ok((None, ()))).await.unwrap();
    let failed = store.codebases().change::<(), _>("ada/tiny", async |_| Err(keating_core::failure::told("No."))).await;
    assert!(failed.is_err() && !news.has_changed().unwrap());
    store.close().await.unwrap();
}
