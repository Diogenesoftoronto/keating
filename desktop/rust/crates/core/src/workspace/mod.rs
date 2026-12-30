//! The learner's workspace: a folder, its files, and the programs that run in it.
//!
//! The Electron app reaches it through a local web server with a password. Here
//! it is part of the app, so there is no address and no password to protect.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{Map, Value, json};

use crate::{
    environment::Environment,
    failure::{Failure, Result, told},
    folders::Resources,
    vault::private_folder,
};

mod files;
mod paths;
mod programs;

use programs::Programs;

/// The largest request, as JSON.
pub const MAX_REQUEST_BYTES: usize = 2 * 1024 * 1024;
const MAX_FILE_BYTES: usize = 1024 * 1024;
const STOPPING: &str = "Native runtime is shutting down.";

type Payload = Map<String, Value>;

pub struct Workspace {
    root: Arc<Path>,
    programs: Programs,
    diff_reader: Option<(PathBuf, PathBuf)>,
}

impl Workspace {
    /// Opens the folder, and makes it on the first start. `environment` is the
    /// app's own; programs get only the listed part of it.
    pub fn open(folder: &Path, environment: Environment) -> Result<Self> {
        private_folder(folder).map_err(Failure::hidden)?;
        let root = dunce::canonicalize(folder).map_err(Failure::hidden)?;
        Ok(Self { root: root.into(), programs: Programs::new(environment), diff_reader: None })
    }

    /// Only use the diff reader that comes with the app, never a workspace script.
    pub fn with_diff_reader(mut self, parts: &Resources) -> Self {
        self.diff_reader = Some((parts.node(), parts.reader().with_file_name("diff.js")));
        self
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Where a request's path leads. `value` is what was asked for, or nothing.
    pub fn resolve(&self, value: Option<&Value>, may_be_root: bool) -> Result<PathBuf> {
        paths::resolve(&self.root, value, may_be_root)
    }

    pub async fn execute(&self, operation: &str, payload: Value) -> Result<Value> {
        if self.programs.are_stopped() {
            return Err(told(STOPPING));
        }
        let payload = match payload {
            Value::Null => Map::new(),
            Value::Object(payload) => payload,
            _ => return Err(told("Native payload must be an object.")),
        };
        let work: fn(&Path, &Payload) -> Result<Value> = match operation {
            "runtime.ping" => return Ok(self.ping()),
            "shell.exec" => return self.programs.run(&self.root, &payload).await,
            "process.start" => return self.programs.start(&self.root, &payload),
            "process.list" => return Ok(self.programs.list()),
            "process.poll" => return self.programs.poll(&payload),
            "process.write" => return self.programs.write(&payload),
            "process.stop" => return self.programs.stop(&payload).await,
            "source.diff" => return self.diff(&payload).await,
            "fs.list" => files::list,
            "fs.read" => files::read,
            "fs.write" => files::write,
            "fs.edit" => files::edit,
            "fs.mkdir" => files::make_folder,
            "fs.delete" => files::delete,
            _ => return Err(told("Unsupported native operation.")),
        };
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || work(&root, &payload)).await.map_err(Failure::hidden)?
    }

    /// Ends every program and everything the programs started.
    pub async fn stop(&self) {
        self.programs.stop_all().await;
    }

    fn ping(&self) -> Value {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        json!({
            "ok": true,
            "projectRoot": self.root.to_string_lossy(),
            "kind": "desktop-native",
            "timestamp": now.as_millis() as u64,
        })
    }

    async fn diff(&self, payload: &Payload) -> Result<Value> {
        let path = self.resolve(payload.get("path"), true)?;
        let (node, reader) = self.diff_reader.as_ref().ok_or_else(|| told("The workspace reader is unavailable."))?;
        let name = match paths::name(&self.root, &path) {
            name if name.is_empty() => ".".into(),
            name => name,
        };
        let command = json!({
            "command": node,
            "args": [reader, name],
            "timeoutMs": 30_000,
        });
        self.programs.run(&self.root, command.as_object().expect("the command is an object")).await
    }
}

/// A text with at most `max` bytes. No name, argument or path of the system can hold a NUL.
pub(crate) fn text<'a>(value: Option<&'a Value>, label: &str, max: usize) -> Result<&'a str> {
    match value {
        Some(Value::String(text)) if text.len() <= max && !text.contains('\0') => Ok(text),
        _ => Err(told(format!("{label} is invalid or too large."))),
    }
}

/// A switch that may be left out.
fn switch(payload: &Payload, name: &str, problem: &'static str) -> Result<bool> {
    match payload.get(name) {
        None => Ok(false),
        Some(Value::Bool(on)) => Ok(*on),
        Some(_) => Err(told(problem)),
    }
}
