//! A tutor that LiteRT runs. Every answer has a program of its own, which ends
//! with it: whatever goes wrong inside a model, the app goes on.

use std::{ffi::OsString, path::PathBuf, sync::Arc, time::Duration};

use reqwest::Client;
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;

use super::{
    ANSWER_CANCELLED, OfflineStatus,
    activity::Activity,
    catalogue::{CATALOGUE, LiteRtModel},
    download::{fetch, is_verified, partial, remove_file, size},
    program::{Program, Stopped},
    request::{Attachment, Conversation, LabelRequest, MediaKind, Part, TutorRequest, answer_text, read_scores},
};
use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    vault::{private_folder, write_private},
};

const MAX_ANSWER_BYTES: usize = 1024 * 1024;
const MAX_SCORES_BYTES: usize = 16 * 1024;
const PROBE_LIMIT: Duration = Duration::from_secs(15);
const ANSWER_LIMIT: Duration = Duration::from_secs(600);
const SCORES_LIMIT: Duration = Duration::from_secs(120);

const NO_RUNNER: &str =
    "The bundled offline runtime could not start on this device. Reinstall a supported desktop build.";

pub struct Settings {
    pub model: LiteRtModel,
    /// Where downloads go.
    pub folder: PathBuf,
    /// `keating-offline`, which comes with the app.
    pub runner: PathBuf,
    /// The copy in an edition that brings the model along.
    pub bundled: Option<PathBuf>,
    pub environment: Environment,
    pub client: Client,
}

pub struct LiteRt {
    settings: Settings,
    activity: Arc<Activity>,
    found: OnceCell<Found>,
}

/// What was there when the model was first asked for.
struct Found {
    runner_works: bool,
    is_bundled: bool,
}

impl LiteRt {
    pub fn new(settings: Settings) -> Arc<Self> {
        Arc::new(Self { settings, activity: Arc::default(), found: OnceCell::new() })
    }

    fn path(&self) -> PathBuf {
        self.settings.folder.join(&self.settings.model.asset.file)
    }

    async fn look(&self) -> Result<&Found> {
        self.found
            .get_or_try_init(|| async {
                private_folder(&self.settings.folder).map_err(|error| Failure::file(&error))?;
                let never = CancellationToken::new();
                let probe = self.program(vec!["--probe".into()], String::new(), PROBE_LIMIT, MAX_SCORES_BYTES);
                let runner_works = match probe.run(&never).await {
                    Ok(printed) => printed.trim() == CATALOGUE.runner.identity,
                    Err(problem) => {
                        eprintln!("keating: the offline runtime cannot start: {problem:?}");
                        false
                    }
                };
                let asset = &self.settings.model.asset;
                let is_downloaded = is_verified(&self.path(), asset, &never).await?;
                let is_bundled = match &self.settings.bundled {
                    Some(copy) if !is_downloaded => is_verified(copy, asset, &never).await?,
                    _ => false,
                };
                let mut state = self.activity.state();
                state.installed = is_downloaded || is_bundled;
                state.error = (!runner_works).then(|| told(NO_RUNNER));
                Ok(Found { runner_works, is_bundled })
            })
            .await
    }

