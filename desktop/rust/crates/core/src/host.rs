//! The Node program that carries the parts of Keating which stay JavaScript:
//! the store, the local web server, Needle and Julia. `desktop/contract`
//! describes what travels over its standard input and output.

use std::{
    collections::HashMap,
    fmt,
    path::PathBuf,
    process::Stdio,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{Notify, mpsc, oneshot, watch},
    time::timeout,
};

use crate::{
    environment::Environment,
    failure::{Failure, Result},
    tree::{self, Tree},
};

/// The version of the protocol that this shell speaks.
const VERSION: u64 = 1;
const READY_LIMIT: Duration = Duration::from_secs(20);
/// Longer than the host's own limit for closing the store.
const CLOSE_LIMIT: Duration = Duration::from_secs(7);

pub struct Settings {
    pub node: PathBuf,
    pub script: PathBuf,
    pub environment: Environment,
}

/// JSON as the host wrote it. Nothing means `undefined`.
pub type Answer = Result<Option<Box<RawValue>>, Refusal>;

/// Why there is no answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The host ended first. It may have done what it was asked, or not.
    Ended,
    /// The host's own words. They can name a file, so they are not for the learner.
    Said(String),
}

impl fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Ended => formatter.write_str("The host has ended."),
            Self::Said(words) => formatter.write_str(words),
        }
    }
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self::hidden(refusal)
    }
}

/// One run of the host.
pub struct Host {
    /// Taking it away closes the host's standard input.
    lines: Mutex<Option<mpsc::UnboundedSender<String>>>,
    waiting: Arc<Mutex<Waiting>>,
    next: AtomicU64,
    kill: Arc<Notify>,
    ended: watch::Receiver<bool>,
}

/// Who waits for which answer. Nothing once the host has ended.
type Waiting = Option<HashMap<u64, oneshot::Sender<Answer>>>;

#[derive(Deserialize)]
struct Line<'a> {
    id: Option<u64>,
    #[serde(default)]
    ok: bool,
    #[serde(borrow, default, deserialize_with = "present")]
    result: Option<&'a RawValue>,
    error: Option<Problem>,
    event: Option<String>,
    #[serde(borrow, default, deserialize_with = "present")]
    payload: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Problem {
    message: String,
}

