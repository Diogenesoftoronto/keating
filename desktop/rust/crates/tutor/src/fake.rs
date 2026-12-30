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
    collections::{HashMap, VecDeque},
    io,
    net::SocketAddr,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use keating_contracts::model::Model;
use keating_core::failure::Result;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::sleep,
};

use crate::{
    answers::Boxed,
    network::{Key, Keys, Server},
    notorganic::Safe,
};

mod answer;
mod notorganic;

use answer::Answer;
pub use notorganic::FakeNotOrganic;

/// What the server gives back for one request.
#[derive(Debug, Clone)]
pub struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    content: Content,
    /// Before each piece.
    pause: Duration,
    /// Sends pieces of this size, whatever they cut in two.
    size: Option<usize>,
    /// Breaks off after so many pieces.
    most: Option<usize>,
}

#[derive(Debug, Clone)]
enum Content {
    /// A tutor's answer, in the protocol of the request.
    Answer(Answer),
    /// Anything else, as it is.
    Page(Vec<u8>),
}

impl Reply {
    fn new(status: u16, content: Content) -> Self {
        Self { status, headers: Vec::new(), content, pause: Duration::ZERO, size: None, most: None }
    }

    fn answer(answer: Answer) -> Self {
        Self::new(200, Content::Answer(answer)).with_header("content-type", "text/event-stream")
    }

    /// An answer that arrives word by word.
    pub fn text(text: &str) -> Self {
        Self::texts(text.split_inclusive(' '))
    }

    /// An answer that arrives in exactly these pieces.
    pub fn texts<'a>(texts: impl IntoIterator<Item = &'a str>) -> Self {
        Self::answer(Answer { words: texts.into_iter().map(str::to_owned).collect(), ..Answer::default() })
    }

    /// Asks for a tool.
    pub fn tool(name: &str, arguments: Value) -> Self {
        Self::tools([(name, arguments)])
    }

    /// Asks for several tools at once. Their ids are `call_0`, `call_1` and so on.
    pub fn tools<'a>(calls: impl IntoIterator<Item = (&'a str, Value)>) -> Self {
        let calls = calls.into_iter().map(|(name, arguments)| (name.to_owned(), arguments)).collect();
        Self::answer(Answer { calls, ..Answer::default() })
    }

    /// A refusal, as OpenAI words it.
    pub fn refusal(status: u16, message: &str) -> Self {
        Self::raw(status, json!({ "error": { "message": message } }).to_string())
    }

    /// Any other response.
    pub fn raw(status: u16, body: impl Into<Vec<u8>>) -> Self {
        Self::new(status, Content::Page(body.into()))
    }

    /// Lets the tutor think before it says anything.
    pub fn with_thoughts(mut self, thoughts: &str) -> Self {
        if let Content::Answer(answer) = &mut self.content {
            answer.thoughts = thoughts.split_inclusive(' ').map(str::to_owned).collect();
        }
        self
    }

    pub fn with_header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_owned(), value.to_owned()));
        self
    }

    /// Waits before each piece, so that the answer can be watched while it arrives.
    pub fn slowly(self, pause: Duration) -> Self {
        Self { pause, ..self }
    }

    /// Sends the same bytes in pieces of this size, whatever they cut in two.
    pub fn in_bytes(self, size: usize) -> Self {
        Self { size: Some(size), ..self }
    }

    /// Sends only the beginning, and then the connection breaks off.
    pub fn broken_after(self, pieces: usize) -> Self {
        Self { most: Some(pieces), ..self }
    }

    fn pieces(&self, path: &str) -> Vec<Vec<u8>> {
        let mut pieces = match &self.content {
            Content::Answer(answer) if path.ends_with("/responses") => answer.in_responses(),
            Content::Answer(answer) => answer.in_completions(),
            Content::Page(page) => vec![page.clone()],
        };
        if let Some(size) = self.size {
            pieces = pieces.concat().chunks(size).map(<[u8]>::to_vec).collect();
        }
        pieces.truncate(self.most.unwrap_or(usize::MAX));
        pieces
    }
}

/// One request that arrived.
#[derive(Debug, Clone)]
pub struct Asked {
    pub method: String,
    pub path: String,
    /// The names are in small letters.
    pub headers: HashMap<String, String>,
    /// Null when it was not JSON.
    pub body: Value,
}

#[derive(Default)]
struct Script {
    replies: VecDeque<Reply>,
    asked: Vec<Asked>,
    /// Lets only those who signed in come to the replies.
    door: Option<notorganic::Door>,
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
        let script = Script { replies: replies.into_iter().collect(), ..Script::default() };
        let script = Arc::new(Mutex::new(script));
        let server = tokio::spawn(serve(listener, script.clone()));
        Ok(Self { address, script, server })
    }

    /// Adds to the end of the script.
    pub fn say(&self, reply: Reply) {
        lock(&self.script).replies.push_back(reply);
    }

    /// What was asked until now, as JSON.
    pub fn asked(&self) -> Vec<Value> {
        lock(&self.script).asked.iter().map(|asked| asked.body.clone()).collect()
    }

    /// The same as whole requests.
    pub fn requests(&self) -> Vec<Asked> {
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

    /// The keys of a learner who added this server, whatever name they gave it.
    pub fn keys(&self) -> Arc<AnyKey> {
        Arc::new(AnyKey { server: Some(format!("http://{}", self.address)) })
    }
}

