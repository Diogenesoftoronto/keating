//! What the learner has done with codebases: the places they read, the questions
//! they answered. The web app keeps one record for each repository in the page's
//! database. Here the same records lie in the learner's store, while the copies
//! of the code lie in a folder beside it, because they can be made again.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
};

use keating_contracts::text::trim;
use keating_core::{
    environment::{self, Environment},
    failure::{Result, told},
    folders::{DataFolder, Resources},
    host,
};
use serde_json::Value;
use tokio::sync::watch;

use crate::writer::{Change, Saving, Writer};

/// The web app's database and the part of it.
const PROGRESS: &str = "keating-codebases/progress";

/// How to start the program that reads codebases (`desktop/contract/reader`), and what it works with.
#[derive(Clone)]
pub struct Reader {
    pub node: PathBuf,
    pub script: PathBuf,
    pub environment: Environment,
    /// Where it keeps its copies.
    pub copies: PathBuf,
    /// The repositories that come with the app.
    pub ready: PathBuf,
}

impl Reader {
    pub fn new(resources: &Resources, data: &DataFolder, environment: &Environment) -> Self {
        Self {
            node: resources.node(),
            script: resources.reader(),
            environment: environment::host(environment),
            copies: data.path().join("codebases"),
            ready: resources.codebases(),
        }
    }

    pub fn settings(&self) -> host::Settings {
        host::Settings { node: self.node.clone(), script: self.script.clone(), environment: self.environment.clone() }
    }
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Codebases {
    writer: Writer,
    reader: Reader,
    turns: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    news: watch::Sender<Records>,
}

/// Records of repositories by their keys, as they were changed last since the app was started.
pub type Records = Arc<HashMap<String, Arc<Value>>>;

impl Codebases {
    pub(crate) fn new(writer: Writer, reader: Reader) -> Self {
        Self { writer, reader, turns: Arc::default(), news: watch::Sender::default() }
    }

    pub fn reader(&self) -> &Reader {
        &self.reader
    }

    /// The record of one repository, exactly as it was kept. Nothing before the learner has done anything with it.
    pub async fn progress(&self, key: &str) -> Result<Option<Value>> {
        self.writer.read(PROGRESS, key).await
    }

    /// The records of all repositories.
    pub async fn all_progress(&self) -> Result<Vec<Value>> {
        self.writer.read_all(PROGRESS).await
    }

    /// Keeps a record under the key that stands in it.
    pub fn keep(&self, progress: &Value) -> Saving {
        let key = trim(progress["key"].as_str().unwrap_or_default());
        if key.is_empty() {
            return Saving::settled(Err(told("This record does not say which repository it belongs to.")));
        }
        match Change::put(PROGRESS, key, progress) {
            Ok(change) => {
                let news = (key.to_owned(), Arc::new(progress.clone()));
                self.news.send_modify(|records| drop(Arc::make_mut(records).insert(news.0, news.1)));
                self.writer.write(vec![change])
            }
            Err(failure) => Saving::settled(Err(failure)),
        }
    }

    /// Removes a record, because the learner wants it gone.
    pub fn remove(&self, key: &str) -> Saving {
        self.writer.write(vec![Change::remove(PROGRESS, key)])
    }

    /// Changes the record of one repository by what it holds now. Changes of one record wait for each other, so that
    /// two windows, or two answers in a row, never write over what the other one did. `change` gives the whole new
    /// record, or nothing when it stays as it is, and what else came of it. The record is handed in when this ends;
    /// like everything else it is tried again until it is on the disk.
    pub async fn change<T, Changed>(&self, key: &str, change: impl FnOnce(Option<Value>) -> Changed) -> Result<T>
    where
        Changed: Future<Output = Result<(Option<Value>, T)>>,
    {
        let turn = {
            let mut turns = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
            turns.entry(key.to_owned()).or_default().clone()
        };
        let _turn = turn.lock().await;
        let (next, outcome) = change(self.progress(key).await?).await?;
        if let Some(next) = next {
            drop(self.keep(&next));
        }
        Ok(outcome)
    }

    /// Hears of every record that is kept, whichever window it comes from.
    pub fn news(&self) -> watch::Receiver<Records> {
        self.news.subscribe()
    }
}
