//! The tutors and judges that run on this computer. Only one works at a time:
//! two large models together would not fit into the memory of most computers.

use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{
    environment::{self, Environment},
    failure::{Result, told},
};

mod activity;
mod bonsai;
pub mod catalogue;
mod download;
mod litert;
mod memory;
mod program;
pub mod request;

use bonsai::Bonsai;
use catalogue::CATALOGUE;
use litert::LiteRt;
use request::{LabelRequest, TutorRequest};

/// The page's sentence for a failure that it must not see.
pub const FAILED: &str = "The offline tutor could not complete the request.";
const ANSWER_CANCELLED: &str = "Offline generation cancelled.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineStatus {
    /// The model could run on this computer.
    pub available: bool,
    pub installed: bool,
    pub downloading: bool,
    /// It came with the app and cannot be removed.
    pub bundled: bool,
    pub generating: bool,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Julia, the judge that runs in the host process.
pub trait Julia: Send + Sync {
    /// `operation` is the part after `julia.` in the contract.
    fn call(&self, operation: &'static str, params: Value) -> impl Future<Output = Result<Value>> + Send;
}

pub struct Settings {
    /// Where downloads go: `offline-tutor` in the data folder.
    pub folder: PathBuf,
    /// The program `keating-offline`.
    pub runner: PathBuf,
    /// The first tutor, in an edition that brings it along.
    pub bundled: Option<PathBuf>,
    /// The app's own environment. The tutors get only the listed part.
    pub environment: Environment,
}

pub struct OfflineModels<J> {
    mini: Arc<LiteRt>,
    gemma: Arc<LiteRt>,
    bonsai: Arc<Bonsai>,
    julia: J,
    busy: AtomicBool,
}

enum Model<'a> {
    LiteRt(&'a Arc<LiteRt>),
    Bonsai(&'a Arc<Bonsai>),
    Julia,
}

/// Holds the computer for one model.
struct Turn<'a>(&'a AtomicBool);

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl<J: Julia> OfflineModels<J> {
    pub fn new(settings: Settings, julia: J) -> Result<Self> {
        let environment = environment::inherited(&settings.environment);
        let (client, local) = (download::client()?, download::local_client()?);
        let lite_rt = |id: &str, bundled| {
            LiteRt::new(litert::Settings {
                model: CATALOGUE.lite_rt[id].clone(),
                folder: settings.folder.clone(),
                runner: settings.runner.clone(),
                bundled,
                environment: environment.clone(),
                client: client.clone(),
            })
        };
        Ok(Self {
            mini: lite_rt(&CATALOGUE.tutors[0], settings.bundled.clone()),
            gemma: lite_rt(&CATALOGUE.tutors[1], None),
            bonsai: Bonsai::new(bonsai::Settings {
                files: CATALOGUE.bonsai.clone(),
                folder: settings.folder.join("bonsai-2-27b"),
                environment: environment.clone(),
                client: client.clone(),
                local,
                memory: memory::total(),
            }),
            julia,
            busy: AtomicBool::new(false),
        })
    }

    /// Does what the page asks of `keatingOffline`.
    pub async fn call(&self, method: &str, params: &Map<String, Value>) -> Result<Value> {
        let done = |outcome: Result<()>| outcome.map(|()| Value::Null);
        let request = || params.get("request").unwrap_or(&Value::Null);
        // Like the first version of the app, which had one model and no names.
        let model = || self.model(params.get("modelId").and_then(Value::as_str));
        match method {
            "status" => match model()? {
                Model::LiteRt(model) => Ok(json!(model.status().await?)),
                Model::Bonsai(model) => Ok(json!(model.status().await?)),
                Model::Julia => self.julia.call("status", json!({})).await,
            },
            "download" => match model()? {
                Model::LiteRt(model) => done(model.download().await),
                Model::Bonsai(model) => done(model.download().await),
                Model::Julia => self.julia.call("download", json!({})).await,
            },
            "cancelDownload" => {
                match model()? {
                    Model::LiteRt(model) => model.cancel_download().await,
                    Model::Bonsai(model) => model.cancel_download().await,
                    Model::Julia => drop(self.julia.call("cancelDownload", json!({})).await?),
                }
                Ok(Value::Null)
            }
            "remove" => match model()? {
                Model::LiteRt(model) => done(model.remove().await),
                Model::Bonsai(model) => done(model.remove().await),
                Model::Julia => self.julia.call("remove", json!({})).await,
            },
            "generate" => self.generate(request()).await.map(Value::from),
            "cancelGeneration" => {
                tokio::join!(self.mini.cancel_answer(), self.gemma.cancel_answer(), self.bonsai.cancel_answer());
                Ok(Value::Null)
            }
            "scoreLabels" => self.score(request()).await,
            "cancelScoring" => {
                let id = params.get("requestId").and_then(Value::as_str).unwrap_or_default();
                let (julia, ()) = tokio::join!(
                    self.julia.call("cancelScoring", json!({ "requestId": id })),
                    self.mini.cancel_scoring(id)
                );
                julia.map(|_| Value::Null)
            }
            "unloadJudgement" => self.julia.call("unload", json!({})).await,
            _ => Err(told("Unknown offline tutor operation.")),
        }
    }

    fn model(&self, id: Option<&str>) -> Result<Model<'_>> {
        match id.unwrap_or(&CATALOGUE.tutors[0]) {
            id if id == CATALOGUE.tutors[0] => Ok(Model::LiteRt(&self.mini)),
            id if id == CATALOGUE.tutors[1] => Ok(Model::LiteRt(&self.gemma)),
            id if id == CATALOGUE.bonsai.id => Ok(Model::Bonsai(&self.bonsai)),
            id if id == CATALOGUE.julia.id => Ok(Model::Julia),
            _ => Err(told("Unknown offline model.")),
        }
    }

