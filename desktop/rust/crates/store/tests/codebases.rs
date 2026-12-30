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