/// `null` is a value the host sent, not a missing one.
fn present<'de, D: Deserializer<'de>>(reader: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(reader).map(Some)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Host {
    /// Starts the host. `on_event` gets everything that it says without being asked.
    pub async fn start(settings: &Settings, on_event: impl Fn(&str, &RawValue) + Send + 'static) -> Result<Self> {
        let mut command = Command::new(&settings.node);
        command
            .arg("--no-warnings")
            .arg(&settings.script)
            .env_clear()
            .envs(&settings.environment)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let (mut child, tree) = tree::spawn(&mut command).map_err(Failure::hidden)?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(Failure::hidden("The host has no pipes."));
        };
        let (lines, outgoing) = mpsc::unbounded_channel();
        tokio::spawn(write(stdin, outgoing));

        let (ready, is_ready) = oneshot::channel();
        let mut ready = Some(ready);
        let on_event = move |name: &str, payload: &RawValue| match (name, ready.take()) {
            ("host.ready", Some(ready)) => drop(ready.send(payload.get().to_owned())),
            (_, waiting) => {
                ready = waiting;
                on_event(name, payload);
            }
        };
        let waiting = Arc::new(Mutex::new(Some(HashMap::new())));
        let kill = Arc::new(Notify::new());
        let (end, ended) = watch::channel(false);
        tokio::spawn(stay(child, tree, stdout, on_event, waiting.clone(), kill.clone(), end));

        let host = Self { lines: Mutex::new(Some(lines)), waiting, next: AtomicU64::new(1), kill, ended };
        #[derive(Deserialize)]
        struct Ready {
            version: u64,
        }
        let version = match timeout(READY_LIMIT, is_ready).await {
            Ok(Ok(payload)) => serde_json::from_str::<Ready>(&payload).map(|ready| ready.version).ok(),
            _ => None,
        };
        if version != Some(VERSION) {
            host.kill.notify_one();
            return Err(Failure::hidden("The host did not start, or it is from another version of Keating."));
        }
        Ok(host)
    }

    /// Asks the host for something. The request is on its way when this
    /// returns, so requests arrive in the order in which they were made.
    pub fn send(&self, method: &str, params: &str) -> oneshot::Receiver<Answer> {
        let (answer, receiver) = oneshot::channel();
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        // A line ends a request. Inside a JSON text a line break can only stand between two values.
        let params = params.replace(['\n', '\r'], " ");
        let line = format!("{{\"id\":{id},\"method\":\"{method}\",\"params\":{params}}}\n");
        if let Some(waiting) = &mut *lock(&self.waiting) {
            waiting.insert(id, answer);
        }
        if let Some(lines) = &*lock(&self.lines) {
            let _ = lines.send(line);
        }
        receiver
    }

    pub async fn call(&self, method: &str, params: &str) -> Answer {
        self.send(method, params).await.unwrap_or(Err(Refusal::Ended))
    }

    /// Waits for the end of the host, whoever brings it about.
    pub fn ended(&self) -> impl Future<Output = ()> + Send + use<> {
        let mut ended = self.ended.clone();
        async move {
            // An error means that the task which stays with the host is gone, and so is the host.
            let _ = ended.wait_for(|ended| *ended).await;
        }
    }

    pub fn has_ended(&self) -> bool {
        *self.ended.borrow() || self.ended.has_changed().is_err()
    }

    /// Lets the host close the store, and ends it when that takes too long.
    pub async fn close(&self) {
        drop(self.send("close", "{}"));
        lock(&self.lines).take();
        if timeout(CLOSE_LIMIT, self.ended()).await.is_err() {
            self.kill.notify_one();
            self.ended().await;
        }
    }

    /// Ends the host at once. The store survives that: it was made for power cuts.
    pub fn kill(&self) {
        self.kill.notify_one();
    }
}

async fn write(mut stdin: ChildStdin, mut lines: mpsc::UnboundedReceiver<String>) {
    while let Some(line) = lines.recv().await {
        if stdin.write_all(line.as_bytes()).await.is_err() {
            return;
        }
    }
}

/// Reads what the host says until it has ended.
async fn stay(
    mut child: Child,
    tree: Tree,
    stdout: ChildStdout,
    mut on_event: impl FnMut(&str, &RawValue),
    waiting: Arc<Mutex<Waiting>>,
    kill: Arc<Notify>,
    end: watch::Sender<bool>,
) {
    let mut output = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        tokio::select! {
            read = output.read_until(b'\n', &mut line) => {
                if !matches!(read, Ok(1..)) {
                    break;
                }
            }
            () = kill.notified() => {
                tree.kill();
                break;
            }
        }
        let Ok(line) = serde_json::from_slice::<Line>(&line) else {
            eprintln!("keating: the host said something that is not part of the protocol");
            continue;
        };
        if let Some(event) = &line.event {
            on_event(event, line.payload.unwrap_or(RawValue::NULL));
        } else if let Some(answer) =
            line.id.and_then(|id| lock(&waiting).as_mut().and_then(|waiting| waiting.remove(&id)))
        {
            let problem = || line.error.map_or_else(|| "The host gave no reason.".to_owned(), |error| error.message);
            let _ = answer.send(if line.ok {
                Ok(line.result.map(ToOwned::to_owned))
            } else {
                Err(Refusal::Said(problem()))
            });
        }
    }
    // Its output is closed, so it is about to end or already has. What it started must not stay.
    if timeout(CLOSE_LIMIT, child.wait()).await.is_err() {
        tree.kill();
        let _ = child.wait().await;
    }
    tree.kill();
    end.send_replace(true);
    // Everyone who still waits learns that there will be no answer.
    lock(&waiting).take();
}
