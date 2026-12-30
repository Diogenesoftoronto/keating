//! Bonsai, the largest tutor. It needs the server that its makers publish, which
//! is downloaded, checked and started here. It listens on this computer only,
//! with a password that changes with every start of the app.

use std::{
    ffi::OsString,
    fs, io,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use reqwest::{Client, header};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    process::Command,
    task::JoinHandle,
    time::{Instant, timeout},
};
use tokio_util::sync::CancellationToken;

use super::{
    ANSWER_CANCELLED, DAMAGED, Hear, MISSING, OfflineStatus, TOO_LONG,
    activity::Activity,
    catalogue::{Asset, BonsaiFiles},
    download::{hash, remove_file, remove_folder},
    files::Files,
    program::{Program, Running, last_words},
    request::{Attachment, Conversation, MediaKind, Part, TutorRequest},
};
use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    json::units,
    random,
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
    files: Files,
    password: String,
    pub activity: Arc<Activity>,
    server: tokio::sync::Mutex<Option<Server>>,
}

struct Server {
    running: Running,
    address: String,
    complaints: JoinHandle<String>,
}

impl Server {
    fn runs(&mut self) -> bool {
        matches!(self.running.child.try_wait(), Ok(None))
    }
}

/// Written after everything is in place, in the format of the Electron app.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Installation {
    runtime: String,
    /// The SHA-256 of the archive.
    asset: String,
    executable: String,
    executable_hash: String,
}

