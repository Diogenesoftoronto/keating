//! A model server on this computer that answers from a script and remembers
//! what it was asked. For tests and photographs; never part of a released app.
//!
//! ```no_run
//! # async fn example() -> std::io::Result<()> {
//! use keating_tutor::fake::{FakeModel, Reply};
//! let server = FakeModel::start([
//!     Reply::text("Tides follow the moon.").with_thoughts("Start simple."),
//!     Reply::tool("quiz", serde_json::json!({ "topic": "tides" })),
//!     Reply::refusal(429, "Too many requests"),
//! ])
//! .await?;
//! let model = server.model();
//! # Ok(()) }
//! ```

use std::{
    collections::VecDeque,
    io,
    net::SocketAddr,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use keating_contracts::model::Model;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::sleep,
};

use crate::{
    answers::Boxed,
    network::{Key, Keys},
};

/// What the server gives back for one request.
#[derive(Debug, Clone)]
pub struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    /// What is sent, in pieces, each after a pause.
    pieces: Vec<Vec<u8>>,
    pause: Duration,
    /// Whether the connection breaks off where the answer should end.
    breaks: bool,
}

impl Reply {
    fn stream(deltas: impl IntoIterator<Item = Value>, reason: &str) -> Self {
        let chunk = |delta: Value, reason: Value| {
            let choice = json!({ "index": 0, "delta": delta, "finish_reason": reason });
            json!({ "id": "chatcmpl-fake", "model": "fake", "choices": [choice] })
        };
        let usage = json!({ "prompt_tokens": 1200, "completion_tokens": 80 });
        let events = deltas
            .into_iter()
            .map(|delta| chunk(delta, Value::Null))
            .chain([chunk(json!({}), reason.into()), json!({ "id": "chatcmpl-fake", "choices": [], "usage": usage })])
            .map(|event| format!("data: {event}\n\n"))
            .chain(["data: [DONE]\n\n".to_owned()]);
        Self {
            status: 200,
            headers: vec![("content-type".to_owned(), "text/event-stream".to_owned())],
            pieces: events.map(String::into_bytes).collect(),
            pause: Duration::ZERO,
            breaks: false,
        }
    }

    /// An answer that arrives word by word.
    pub fn text(text: &str) -> Self {
        Self::stream(text.split_inclusive(' ').map(|word| json!({ "content": word })), "stop")
    }

    /// An answer that arrives in exactly these pieces.
    pub fn texts<'a>(texts: impl IntoIterator<Item = &'a str>) -> Self {
        Self::stream(texts.into_iter().map(|text| json!({ "content": text })), "stop")
    }

    /// Asks for a tool.
    pub fn tool(name: &str, arguments: Value) -> Self {
        Self::tools([(name, arguments)])
    }

    /// Asks for several tools at once. Their ids are `call_0`, `call_1` and so on.
    pub fn tools<'a>(calls: impl IntoIterator<Item = (&'a str, Value)>) -> Self {
        let calls = calls.into_iter().enumerate().map(|(index, (name, arguments))| {
            let function = json!({ "name": name, "arguments": arguments.to_string() });
            json!({ "tool_calls": [{ "index": index, "id": format!("call_{index}"), "function": function }] })
        });
        Self::stream(calls, "tool_calls")
    }

    /// A refusal, as OpenAI words it.
    pub fn refusal(status: u16, message: &str) -> Self {
        let body = json!({ "error": { "message": message } }).to_string();
        Self { status, headers: Vec::new(), pieces: vec![body.into_bytes()], pause: Duration::ZERO, breaks: false }
    }

    /// Any other response.
    pub fn raw(status: u16, body: impl Into<Vec<u8>>) -> Self {
        Self { status, headers: Vec::new(), pieces: vec![body.into()], pause: Duration::ZERO, breaks: false }
    }

    /// Lets the tutor think before it says anything.
    pub fn with_thoughts(mut self, thoughts: &str) -> Self {
        let words = thoughts.split_inclusive(' ').map(|word| json!({ "reasoning_content": word }));
        let thoughts = Self::stream(words, "stop").pieces;
        let count = thoughts.len() - 3;
        self.pieces.splice(0..0, thoughts.into_iter().take(count));
        self
    }

    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_owned(), value.to_owned()));
        self
    }

    /// Waits before each piece, so that the answer can be watched while it arrives.
    pub fn slowly(mut self, pause: Duration) -> Self {
        self.pause = pause;
        self
    }

    /// Sends the same bytes in pieces of this size, whatever they cut in two.
    pub fn in_bytes(mut self, size: usize) -> Self {
        self.pieces = self.pieces.concat().chunks(size).map(<[u8]>::to_vec).collect();
        self
    }

    /// Sends only the beginning, and then the connection breaks off.
    pub fn broken_after(mut self, pieces: usize) -> Self {
        self.pieces.truncate(pieces);
        self.breaks = true;
        self
    }
}

