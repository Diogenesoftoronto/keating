//! Runs a program of the tutor to its end.

use std::{ffi::OsString, fmt, path::Path, process::Stdio, time::Duration};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

use crate::{
    environment::Environment,
    tree::{self, Tree},
};

/// How much of its complaints is kept for the log.
const MAX_COMPLAINT_BYTES: usize = 4_096;

pub struct Program<'a> {
    pub path: &'a Path,
    pub args: Vec<OsString>,
    pub input: String,
    pub environment: &'a Environment,
    pub limit: Duration,
    pub max_output: usize,
}

#[derive(Debug)]
pub enum Stopped {
    /// It could not be started, or its output could not be read.
    Failed(String),
    /// It took too long or printed too much.
    Limit,
    Cancelled,
    /// It ended with this code, or by a signal.
    Code(Option<i32>, String),
}

/// For the log: what the program said last can name files of the learner.
impl fmt::Display for Stopped {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Failed(cause) => formatter.write_str(cause),
            Self::Limit => formatter.write_str("It took too long or printed too much."),
            Self::Cancelled => formatter.write_str("It was cancelled."),
            Self::Code(Some(code), words) => write!(formatter, "It ended with code {code}. {words}"),
            Self::Code(None, words) => write!(formatter, "A signal ended it. {words}"),
        }
    }
}

/// Ends, with everything it started, when nobody holds it any more.
pub struct Running {
    pub child: Child,
    tree: Tree,
}

impl Running {
    pub fn start(command: &mut Command) -> std::io::Result<Self> {
        tree::spawn(command).map(|(child, tree)| Self { child, tree })
    }

    pub async fn end(&mut self) {
        self.tree.kill();
        let _ = self.child.wait().await;
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // Once its end was noticed, the system can give its number to another program.
        if self.child.id().is_some() {
            self.tree.kill();
        }
    }
}

impl Program<'_> {
    /// Dropping the future ends the program.
    pub async fn run(self, cancel: &CancellationToken) -> Result<String, Stopped> {
        let failed = |error: std::io::Error| Stopped::Failed(error.to_string());
        let mut command = Command::new(self.path);
        command
            .args(&self.args)
            .env_clear()
            .envs(self.environment)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut running = Running::start(&mut command).map_err(failed)?;
        let child = &mut running.child;
        let (Some(mut stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(Stopped::Failed("The program has no pipes.".into()));
        };
        let outcome = {
            let feed = async {
                // It may end without reading everything; its code says whether that is a failure.
                let _ = stdin.write_all(self.input.as_bytes()).await;
                drop(stdin);
                Ok(())
            };
            let complaints = async { Ok(last_words(stderr).await) };
            let work = async {
                let ((), output, complaints) = tokio::try_join!(feed, whole(stdout, self.max_output), complaints)?;
                Ok((output, complaints, child.wait().await.map_err(failed)?))
            };
            tokio::select! {
                () = cancel.cancelled() => Err(Stopped::Cancelled),
                outcome = timeout(self.limit, work) => outcome.unwrap_or(Err(Stopped::Limit)),
            }
        };
        running.end().await;
        let (output, complaints, status) = outcome?;
        if status.success() { Ok(output) } else { Err(Stopped::Code(status.code(), complaints)) }
    }
}

async fn whole(output: impl AsyncRead + Unpin, limit: usize) -> Result<String, Stopped> {
    let mut bytes = Vec::new();
    let read = output.take(limit as u64 + 1).read_to_end(&mut bytes).await;
    read.map_err(|error| Stopped::Failed(error.to_string()))?;
    if bytes.len() > limit { Err(Stopped::Limit) } else { Ok(String::from_utf8_lossy(&bytes).into_owned()) }
}

/// Reads to the end and keeps the last part.
pub async fn last_words(mut output: impl AsyncRead + Unpin) -> String {
    let mut kept = Vec::new();
    let mut part = [0; 4_096];
    while let Ok(count @ 1..) = output.read(&mut part).await {
        kept.extend_from_slice(&part[..count]);
        kept.drain(..kept.len().saturating_sub(MAX_COMPLAINT_BYTES));
    }
    String::from_utf8_lossy(&kept).into_owned()
}
