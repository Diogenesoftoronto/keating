//! A tutor that LiteRT runs. Every answer has a program of its own, which ends with it: whatever goes wrong inside a
//! model, the app goes on.

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use reqwest::Client;
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;

use super::{
    ANSWER_CANCELLED, DAMAGED, Hear, MISSING, OfflineStatus, TOO_LONG,
    activity::Activity,
    catalogue::LiteRtModel,
    files::Files,
    program::{Program, Stopped},
    request::{Attachment, Conversation, LabelRequest, MediaKind, Part, TutorRequest, answer_text, read_scores},
};
use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    vault::write_private,
};

const MAX_ANSWER_BYTES: usize = 1024 * 1024;
const MAX_SCORES_BYTES: usize = 16 * 1024;
const PROBE_LIMIT: Duration = Duration::from_secs(15);
const ANSWER_LIMIT: Duration = Duration::from_secs(600);
const SCORES_LIMIT: Duration = Duration::from_secs(120);

const NO_RUNNER: &str =
    "The bundled offline runtime could not start on this device. Reinstall a supported desktop build.";

/// `keating-offline`, which comes with the app and runs all of these models.
pub struct Runner {
    path: PathBuf,
    environment: Environment,
    /// What it says of itself.
    identity: String,
    works: OnceCell<()>,
}

impl Runner {
    pub fn new(path: PathBuf, environment: Environment, identity: String) -> Self {
        Self { path, environment, identity, works: OnceCell::new() }
    }

    fn program(&self, args: Vec<OsString>, input: String, limit: Duration, max_output: usize) -> Program<'_> {
        Program { path: &self.path, args, input, environment: &self.environment, limit, max_output }
    }

    async fn works(&self) -> bool {
        let probe = async || {
            // An edition for a computer that LiteRT does not know comes without it.
            if !tokio::fs::try_exists(&self.path).await.unwrap_or(false) {
                return Err(());
            }
            let probe = self.program(vec!["--probe".into()], String::new(), PROBE_LIMIT, MAX_SCORES_BYTES);
            let problem = match probe.run(&CancellationToken::new()).await {
                Ok(printed) if printed.trim() == self.identity => return Ok(()),
                Ok(_) => "It is another program than expected.".to_owned(),
                Err(problem) => problem.to_string(),
            };
            eprintln!("keating: the offline runtime cannot be used. {problem}");
            Err(())
        };
        self.works.get_or_try_init(probe).await.is_ok()
    }
}

pub struct LiteRt {
    model: LiteRtModel,
    files: Files,
    /// The copy in an edition that brings the model along.
    bundled: Option<PathBuf>,
    runner: Arc<Runner>,
    pub activity: Arc<Activity>,
}

impl LiteRt {
    pub fn new(
        model: LiteRtModel,
        folder: &Path,
        bundled: Option<PathBuf>,
        runner: Arc<Runner>,
        client: Client,
    ) -> Self {
        let files = Files::new(folder.to_owned(), vec![model.asset.clone()], client);
        Self { model, files, bundled, runner, activity: Arc::default() }
    }

    /// The model's file, and whether it came with the app.
    async fn file(&self) -> Result<Option<(PathBuf, bool)>> {
        let downloaded = self.files.path(&self.model.asset);
        for (path, is_bundled) in [(Some(downloaded), false), (self.bundled.clone(), true)] {
            if let Some(path) = path
                && self.files.has(&path, &self.model.asset).await?
            {
                return Ok(Some((path, is_bundled)));
            }
        }
        Ok(None)
    }

    pub async fn status(&self) -> Result<OfflineStatus> {
        let available = self.runner.works().await;
        let file = self.file().await?;
        let (here, total_bytes) = self.files.sizes().await?;
        let state = self.activity.state();
        let error = state.error.as_ref().map(ToString::to_string);
        Ok(OfflineStatus {
            available,
            installed: file.is_some(),
            downloading: state.is_downloading(),
            bundled: file.as_ref().is_some_and(|(_, is_bundled)| *is_bundled),
            generating: state.is_working(),
            downloaded_bytes: if file.is_some() { total_bytes } else { here },
            total_bytes,
            error: error.or_else(|| (!available).then(|| NO_RUNNER.into())),
        })
    }

