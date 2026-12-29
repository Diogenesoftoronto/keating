//! Bonsai, the largest tutor. It needs the server that its makers publish, which
//! is downloaded, checked and started here. It listens on this computer only,
//! with a password that changes with every start of the app.

use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use reqwest::{Client, header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    process::{Child, Command},
    sync::OnceCell,
    task::JoinHandle,
    time::{Instant, timeout},
};
use tokio_util::sync::CancellationToken;

use super::{
    ANSWER_CANCELLED, OfflineStatus,
    activity::Activity,
    catalogue::{Asset, BonsaiFiles},
    download::{fetch, hash, is_verified, partial, remove_file, remove_folder, size},
    program::{Program, last_words},
    request::{Attachment, Conversation, MediaKind, Part, TutorRequest},
};
use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    json::units,
    random,
    tree::{self, Tree},
    vault::{private_folder, write_private},
};

const ALIAS: &str = "bonsai-2-27b";
const MAX_TOKENS: u64 = 512;
const MAX_ANSWER_UNITS: usize = 64 * 1024;
const MAX_EVENT_BYTES: usize = 128 * 1024;
const LOADING_LIMIT: Duration = Duration::from_secs(180);
const ANSWER_LIMIT: Duration = Duration::from_secs(600);
const UNPACK_LIMIT: Duration = Duration::from_secs(300);
const VERSION_LIMIT: Duration = Duration::from_secs(15);
/// How long the server gets to end by itself.
const GOODBYE_LIMIT: Duration = Duration::from_secs(5);
const DEFAULT_SYSTEM: &str = "You are a helpful teaching assistant.";

pub struct Settings {
    pub files: BonsaiFiles,
    pub folder: PathBuf,
    pub environment: Environment,
    /// For the downloads.
    pub client: Client,
    /// For the server on this computer.
    pub local: Client,
    /// The memory of this computer.
    pub memory: u64,
}

pub struct Bonsai {
    settings: Settings,
    /// The server for this system and processor.
    runtime: Option<Asset>,
    password: String,
    activity: Arc<Activity>,
    looked: OnceCell<()>,
    executable: Mutex<Option<PathBuf>>,
    server: tokio::sync::Mutex<Option<Server>>,
}

struct Server {
    child: Child,
    tree: Tree,
    complaints: JoinHandle<String>,
}

/// Written after everything is in place, in the format of the Electron app.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Installation {
    runtime: String,
    /// The SHA-256 of the archive.
    asset: String,
    executable: String,
    executable_hash: String,
}

/// As in the list of models: the names that Node has for them.
fn target() -> String {
    let system = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        system => system,
    };
    let processor = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        processor => processor,
    };
    let kind = if (system, processor) == ("darwin", "arm64") { "metal" } else { "cpu" };
    format!("{system}:{processor}:{kind}")
}

impl Bonsai {
    pub fn new(settings: Settings) -> Arc<Self> {
        Arc::new(Self {
            runtime: settings.files.runtimes.get(&target()).cloned(),
            password: random::hex::<32>(),
            activity: Arc::default(),
            looked: OnceCell::new(),
            executable: Mutex::default(),
            server: tokio::sync::Mutex::default(),
            settings,
        })
    }

    fn path(&self, name: &str) -> PathBuf {
        self.settings.folder.join(name)
    }

    fn assets(&self) -> impl Iterator<Item = &Asset> {
        self.runtime.iter().chain([&self.settings.files.model, &self.settings.files.projector])
    }

    /// The archive with the server, or why Bonsai cannot run here.
    fn supported(&self) -> Result<&Asset> {
        let runtime = self.runtime.as_ref();
        let runtime =
            runtime.ok_or_else(|| told("No verified Bonsai runtime is available for this desktop architecture."))?;
        if self.settings.memory < self.settings.files.minimum_memory_bytes {
            return Err(told(
                "Keating enables Bonsai 27B on desktops with at least 12 GB of RAM. Choose a smaller offline model.",
            ));
        }
        Ok(runtime)
    }