    fn program(&self, args: Vec<OsString>, input: String, limit: Duration, max_output: usize) -> Program<'_> {
        let Settings { runner, environment, .. } = &self.settings;
        Program { path: runner, args, input, environment, limit, max_output }
    }

    pub async fn status(&self) -> Result<OfflineStatus> {
        let found = self.look().await?;
        let unfinished = size(&partial(&self.path())).await?;
        let total = self.settings.model.asset.bytes;
        let state = self.activity.state();
        Ok(OfflineStatus {
            available: found.runner_works,
            installed: state.installed,
            downloading: state.is_downloading(),
            bundled: found.is_bundled,
            generating: state.is_answering(),
            downloaded_bytes: if state.installed { total } else { unfinished },
            total_bytes: total,
            error: state.error.as_ref().map(ToString::to_string),
        })
    }

    pub async fn download(self: &Arc<Self>) -> Result<()> {
        let this = self.clone();
        self.activity.download(|cancel| async move { this.install(&cancel).await }).await
    }

    async fn install(&self, cancel: &CancellationToken) -> Result<()> {
        if !self.look().await?.runner_works {
            return Err(told(NO_RUNNER));
        }
        if self.activity.state().installed {
            return Ok(());
        }
        fetch(&self.settings.client, &self.settings.model.asset, &self.path(), cancel).await?;
        self.activity.state().installed = true;
        Ok(())
    }

    pub async fn cancel_download(&self) {
        self.activity.cancel_download().await;
    }

    pub async fn remove(&self) -> Result<()> {
        let _removal = self.activity.begin_removal()?;
        if self.look().await?.is_bundled {
            return Err(told(
                "This model is bundled with the offline edition. Install the standard edition to reclaim its storage.",
            ));
        }
        self.activity.cancel_download().await;
        remove_file(&self.path()).await?;
        remove_file(&partial(&self.path())).await?;
        let mut state = self.activity.state();
        state.installed = false;
        state.error = None;
        Ok(())
    }

    /// The model's file, or why it cannot be used.
    async fn weights(&self) -> Result<PathBuf> {
        let found = self.look().await?;
        if !found.runner_works {
            return Err(told(NO_RUNNER));
        }
        if !self.activity.state().installed {
            return Err(told("Download the offline tutor in Settings before sending a message."));
        }
        Ok(self.settings.bundled.clone().filter(|_| found.is_bundled).unwrap_or_else(|| self.path()))
    }

    pub async fn answer(&self, request: &TutorRequest) -> Result<String> {
        if !request.media().is_empty() && !self.settings.model.multimodal {
            return Err(told("Choose Gemma 4 E4B for offline images and WAV recordings."));
        }
        let busy = self.activity.begin(None).ok_or_else(|| told("Offline tutor is busy or stopping."))?;
        let model = self.weights().await?;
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
        let mut args = vec![model.into(), request.max_tokens.to_string().into(), request.temperature.to_string().into()];
        if self.settings.model.multimodal {
            args.push("--multimodal".into());
        }
        let printed = self.program(args, lines, ANSWER_LIMIT, MAX_ANSWER_BYTES).run(&busy.cancel).await;
        answer_text(&printed.map_err(|problem| {
            // What the runner says can name files of the learner, so it goes to the log only.
            eprintln!("keating: the offline tutor stopped: {problem:?}");
            told(match problem {
                Stopped::Cancelled => ANSWER_CANCELLED,
                Stopped::Limit => "Offline tutor exceeded its time or response limit.",
                Stopped::Code(Some(3), _) => "LiteRT could not initialize the offline model. Check available memory.",
                Stopped::Code(Some(4), _) => "LiteRT could not generate a response. Try a shorter conversation.",
                Stopped::Code(..) | Stopped::Failed(_) => "The offline tutor stopped before it had an answer. Try again.",
            })
        })?)
    }

    pub async fn cancel_answer(&self) {
        self.activity.cancel(None).await;
    }

    /// The judge's opinion. Whatever goes wrong means that it has none.
    pub async fn score(&self, request: &LabelRequest) -> Option<Vec<f64>> {
        let busy = self.activity.begin(Some(&request.id))?;
        let args = vec!["--score-labels".into(), self.weights().await.ok()?.into()];
        let program = self.program(args, request.lines(), SCORES_LIMIT, MAX_SCORES_BYTES);
        read_scores(&program.run(&busy.cancel).await.ok()?, request.count)
    }

    pub async fn cancel_scoring(&self, id: &str) {
        self.activity.cancel(Some(id)).await;
    }

    pub async fn stop(&self) {
        self.activity.close().await;
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::{fs, path::Path};

    use serde_json::json;
    use sha2::{Digest, Sha256};

    use super::*;
    use crate::{
        environment,
        offline::{catalogue::Asset, download::local_client},
        random::to_hex,
    };

    const PROBE: &str = r#"[ "$1" = --probe ] && { echo keating-litert-0.16.0; exit; }"#;

    struct Fixture {
        folder: tempfile::TempDir,
        model: Arc<LiteRt>,
    }

    fn write_program(path: &Path, script: &str) {
        fs::write(path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    }

    /// A model whose runner is a shell script. `installed` puts its file in place.
    fn fixture(script: &str, multimodal: bool, installed: bool) -> Fixture {
        let folder = tempfile::tempdir().unwrap();
        let runner = folder.path().join("runner");
        write_program(&runner, &format!("{PROBE}\n{script}"));
        let models = folder.path().join("models");
        fs::create_dir(&models).unwrap();
        if installed {
            fs::write(models.join("weights"), "weights").unwrap();
        }
        let mut environment = environment::own();
        environment.insert("SECRET".into(), "secret".into());
        let asset = Asset {
            file: "weights".into(),
            url: "http://127.0.0.1:1/".into(),
            bytes: 7,
            sha256: to_hex(&Sha256::digest("weights")),
        };
        let model = LiteRt::new(Settings {
            model: LiteRtModel { asset, multimodal },
            folder: models,
            runner,
            bundled: None,
            environment: environment::inherited(&environment),
            client: local_client().unwrap(),
        });
        Fixture { folder, model }
    }

    fn question(more: serde_json::Value) -> TutorRequest {
        let mut request = json!({ "prompt": "Why?" });
        request.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        TutorRequest::read(&request).unwrap()
    }

    #[tokio::test]
    async fn gives_the_runner_the_question_and_its_attachments() {
        let script = r#"
            dir=$(dirname "$0"); printf '%s|' "$@" > "$dir/args"; cat > "$dir/input"
            path=$(sed -n '3s/.*"path":"\([^"]*\)".*/\1/p' "$dir/input"); cp "$path" "$dir/image"; echo "$path" > "$dir/path"
            env > "$dir/env"
            printf '{"content":"Because."}'"#;
        let fixture = fixture(script, true, true);
        let media = json!([{ "turn": 0, "type": "image", "data": "aGk=", "mimeType": "image/png" }]);
        let request = question(json!({ "media": media, "maxTokens": 9, "temperature": 0 }));
        assert_eq!(fixture.model.answer(&request).await, Ok("Because.".into()));
        let read = |name: &str| fs::read_to_string(fixture.folder.path().join(name)).unwrap();
        let weights = fixture.folder.path().join("models/weights");
        assert_eq!(read("args"), format!("{}|9|0|--multimodal|", weights.display()));
        assert!(read("input").starts_with("null\n[]\n{\"role\":\"user\""), "{}", read("input"));
        assert_eq!(read("image"), "hi");
        assert!(!Path::new(read("path").trim()).exists(), "attachments are removed after the answer");
        assert!(!read("env").contains("SECRET"));
        let status = fixture.model.status().await.unwrap();
        assert!(status.available && status.installed && !status.generating);
        assert_eq!((status.downloaded_bytes, status.total_bytes, status.error), (7, 7, None));
    }

    #[tokio::test]
    async fn says_what_went_wrong_without_naming_files() {
        for (script, sentence) in [
            ("exit 3", "Check available memory."),
            ("exit 4", "Try a shorter conversation."),
            ("echo /home/learner/secret >&2; exit 1", "stopped before it had an answer"),
            ("kill -9 $$", "stopped before it had an answer"),
            ("printf nonsense", "cannot read"),
            ("head -c 1100000 /dev/zero", "exceeded its time or response limit"),
        ] {
            let refusal = fixture(script, false, true).model.answer(&question(json!({}))).await.unwrap_err().to_string();
            assert!(refusal.contains(sentence) && !refusal.contains("learner"), "{script}: {refusal}");
        }
        let missing = fixture("", false, false);
        let refusal = missing.model.answer(&question(json!({}))).await.unwrap_err().to_string();
        assert!(refusal.starts_with("Download the offline tutor"), "{refusal}");
        let media = json!([{ "turn": 0, "type": "image", "data": "aGk=", "mimeType": "image/png" }]);
        let refusal = missing.model.answer(&question(json!({ "media": media }))).await.unwrap_err().to_string();
        assert!(refusal.starts_with("Choose Gemma"), "{refusal}");
    }

    #[tokio::test]
    async fn an_answer_can_be_cancelled_and_nothing_goes_on() {
        let fixture = fixture(r#"sleep 30 & echo $! > "$(dirname "$0")/pid"; wait"#, false, true);
        let request = question(json!({}));
        let cancel = async {
            let pid = fixture.folder.path().join("pid");
            while fs::read_to_string(&pid).is_ok_and(|pid| pid.ends_with('\n')).then_some(()).is_none() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert!(fixture.model.status().await.unwrap().generating);
            assert!(fixture.model.answer(&request).await.is_err(), "one answer at a time");
            assert!(fixture.model.remove().await.is_err());
            fixture.model.cancel_answer().await;
        };
        let (answer, ()) = tokio::join!(fixture.model.answer(&request), cancel);
        assert_eq!(answer, Err(told(ANSWER_CANCELLED)));
        #[cfg(target_os = "linux")]
        {
            let pid = fs::read_to_string(fixture.folder.path().join("pid")).unwrap();
            tokio::time::sleep(Duration::from_millis(200)).await;
            let state = fs::read_to_string(format!("/proc/{}/stat", pid.trim())).unwrap_or_default();
            assert!(state.is_empty() || state.contains(") Z "), "{state}");
        }
    }

    #[tokio::test]
    async fn the_judge_abstains_when_anything_is_wrong() {
        let request = json!({ "requestId": "a", "modelId": CATALOGUE.judges[0], "prompt": "0 or 1?", "labelCount": 2 });
        let request = LabelRequest::read(&request).unwrap();
        let print = |text: &str| format!(r#"[ "$1" = --score-labels ] || exit 9; cat > /dev/null; printf '%s' '{text}'"#);
        assert_eq!(fixture(&print("[9,2]"), false, true).model.score(&request).await, Some(vec![9.0, 2.0]));
        for script in [print("[1]"), print("{}"), format!("{}; exit 1", print("[9,2]")), "sleep 30".into()] {
            let fixture = fixture(&script, false, true);
            let stop = async {
                if script.starts_with("sleep") {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    fixture.model.cancel_scoring("a").await;
                }
            };
            assert_eq!(tokio::join!(fixture.model.score(&request), stop).0, None, "{script}");
        }
        assert_eq!(fixture(&print("[9,2]"), false, false).model.score(&request).await, None);
    }

    #[tokio::test]
    async fn without_a_runner_nothing_is_downloaded() {
        let fixture = fixture("", false, false);
        write_program(&fixture.folder.path().join("runner"), "echo something else");
        let status = fixture.model.status().await.unwrap();
        assert!(!status.available && !status.installed);
        assert_eq!(status.error.as_deref(), Some(NO_RUNNER));
        assert_eq!(fixture.model.download().await, Err(told(NO_RUNNER)));
    }

    #[tokio::test]
    async fn removes_its_files() {
        let fixture = fixture("", false, true);
        let models = fixture.folder.path().join("models");
        fs::write(models.join("weights.partial"), "w").unwrap();
        fixture.model.remove().await.unwrap();
        assert_eq!(fs::read_dir(&models).unwrap().count(), 0);
        assert!(!fixture.model.status().await.unwrap().installed);
    }
}