    pub async fn download(self: &Arc<Self>) -> Result<()> {
        let this = self.clone();
        self.activity.download(|cancel| async move { this.install(&cancel).await }).await
    }

    async fn install(&self, cancel: &CancellationToken) -> Result<()> {
        if !self.runner.works().await {
            return Err(told(NO_RUNNER));
        }
        if self.file().await?.is_some() { Ok(()) } else { self.files.complete(cancel).await }
    }

    pub async fn remove(&self) -> Result<()> {
        let _removal = self.activity.begin_removal()?;
        self.activity.cancel_download().await;
        self.files.remove().await?;
        self.activity.state().error = None;
        Ok(())
    }

    /// The model's file, or why it cannot be used.
    async fn weights(&self, cancel: &CancellationToken) -> Result<PathBuf> {
        if !self.runner.works().await {
            return Err(told(NO_RUNNER));
        }
        let (path, _) = self.file().await?.ok_or_else(|| told(MISSING))?;
        if !self.files.is_right(&path, &self.model.asset.sha256, cancel).await? {
            self.activity.state().error = Some(told(DAMAGED));
            return Err(told(DAMAGED));
        }
        Ok(path)
    }

    pub async fn answer(&self, request: &TutorRequest, hear: Hear<'_>) -> Result<String> {
        if !request.media().is_empty() && !self.model.multimodal {
            return Err(told("Choose Gemma 4 E4B for offline images and WAV recordings."));
        }
        let busy = self.activity.begin()?;
        let model = self.weights(&busy.cancel).await?;
        // The runner reads attachments from files. They go away together with the folder.
        let folder = tempfile::Builder::new().prefix("keating-offline-media-").tempdir();
        let folder = folder.map_err(|error| Failure::file(&error))?;
        let mut attachments = Vec::new();
        for (index, item) in request.media().iter().enumerate() {
            let path = folder.path().join(format!("{index}.{}", item.extension()));
            write_private(&path, &item.bytes()).map_err(|error| Failure::file(&error))?;
            let path = path.to_string_lossy().into_owned();
            let part = match item.kind {
                MediaKind::Image => Part::Image { path },
                MediaKind::Audio => Part::Audio { path },
            };
            attachments.push(Attachment { turn: item.turn, part });
        }
        let lines = Conversation::read(&request.prompt, &attachments)?.lines();
        let mut args =
            vec![model.into(), request.max_tokens.to_string().into(), request.temperature.to_string().into()];
        if self.model.multimodal {
            args.push("--multimodal".into());
        }
        let printed = self.runner.program(args, lines, ANSWER_LIMIT, MAX_ANSWER_BYTES).run(&busy.cancel).await;
        let printed = printed.map_err(|problem| {
            eprintln!("keating: the offline tutor stopped: {problem}");
            told(match problem {
                Stopped::Cancelled => ANSWER_CANCELLED,
                Stopped::Limit => TOO_LONG,
                Stopped::Code(Some(3), _) => "LiteRT could not initialize the offline model. Check available memory.",
                Stopped::Code(Some(4), _) => "LiteRT could not generate a response. Try a shorter conversation.",
                Stopped::Code(..) | Stopped::Failed(_) => {
                    "The offline tutor stopped before it had an answer. Try again."
                }
            })
        })?;
        let text = answer_text(&printed)?;
        // The runner prints its answer only when it is complete.
        hear(&text);
        Ok(text)
    }

    pub async fn score(&self, request: &LabelRequest) -> Option<Vec<f64>> {
        let busy = self.activity.begin().ok()?;
        let args = vec!["--score-labels".into(), self.weights(&busy.cancel).await.ok()?.into()];
        let program = self.runner.program(args, request.lines(), SCORES_LIMIT, MAX_SCORES_BYTES);
        read_scores(&program.run(&busy.cancel).await.ok()?, request.count)
    }
}