    fn take_turn(&self) -> Option<Turn<'_>> {
        (!self.busy.swap(true, Ordering::SeqCst)).then(|| Turn(&self.busy))
    }

    async fn generate(&self, request: &Value) -> Result<String> {
        let mut fields = request.as_object().cloned().ok_or_else(|| told("Invalid offline tutor request."))?;
        let model = fields.shift_remove("modelId");
        let model = match &model {
            None => self.model(None)?,
            Some(Value::String(id)) => self.model(Some(id))?,
            Some(_) => return Err(told("Unknown offline model.")),
        };
        let _turn = self.take_turn().ok_or_else(|| told("Offline tutor is busy."))?;
        let request = TutorRequest::read(&Value::Object(fields));
        match model {
            Model::Julia => Err(told("Julia answers typed decisions; choose a tutor model for chat.")),
            Model::LiteRt(model) => {
                let request = request?;
                self.bonsai.unload().await;
                self.unload_julia().await;
                model.answer(&request).await
            }
            Model::Bonsai(model) => {
                let request = request?;
                self.unload_julia().await;
                model.answer(&request).await
            }
        }
    }

    /// A tutor can answer without the host process, so a failure there does not stop it.
    async fn unload_julia(&self) {
        if let Err(problem) = self.julia.call("unload", json!({})).await {
            eprintln!("keating: Julia could not be unloaded: {problem}");
        }
    }

    /// Null means that the judge has no opinion.
    async fn score(&self, request: &Value) -> Result<Value> {
        let Some(_turn) = self.take_turn() else { return Ok(Value::Null) };
        if request.get("modelId").and_then(Value::as_str) == Some(&CATALOGUE.julia.id) {
            self.bonsai.unload().await;
            return self.julia.call("scoreLabels", json!({ "request": request })).await;
        }
        let request = LabelRequest::read(request)?;
        self.bonsai.unload().await;
        self.unload_julia().await;
        let scores = self.mini.score(&request).await;
        Ok(scores.map_or(Value::Null, |scores| {
            json!({ "modelId": request.model, "negativeLogLikelihoods": scores })
        }))
    }

    /// Ends every download and every program. Julia ends with the host process.
    pub async fn stop(&self) {
        tokio::join!(self.mini.stop(), self.gemma.stop(), self.bonsai.stop());
    }
}