#[derive(Default)]
struct Script {
    replies: VecDeque<Reply>,
    asked: Vec<Value>,
}

/// The running server. It ends when this is dropped.
pub struct FakeModel {
    address: SocketAddr,
    script: Arc<Mutex<Script>>,
    server: JoinHandle<()>,
}

fn lock(script: &Mutex<Script>) -> MutexGuard<'_, Script> {
    script.lock().unwrap_or_else(PoisonError::into_inner)
}

impl FakeModel {
    /// Starts a server on a free port. When the script is over, it says so in every further answer.
    pub async fn start(replies: impl IntoIterator<Item = Reply>) -> io::Result<Self> {
        Self::listen("127.0.0.1:0", replies).await
    }

    pub async fn listen(address: &str, replies: impl IntoIterator<Item = Reply>) -> io::Result<Self> {
        let listener = TcpListener::bind(address).await?;
        let address = listener.local_addr()?;
        let script = Arc::new(Mutex::new(Script { replies: replies.into_iter().collect(), asked: Vec::new() }));
        let server = tokio::spawn(serve(listener, script.clone()));
        Ok(Self { address, script, server })
    }

    /// Adds to the end of the script.
    pub fn say(&self, reply: Reply) {
        lock(&self.script).replies.push_back(reply);
    }

    /// The requests until now, as JSON.
    pub fn asked(&self) -> Vec<Value> {
        lock(&self.script).asked.clone()
    }

    pub fn address(&self) -> String {
        format!("http://{}/v1", self.address)
    }

    /// The model of this server, as a learner would have added it.
    pub fn model(&self) -> Model {
        let model = json!({
            "id": "fake", "name": "Fake tutor", "api": "openai-completions", "provider": "fake",
            "baseUrl": self.address(), "reasoning": true, "input": ["text", "image"],
            "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
            "contextWindow": 128_000, "maxTokens": 8192,
        });
        Model::new(model.as_object().cloned().unwrap_or_default())
    }
}

impl Drop for FakeModel {
    fn drop(&mut self) {
        self.server.abort();
    }
}

/// The same key for every provider. The server takes any.
pub struct AnyKey;

impl Keys for AnyKey {
    fn key<'a>(&'a self, _provider: &'a str) -> Boxed<'a, keating_core::failure::Result<Option<Key>>> {
        Box::pin(async { Ok(Some(Key::new("fake-key"))) })
    }
}

async fn serve(listener: TcpListener, script: Arc<Mutex<Script>>) {
    let mut connections = tokio::task::JoinSet::new();
    while let Ok((connection, _)) = listener.accept().await {
        connections.spawn(answer(connection, script.clone()));
    }
}

async fn answer(mut connection: TcpStream, script: Arc<Mutex<Script>>) -> io::Result<()> {
    let request = read(&mut connection).await?;
    let reply = {
        let mut script = lock(&script);
        script.asked.push(request);
        script.replies.pop_front().unwrap_or_else(|| Reply::text("The script of this fake tutor is over."))
    };
    let mut head = format!("HTTP/1.1 {} Fake\r\ntransfer-encoding: chunked\r\nconnection: close\r\n", reply.status);
    reply.headers.iter().for_each(|(name, value)| head.push_str(&format!("{name}: {value}\r\n")));
    connection.write_all((head + "\r\n").as_bytes()).await?;
    for piece in &reply.pieces {
        sleep(reply.pause).await;
        connection.write_all(format!("{:x}\r\n", piece.len()).as_bytes()).await?;
        connection.write_all(piece).await?;
        connection.write_all(b"\r\n").await?;
        connection.flush().await?;
    }
    if !reply.breaks {
        connection.write_all(b"0\r\n\r\n").await?;
    }
    connection.shutdown().await
}

/// Reads one request and gives its body.
async fn read(connection: &mut TcpStream) -> io::Result<Value> {
    let mut bytes = Vec::new();
    let mut buffer = [0; 16 << 10];
    let (start, length) = loop {
        let count = connection.read(&mut buffer).await?;
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        bytes.extend_from_slice(&buffer[..count]);
        if let Some(end) = bytes.windows(4).position(|four| four == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
            let length = head.lines().find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok());
            break (end + 4, length.unwrap_or(0));
        }
    };
    while bytes.len() < start + length {
        let count = connection.read(&mut buffer).await?;
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
    Ok(serde_json::from_slice(&bytes[start..start + length]).unwrap_or_default())
}