/// As in the list of models: the names that Node has for them.
pub fn target() -> String {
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

/// A program that ends together with the app, however the app ends: a shell waits beside it until the pipe from here
/// closes, and then ends the whole group. On Windows the job of the program does the same.
fn leashed(program: &Path) -> Command {
    if cfg!(windows) {
        let mut command = Command::new(program);
        command.stdin(Stdio::null());
        return command;
    }
    let watch = r#"exec 3<&0; { read -r _ <&3; kill -9 0; } 2>/dev/null & exec "$0" "$@" 3<&- </dev/null"#;
    let mut command = Command::new("/bin/sh");
    command.args(["-c", watch]).arg(program).stdin(Stdio::piped());
    command
}

impl Bonsai {
    pub fn new(settings: Settings) -> Self {
        let runtime = settings.files.runtimes.get(&target()).cloned();
        let weights = [settings.files.model.clone(), settings.files.projector.clone()];
        let assets = runtime.iter().cloned().chain(weights).collect();
        Self {
            files: Files::new(settings.folder.clone(), assets, settings.client.clone()),
            runtime,
            password: random::hex::<32>(),
            activity: Arc::default(),
            server: tokio::sync::Mutex::default(),
            settings,
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.settings.folder.join(name)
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

    /// The server and its SHA-256, when everything that it needs is here.
    async fn installed(&self) -> Result<Option<(PathBuf, String)>> {
        let Ok(runtime) = self.supported() else { return Ok(None) };
        let Ok(marker) = tokio::fs::read(self.path("installation.json")).await else { return Ok(None) };
        let Ok(marker) = serde_json::from_slice::<Installation>(&marker) else { return Ok(None) };
        let Some(server) = find_server(self.path("runtime")).await? else { return Ok(None) };
        let BonsaiFiles { model, projector, runtime: version, .. } = &self.settings.files;
        let is_whole = (&marker.runtime, &marker.asset) == (version, &runtime.sha256)
            && server.file_name() == Some(marker.executable.as_ref())
            && !self.files.is_known_as_damaged(&server)
            && self.files.has(&self.files.path(model), model).await?
            && self.files.has(&self.files.path(projector), projector).await?;
        Ok(is_whole.then_some((server, marker.executable_hash)))
    }

    pub async fn status(&self) -> Result<OfflineStatus> {
        let installed = self.installed().await?.is_some();
        let (downloaded_bytes, total_bytes) = self.files.sizes().await?;
        let refusal = self.supported().err();
        let state = self.activity.state();
        Ok(OfflineStatus {
            available: refusal.is_none(),
            installed,
            downloading: state.is_downloading(),
            bundled: false,
            generating: state.is_working(),
            downloaded_bytes,
            total_bytes,
            error: state.error.as_ref().or(refusal.as_ref()).map(ToString::to_string),
        })
    }

    pub async fn download(self: &Arc<Self>) -> Result<()> {
        let this = self.clone();
        self.activity.download(|cancel| async move { this.install(&cancel).await }).await
    }

    async fn install(&self, cancel: &CancellationToken) -> Result<()> {
        let runtime = self.supported()?;
        if self.installed().await?.is_some() {
            return Ok(());
        }
        self.files.complete(cancel).await?;
        // The old server stays in place until the new one has shown that it runs here.
        let (staging, place) = (self.path("runtime.partial"), self.path("runtime"));
        remove_folder(&staging).await?;
        private_folder(&staging).map_err(|error| Failure::file(&error))?;
        self.unpack(&self.path(&runtime.file), &staging, cancel).await?;
        let executable = find_server(staging.clone()).await?;
        let executable = executable.ok_or_else(|| told("The Bonsai download holds no server. Download it again."))?;
        let marker = Installation {
            runtime: self.settings.files.runtime.clone(),
            asset: runtime.sha256.clone(),
            executable: executable.file_name().unwrap_or_default().to_string_lossy().into_owned(),
            executable_hash: hash(&executable, cancel).await?,
        };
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
        if let Some(executable) = find_server(place).await? {
            self.files.is_new(executable);
        }
        let marker = serde_json::to_vec(&marker).expect("the installation is JSON");
        write_private(&self.path("installation.json"), &marker).map_err(|error| Failure::file(&error))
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

    pub async fn remove(&self) -> Result<()> {
        let _removal = self.activity.begin_removal()?;
        self.activity.cancel_download().await;
        self.unload().await;
        remove_file(&self.path("installation.json")).await?;
        self.files.remove().await?;
        for name in ["runtime", "runtime.partial"] {
            remove_folder(&self.path(name)).await?;
        }
        self.activity.state().error = None;
        Ok(())
    }

    pub async fn answer(&self, request: &TutorRequest, hear: Hear<'_>) -> Result<String> {
        if request.media().iter().any(|item| item.kind != MediaKind::Image) {
            return Err(told("Bonsai accepts text and images. Choose Gemma for WAV recordings."));
        }
        let busy = self.activity.begin()?;
        let answer = async {
            let address = self.start(&busy.cancel).await?;
            timeout(ANSWER_LIMIT, self.ask(&address, request, hear)).await.unwrap_or(Err(told(TOO_LONG)))
        };
        // Whatever was begun is dropped with the future. The server stops writing when nobody reads, and one that
        // is still loading ends.
        tokio::select! {
            () = busy.cancel.cancelled() => Err(told(ANSWER_CANCELLED)),
            answer = answer => answer,
        }
    }

    /// Starts the server unless it runs, and gives its address.
    async fn start(&self, cancel: &CancellationToken) -> Result<String> {
        self.supported()?;
        let (executable, sha256) = self.installed().await?.ok_or_else(|| told(MISSING))?;
        let mut place = self.server.lock().await;
        if let Some(server) = place.as_mut()
            && server.runs()
        {
            return Ok(server.address.clone());
        }
        let BonsaiFiles { model, projector, .. } = &self.settings.files;
        let (weights, eyes) = (self.files.path(model), self.files.path(projector));
        for (path, sha256) in [(&executable, &sha256), (&weights, &model.sha256), (&eyes, &projector.sha256)] {
            if !self.files.is_right(path, sha256, cancel).await? {
                self.activity.state().error = Some(told(DAMAGED));
                return Err(told(DAMAGED));
            }
        }
        let failed = |cause: String| {
            eprintln!("keating: Bonsai cannot start: {cause}");
            told("Bonsai could not start. Check the available memory, or choose a smaller offline model.")
        };
        let mut server = self.launch(&executable).map_err(|error| failed(error.to_string()))?;
        let deadline = Instant::now() + LOADING_LIMIT;
        loop {
            let is_ready = self.answers(&server.address).await;
            // It may have ended while another program answered on its port.
            if !server.runs() {
                return Err(failed(server.complaints.await.unwrap_or_default()));
            }
            if is_ready {
                return Ok(place.insert(server).address.clone());
            }
            if Instant::now() > deadline {
                return Err(told("Bonsai did not finish loading within three minutes. Try a smaller offline model."));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    fn launch(&self, executable: &Path) -> io::Result<Server> {
        let (model, projector) = (&self.settings.files.model.file, &self.settings.files.projector.file);
        // Free at this moment, so that Keating can also run beside a server of the learner.
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port();
        let layers_on_gpu = if target().ends_with(":metal") { "99" } else { "0" };
        let mut command = leashed(executable);
        command.arg("-m").arg(self.path(model)).arg("--mmproj").arg(self.path(projector));
        command.args(["--no-mmproj-offload", "--image-min-tokens", "64", "--image-max-tokens", "256"]);
        command.args(["--host", "127.0.0.1", "--port", &port.to_string()]);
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
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut running = Running::start(&mut command)?;
        let complaints = running.child.stderr.take().ok_or_else(|| io::Error::other("The server has no pipe."))?;
        let address = format!("http://127.0.0.1:{port}/v1");
        Ok(Server { running, address, complaints: tokio::spawn(last_words(complaints)) })
    }

    /// Whether the server has loaded the model.
    async fn answers(&self, address: &str) -> bool {
        let request = self.settings.local.get(format!("{address}/models"));
        let answer = async {
            let answer = request.bearer_auth(&self.password).send().await?.error_for_status()?;
            answer.bytes().await
        };
        let Ok(Ok(answer)) = timeout(Duration::from_secs(1), answer).await else { return false };
        let models = serde_json::from_slice::<Value>(&answer).unwrap_or_default();
        models["data"].as_array().is_some_and(|models| models.iter().any(|model| model["id"] == ALIAS))
    }

    async fn ask(&self, address: &str, request: &TutorRequest, hear: Hear<'_>) -> Result<String> {
        let failed = |cause: String| {
            eprintln!("keating: Bonsai gave no answer: {cause}");
            told("Bonsai stopped before it had an answer. Try a shorter conversation.")
        };
        let body = self.body(request)?;
        let answer = self.settings.local.post(format!("{address}/chat/completions")).bearer_auth(&self.password);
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
                if let Some(piece) = event["choices"][0]["delta"]["content"].as_str() {
                    text.push_str(piece);
                    hear(piece);
                }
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

    /// Ends the server, so that its memory is free for another model. It has nothing to save.
    pub async fn unload(&self) {
        if let Some(mut server) = self.server.lock().await.take() {
            server.running.end().await;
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_server_ends_with_an_app_that_was_killed() {
        let mut running = Running::start(leashed(Path::new("/bin/sleep")).arg("30")).unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(matches!(running.child.try_wait(), Ok(None)));
        // The system closes what a program had open that is gone.
        drop(running.child.stdin.take());
        let end = timeout(Duration::from_secs(5), running.child.wait()).await.expect("the server ends");
        assert!(!end.unwrap().success());
    }
}
