//! The tutors that run on this computer. Only one works at a time: two large models together would not fit into the
//! memory of most computers.

use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};

use futures_util::future::join_all;
use reqwest::Client;
use serde::Serialize;
use tokio::{sync::Mutex, time::timeout};

use crate::{
    environment::{self, Environment},
    failure::{Result, told},
};

mod activity;
mod bonsai;
pub mod catalogue;
mod computer;
mod download;
#[cfg(all(feature = "fake", unix))]
pub mod fake;
mod files;
mod litert;
mod program;
pub mod request;

use bonsai::Bonsai;
use catalogue::{CATALOGUE, Catalogue};
use litert::{LiteRt, Runner};
use request::{LabelRequest, TutorRequest};

/// What a learner reads when the real cause belongs in the log.
pub const FAILED: &str = "The offline tutor could not complete the request.";
pub const MISSING: &str = "This tutor is not on your computer yet. Download it first.";
pub const DAMAGED: &str = "The downloaded tutor is damaged. Download it again.";
const ANSWER_CANCELLED: &str = "Offline generation cancelled.";
const TOO_LONG: &str = "Offline tutor exceeded its time or response limit.";
/// So long the app waits for the tutors when it closes.
const GOODBYE_LIMIT: Duration = Duration::from_secs(5);

/// Gets the next piece of an answer.
pub type Hear<'a> = &'a mut (dyn FnMut(&str) + Send);

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineStatus {
    /// The tutor could run on this computer.
    pub available: bool,
    pub installed: bool,
    pub downloading: bool,
    /// It came with the app and cannot be removed.
    pub bundled: bool,
    pub generating: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    /// Why the tutor cannot be used, for the learner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct Settings {
    /// Where downloads go: `offline-tutor` in the data folder.
    pub folder: PathBuf,
    /// The program `keating-offline`.
    pub runner: PathBuf,
    /// The first tutor, in an edition that brings it along.
    pub bundled: PathBuf,
    /// The app's own environment. The tutors get only the listed part.
    pub environment: Environment,
}

/// The offline tutors, by their ids in the catalogue. All clones are the same tutors.
#[derive(Clone)]
pub struct Offline(Arc<Tutors>);

struct Tutors {
    lite_rt: BTreeMap<String, Arc<LiteRt>>,
    bonsai_id: String,
    bonsai: Arc<Bonsai>,
    /// Held by the one that works. Whoever comes meanwhile waits in line.
    turn: Mutex<()>,
}

enum Tutor<'a> {
    LiteRt(&'a Arc<LiteRt>),
    Bonsai(&'a Arc<Bonsai>),
}

impl Offline {
    pub fn new(settings: Settings) -> Result<Self> {
        Ok(Self::with(&CATALOGUE, settings, download::client()?, download::local_client()?, computer::memory()))
    }

    fn with(catalogue: &Catalogue, settings: Settings, client: Client, local: Client, memory: u64) -> Self {
        let environment = environment::inherited(&settings.environment);
        let runner = Arc::new(Runner::new(settings.runner, environment.clone(), catalogue.runner.identity.clone()));
        let lite_rt = catalogue.lite_rt.iter().map(|(id, model)| {
            let bundled = (*id == catalogue.tutors[0]).then(|| settings.bundled.clone());
            let tutor = LiteRt::new(model.clone(), &settings.folder, bundled, runner.clone(), client.clone());
            (id.clone(), Arc::new(tutor))
        });
        Self(Arc::new(Tutors {
            lite_rt: lite_rt.collect(),
            bonsai_id: catalogue.bonsai.id.clone(),
            bonsai: Arc::new(Bonsai::new(bonsai::Settings {
                files: catalogue.bonsai.clone(),
                folder: settings.folder.join("bonsai-2-27b"),
                environment,
                client,
                local,
                memory,
            })),
            turn: Mutex::default(),
        }))
    }

    fn tutor(&self, id: &str) -> Result<Tutor<'_>> {
        let bonsai = (id == self.0.bonsai_id).then_some(Tutor::Bonsai(&self.0.bonsai));
        let tutor = self.0.lite_rt.get(id).map(Tutor::LiteRt).or(bonsai);
        tutor.ok_or_else(|| told("Unknown offline model."))
    }

    /// What is known at a glance: a file counts by its size until its tutor is used.
    pub async fn status(&self, id: &str) -> Result<OfflineStatus> {
        match self.tutor(id)? {
            Tutor::LiteRt(tutor) => tutor.status().await,
            Tutor::Bonsai(tutor) => tutor.status().await,
        }
    }

    /// Returns when everything is here. The download goes on when nobody waits for it, and goes on from where it was
    /// after a pause.
    pub async fn download(&self, id: &str) -> Result<()> {
        match self.tutor(id)? {
            Tutor::LiteRt(tutor) => tutor.download().await,
            Tutor::Bonsai(tutor) => tutor.download().await,
        }
    }

    pub async fn pause(&self, id: &str) -> Result<()> {
        match self.tutor(id)? {
            Tutor::LiteRt(tutor) => tutor.activity.cancel_download().await,
            Tutor::Bonsai(tutor) => tutor.activity.cancel_download().await,
        }
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> Result<()> {
        match self.tutor(id)? {
            Tutor::LiteRt(tutor) => tutor.remove().await,
            Tutor::Bonsai(tutor) => tutor.remove().await,
        }
    }

    /// Dropping the future stops the answer.
    pub async fn answer(&self, id: &str, request: &TutorRequest, hear: Hear<'_>) -> Result<String> {
        let tutor = self.tutor(id)?;
        let _turn = self.0.turn.lock().await;
        match tutor {
            Tutor::LiteRt(tutor) => {
                self.0.bonsai.unload().await;
                tutor.answer(request, hear).await
            }
            Tutor::Bonsai(tutor) => tutor.answer(request, hear).await,
        }
    }

    /// The judge's opinion. Whatever goes wrong means that it has none, and so does a tutor that is at work: nobody
    /// should wait for a judge.
    pub async fn score(&self, request: &LabelRequest) -> Option<Vec<f64>> {
        let judge = self.0.lite_rt.get(&request.model)?;
        let _turn = self.0.turn.try_lock().ok()?;
        self.0.bonsai.unload().await;
        judge.score(request).await
    }

    /// Ends every download and every program for good.
    pub async fn stop(&self) {
        let lite_rt = join_all(self.0.lite_rt.values().map(|tutor| tutor.activity.close()));
        let ending = async { tokio::join!(lite_rt, self.0.bonsai.stop()) };
        if timeout(GOODBYE_LIMIT, ending).await.is_err() {
            eprintln!("keating: the offline tutors did not end in time.");
        }
    }
}

/// For the learner: "1.55 GB", "620 MB".
pub fn size_in_words(bytes: u64) -> String {
    let (size, unit) = match bytes as f64 {
        bytes if bytes >= 1e9 => (bytes / 1e9, "GB"),
        bytes if bytes >= 1e6 => (bytes / 1e6, "MB"),
        bytes => (bytes / 1e3, "KB"),
    };
    let decimals = if size >= 100.0 { 0 } else { 2 };
    format!("{size:.decimals$} {unit}")
}