impl Drop for FakeModel {
    fn drop(&mut self) {
        self.server.abort();
    }
}

/// The keys of a learner who has the same one for everybody.
#[derive(Default)]
pub struct AnyKey {
    server: Option<String>,
}

impl Keys for AnyKey {
    fn key<'a>(&'a self, _provider: &'a str) -> Boxed<'a, Result<Option<Key>>> {
        Box::pin(async { Ok(Some(Key::new("fake-key"))) })
    }

    fn servers<'a>(&'a self, _name: &'a str) -> Boxed<'a, Result<Vec<Server>>> {
        let server = |address| Server { address, key: Some(Key::new("fake-key")) };
        Box::pin(async move { Ok(self.server.clone().map(server).into_iter().collect()) })
    }
}

/// A safe that is gone with the test.
#[derive(Default)]
pub struct OpenSafe(Mutex<HashMap<String, String>>);

impl OpenSafe {
    fn all(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Safe for OpenSafe {
    fn read<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<Option<String>>> {
        Box::pin(async move { Ok(self.all().get(name).cloned()) })
    }

    fn write<'a>(&'a self, name: &'a str, secret: String) -> Boxed<'a, Result<()>> {
        Box::pin(async move {
            self.all().insert(name.to_owned(), secret);
            Ok(())
        })
    }

    fn remove<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<()>> {
        Box::pin(async move {
            self.all().remove(name);
            Ok(())
        })
    }
}

async fn serve(listener: TcpListener, script: Arc<Mutex<Script>>) {
    let mut connections = tokio::task::JoinSet::new();
    while let Ok((connection, _)) = listener.accept().await {
        connections.spawn(answer(connection, script.clone()));
    }
}

async fn answer(mut connection: TcpStream, script: Arc<Mutex<Script>>) -> io::Result<()> {
    let asked = read(&mut connection).await?;
    let path = asked.path.clone();
    let reply = {
        let mut script = lock(&script);
        let at_the_door = script.door.as_mut().and_then(|door| door.answer(&asked));
        script.asked.push(asked);
        at_the_door
            .or_else(|| script.replies.pop_front())
            .unwrap_or_else(|| Reply::text("The script of this fake tutor is over."))
    };
    let mut head = format!("HTTP/1.1 {} Fake\r\ntransfer-encoding: chunked\r\nconnection: close\r\n", reply.status);
    reply.headers.iter().for_each(|(name, value)| head.push_str(&format!("{name}: {value}\r\n")));
    connection.write_all((head + "\r\n").as_bytes()).await?;
    for piece in reply.pieces(&path).iter().filter(|piece| !piece.is_empty()) {
        sleep(reply.pause).await;
        connection.write_all(format!("{:x}\r\n", piece.len()).as_bytes()).await?;
        connection.write_all(piece).await?;
        connection.write_all(b"\r\n").await?;
        connection.flush().await?;
    }
    if reply.most.is_none() {
        connection.write_all(b"0\r\n\r\n").await?;
    }
    connection.shutdown().await
}

async fn read(connection: &mut TcpStream) -> io::Result<Asked> {
    let mut bytes = Vec::new();
    let mut buffer = [0; 16 << 10];
    let mut more = async |bytes: &mut Vec<u8>| {
        let count = connection.read(&mut buffer).await?;
        bytes.extend_from_slice(&buffer[..count]);
        if count == 0 { Err(io::Error::from(io::ErrorKind::UnexpectedEof)) } else { Ok(()) }
    };
    let start = loop {
        more(&mut bytes).await?;
        if let Some(end) = bytes.windows(4).position(|four| four == b"\r\n\r\n") {
            break end + 4;
        }
    };
    let head = String::from_utf8_lossy(&bytes[..start]).into_owned();
    let mut lines = head.lines();
    let mut words = lines.next().unwrap_or_default().split(' ').map(str::to_owned);
    let (method, path) = (words.next().unwrap_or_default(), words.next().unwrap_or_default());
    let headers = lines.filter_map(|line| line.split_once(':'));
    let headers: HashMap<_, _> = headers.map(|(name, value)| (name.to_lowercase(), value.trim().to_owned())).collect();
    let length = headers.get("content-length").and_then(|length| length.parse().ok()).unwrap_or(0);
    while bytes.len() < start + length {
        more(&mut bytes).await?;
    }
    let body = serde_json::from_slice(&bytes[start..start + length]).unwrap_or_default();
    Ok(Asked { method, path, headers, body })
}