    fn executable(&self) -> Option<PathBuf> {
        self.executable.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn set_executable(&self, path: Option<PathBuf>) {
        self.activity.state().installed = path.is_some();
        *self.executable.lock().unwrap_or_else(PoisonError::into_inner) = path;
    }

    async fn look(&self) -> Result<()> {
        let look = || async {
            private_folder(&self.settings.folder).map_err(|error| Failure::file(&error))?;
            let found = match self.supported() {
                Ok(runtime) => self.find_installation(runtime).await,
                Err(refusal) => Err(refusal),
            };
            match found {
                Ok(executable) => self.set_executable(executable),
                Err(refusal) => self.activity.state().error = Some(refusal),
            }
            Ok(())
        };
        self.looked.get_or_try_init(look).await.map(drop)
    }

    async fn find_installation(&self, runtime: &Asset) -> Result<Option<PathBuf>> {
        let damaged = || told("The Bonsai installation could not be verified. Download it again.");
        let marker = match tokio::fs::read(self.path("installation.json")).await {
            Ok(marker) => serde_json::from_slice::<Installation>(&marker).map_err(|_| damaged())?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(damaged()),
        };
        let Some(executable) = find_server(self.path("runtime")).await? else { return Ok(None) };
        let never = CancellationToken::new();
        let found = self.installation(runtime, &executable, hash(&executable, &never).await?);
        let Asset { file: model, .. } = &self.settings.files.model;
        let Asset { file: projector, .. } = &self.settings.files.projector;
        let is_whole = marker == found
            && is_verified(&self.path(model), &self.settings.files.model, &never).await?
            && is_verified(&self.path(projector), &self.settings.files.projector, &never).await?;
        Ok(is_whole.then_some(executable))
    }

    fn installation(&self, runtime: &Asset, executable: &Path, executable_hash: String) -> Installation {
        Installation {
            runtime: self.settings.files.runtime.clone(),
            asset: runtime.sha256.clone(),
            executable: executable.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            executable_hash,
        }
    }

    pub async fn status(&self) -> Result<OfflineStatus> {
        self.look().await?;
        let (mut downloaded_bytes, mut total_bytes) = (0, 0);
        for asset in self.assets() {
            let path = self.path(&asset.file);
            let have = match size(&path).await? {
                0 => size(&partial(&path)).await?,
                have => have,
            };
            downloaded_bytes += have.min(asset.bytes);
            total_bytes += asset.bytes;
        }
        let state = self.activity.state();
        Ok(OfflineStatus {
            available: self.supported().is_ok(),
            installed: state.installed,
            downloading: state.is_downloading(),
            bundled: false,
            generating: state.is_answering(),
            downloaded_bytes,
            total_bytes,
            error: state.error.as_ref().map(ToString::to_string),
        })
    }

    pub async fn download(self: &Arc<Self>) -> Result<()> {
        let this = self.clone();
        self.activity.download(|cancel| async move { this.install(&cancel).await }).await
    }

    async fn install(&self, cancel: &CancellationToken) -> Result<()> {
        self.look().await?;
        let runtime = self.supported()?;
        if self.activity.state().installed {
            return Ok(());
        }
        for asset in self.assets() {
            let path = self.path(&asset.file);
            if !is_verified(&path, asset, cancel).await? {
                fetch(&self.settings.client, asset, &path, cancel).await?;
            }
        }
        // The old server stays in place until the new one has shown that it runs here.
        let (staging, place) = (self.path("runtime.partial"), self.path("runtime"));
        remove_folder(&staging).await?;
        private_folder(&staging).map_err(|error| Failure::file(&error))?;
        self.unpack(&self.path(&runtime.file), &staging, cancel).await?;
        let executable = find_server(staging.clone()).await?;
        let executable = executable.ok_or_else(|| told("The Bonsai download holds no server. Download it again."))?;
        let marker = self.installation(runtime, &executable, hash(&executable, cancel).await?);
        let environment = self.environment_of(&executable);
        let version = Program {
            path: &executable,
            args: vec!["--version".into()],
            input: String::new(),
            environment: &environment,
            limit: VERSION_LIMIT,
            max_output: MAX_EVENT_BYTES,
        };
        version.run(cancel).await.map_err(|problem| {
            eprintln!("keating: the server of Bonsai does not run: {problem:?}");
            told("The Bonsai runtime does not run on this computer. Choose a smaller offline model.")
        })?;
        remove_file(&self.path("installation.json")).await?;
        remove_folder(&place).await?;
        tokio::fs::rename(&staging, &place).await.map_err(|error| Failure::file(&error))?;
        let marker = serde_json::to_vec(&marker).expect("the installation is JSON");
        write_private(&self.path("installation.json"), &marker).map_err(|error| Failure::file(&error))?;
        self.set_executable(find_server(place).await?);
        Ok(())
    }

    /// The archive was checked before, and `tar` comes with all three systems. On Windows it reads zip files too.
    async fn unpack(&self, archive: &Path, folder: &Path, cancel: &CancellationToken) -> Result<()> {
        let args: [&std::ffi::OsStr; 4] = ["-xf".as_ref(), archive.as_ref(), "-C".as_ref(), folder.as_ref()];
        let program = Program {
            path: Path::new("tar"),
            args: args.map(OsString::from).into(),
            input: String::new(),
            environment: &self.settings.environment,
            limit: UNPACK_LIMIT,
            max_output: MAX_EVENT_BYTES,
        };
        program.run(cancel).await.map(drop).map_err(|problem| {
            eprintln!("keating: the server of Bonsai cannot be unpacked: {problem:?}");
            told("The Bonsai runtime could not be unpacked. Check that there is enough space and try again.")
        })
    }

    /// The server finds its libraries beside itself.
    fn environment_of(&self, executable: &Path) -> Environment {
        let mut environment = self.settings.environment.clone();
        let mut folders = executable.parent().unwrap_or(Path::new("")).as_os_str().to_owned();
        if let Some(inherited) = std::env::var_os("LD_LIBRARY_PATH").filter(|folders| !folders.is_empty()) {
            folders.push(":");
            folders.push(inherited);
        }
        environment.insert("LD_LIBRARY_PATH".into(), folders);
        environment
    }

    pub async fn cancel_download(&self) {
        self.activity.cancel_download().await;
    }

    pub async fn remove(&self) -> Result<()> {
        let _removal = self.activity.begin_removal()?;
        self.activity.cancel_download().await;
        self.unload().await;
        for asset in self.assets() {
            let path = self.path(&asset.file);
            remove_file(&path).await?;
            remove_file(&partial(&path)).await?;
        }
        for name in ["runtime", "runtime.partial"] {
            remove_folder(&self.path(name)).await?;
        }
        remove_file(&self.path("installation.json")).await?;
        self.set_executable(None);
        self.activity.state().error = self.supported().err();
        Ok(())
    }

    pub async fn answer(&self, request: &TutorRequest) -> Result<String> {
        if request.media().iter().any(|item| item.kind != MediaKind::Image) {
            return Err(told("Bonsai accepts text and images. Choose Gemma for WAV recordings."));
        }
        let busy = self.activity.begin(None).ok_or_else(|| told("Bonsai is busy or stopping."))?;
        let answer = async {
            self.start().await?;
            let limit = told("Offline tutor exceeded its time or response limit.");
            timeout(ANSWER_LIMIT, self.ask(request)).await.unwrap_or(Err(limit))
        };
        // Cancelling drops what was begun. The server stops writing when nobody
        // reads, and a server that is still loading ends.
        tokio::select! {
            () = busy.cancel.cancelled() => Err(told(ANSWER_CANCELLED)),
            answer = answer => answer,
        }
    }

    /// Starts the server unless it runs. Another program on its port is never taken for it.
    async fn start(&self) -> Result<()> {
        self.look().await?;
        self.supported()?;
        let executable = self.executable();
        let executable = executable.ok_or_else(|| told("Download Bonsai in Settings before sending a message."))?;
        let mut place = self.server.lock().await;
        if let Some(server) = place.as_mut()
            && matches!(server.child.try_wait(), Ok(None))
        {
            return Ok(());
        }
        let failed = |cause: String| {
            eprintln!("keating: Bonsai cannot start: {cause}");
            told("Bonsai could not start. Check the available memory, or choose a smaller offline model.")
        };
        // Dropping an unfinished start ends the server: it is only kept once it answers.
        let mut server = self.launch(&executable).map_err(|error| failed(error.to_string()))?;
        let deadline = Instant::now() + LOADING_LIMIT;
        while !self.answers().await {
            if !matches!(server.child.try_wait(), Ok(None)) {
                server.tree.kill();
                return Err(failed((&mut server.complaints).await.unwrap_or_default()));
            }
            if Instant::now() > deadline {
                server.tree.kill();
                return Err(told("Bonsai did not finish loading within three minutes. Try a smaller offline model."));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        // It may have ended while something else answered.
        if !matches!(server.child.try_wait(), Ok(None)) {
            return Err(failed((&mut server.complaints).await.unwrap_or_default()));
        }
        *place = Some(server);
        Ok(())
    }

    fn launch(&self, executable: &Path) -> io::Result<Server> {
        let (model, projector) = (&self.settings.files.model.file, &self.settings.files.projector.file);
        let endpoint = url::Url::parse(&self.settings.files.endpoint).map_err(io::Error::other)?;
        let layers_on_gpu = if target().ends_with(":metal") { "99" } else { "0" };
        let mut command = Command::new(executable);
        command.arg("-m").arg(self.path(model)).arg("--mmproj").arg(self.path(projector));
        command.args(["--no-mmproj-offload", "--image-min-tokens", "64", "--image-max-tokens", "256"]);
        command.args(["--host", "127.0.0.1", "--port", &endpoint.port().unwrap_or(8433).to_string()]);
        command.args(["--alias", ALIAS, "--offline", "--no-agent", "--no-webui", "--no-webui-mcp-proxy", "--jinja"]);
        command.args(["-ngl", layers_on_gpu, "-fa", "on", "-c", "8192", "--parallel", "1", "--batch-size", "256"]);
        command.args(["--n-predict", "512", "--reasoning", "off", "--reasoning-budget", "0"]);
        command.args(["--reasoning-format", "deepseek", "--chat-template-kwargs", r#"{"enable_thinking":false}"#]);
        command.args(["--temp", "0.7", "--top-p", "0.8", "--top-k", "20", "--min-p", "0", "--presence-penalty", "1.5"]);
        command
            .env_clear()
            .envs(self.environment_of(executable))
            // Arguments are visible to every user of this computer; the environment is not.
            .env("LLAMA_API_KEY", &self.password)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let (mut child, tree) = tree::spawn(&mut command)?;
        let complaints = child.stderr.take().ok_or_else(|| io::Error::other("The server has no pipe."))?;
        Ok(Server { child, tree, complaints: tokio::spawn(last_words(complaints)) })
    }

    /// Whether the server has loaded the model.
    async fn answers(&self) -> bool {
        let request = self.settings.local.get(format!("{}/models", self.settings.files.endpoint));
        let answer = async {
            let answer = request.bearer_auth(&self.password).send().await?.error_for_status()?;
            answer.bytes().await
        };
        let Ok(Ok(answer)) = timeout(Duration::from_secs(1), answer).await else { return false };
        let models = serde_json::from_slice::<Value>(&answer).unwrap_or_default();
        models["data"].as_array().is_some_and(|models| models.iter().any(|model| model["id"] == ALIAS))
    }

    async fn ask(&self, request: &TutorRequest) -> Result<String> {
        let failed = |cause: String| {
            eprintln!("keating: Bonsai gave no answer: {cause}");
            told("Bonsai stopped before it had an answer. Try a shorter conversation.")
        };
        let endpoint = format!("{}/chat/completions", self.settings.files.endpoint);
        let body = self.body(request)?;
        let answer = self.settings.local.post(endpoint).bearer_auth(&self.password);
        let answer = answer.header(header::CONTENT_TYPE, "application/json").body(body).send();
        let mut answer = answer.await.map_err(|error| failed(error.to_string()))?;
        if !answer.status().is_success() {
            return Err(told(format!("Bonsai inference failed (HTTP {}).", answer.status().as_u16())));
        }
        let mut text = String::new();
        let mut waiting = Vec::new();
        while let Some(part) = answer.chunk().await.map_err(|error| failed(error.to_string()))? {
            waiting.extend_from_slice(&part);
            while let Some(end) = waiting.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = waiting.drain(..=end).collect();
                let Some(event) = line.strip_prefix(b"data:").map(<[u8]>::trim_ascii) else { continue };
                if event == b"[DONE]" {
                    continue;
                }
                let event: Value = serde_json::from_slice(event).map_err(|error| failed(error.to_string()))?;
                if !event["error"].is_null() {
                    return Err(failed(event["error"].to_string()));
                }
                text.push_str(event["choices"][0]["delta"]["content"].as_str().unwrap_or_default());
            }
            if waiting.len() > MAX_EVENT_BYTES || units(&text) > MAX_ANSWER_UNITS {
                return Err(told("Bonsai exceeded its response limit."));
            }
        }
        if crate::json::is_blank(&text) {
            return Err(told("Bonsai returned no answer. Try a shorter prompt."));
        }
        Ok(text)
    }

    /// The question in the form of a chat server. Pictures travel inside it.
    fn body(&self, request: &TutorRequest) -> Result<String> {
        let pictures = request.media().iter().map(|item| Attachment {
            turn: item.turn,
            part: Part::Image { path: format!("data:{};base64,{}", item.mime_type, item.data) },
        });
        let conversation = Conversation::read(&request.prompt, &pictures.collect::<Vec<_>>())?;
        let system = conversation.system.as_deref().unwrap_or(DEFAULT_SYSTEM);
        let system = format!(
            "{system}\nAnswer directly and concisely. Fit the complete answer within 512 output tokens; do not include hidden reasoning."
        );
        let turns = conversation.turns.iter().map(|turn| {
            let content = turn.content.iter().map(|part| match part {
                Part::Text { text } => json!({ "type": "text", "text": text }),
                Part::Image { path } | Part::Audio { path } => {
                    json!({ "type": "image_url", "image_url": { "url": path } })
                }
            });
            json!({ "role": turn.role, "content": content.collect::<Vec<_>>() })
        });
        let messages: Vec<_> = [json!({ "role": "system", "content": system })].into_iter().chain(turns).collect();
        Ok(json!({
            "model": ALIAS,
            "messages": messages,
            "max_tokens": request.max_tokens.min(MAX_TOKENS),
            "temperature": request.temperature,
            "top_p": 0.8,
            "top_k": 20,
            "min_p": 0,
            "presence_penalty": 1.5,
            "chat_template_kwargs": { "enable_thinking": false },
            "stream": true,
        })
        .to_string())
    }

    pub async fn cancel_answer(&self) {
        self.activity.cancel(None).await;
    }

    /// Ends the server, so that its memory is free for another model.
    pub async fn unload(&self) {
        let Some(mut server) = self.server.lock().await.take() else { return };
        server.tree.terminate();
        if timeout(GOODBYE_LIMIT, server.child.wait()).await.is_err() {
            server.tree.kill();
            let _ = server.child.wait().await;
        }
    }

    pub async fn stop(&self) {
        self.activity.close().await;
        self.unload().await;
    }
}

async fn find_server(folder: PathBuf) -> Result<Option<PathBuf>> {
    fn search(folder: &Path) -> io::Result<Option<PathBuf>> {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_file() && ["llama-server", "llama-server.exe"].iter().any(|name| entry.file_name() == *name) {
                return Ok(Some(entry.path()));
            }
            if kind.is_dir()
                && let Some(found) = search(&entry.path())?
            {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }
    let found = tokio::task::spawn_blocking(move || match search(&folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        found => found,
    });
    found.await.map_err(Failure::hidden)?.map_err(|error| Failure::file(&error))
}
