//! Receives a sign-in from the browser: a listener on this computer that is
//! open only while a sign-in is waiting. The page keeps the proof (PKCE, DPoP);
//! only the redirect passes through here, and none of it is logged or shown.

use std::{
    io,
    net::Ipv4Addr,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    task::JoinHandle,
    time::{Instant, timeout},
};
use url::Url;

use crate::failure::{Result, told};

/// How long a sign-in may take.
const ATTEMPT_LIMIT: Duration = Duration::from_secs(10 * 60);
const MAX_PREPARING: usize = 4;
const MAX_CONNECTIONS: usize = 32;
const MAX_HEAD_BYTES: usize = 8 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_TARGET_BYTES: usize = 4 * 1024;
const MAX_QUERY_BYTES: usize = 2 * 1024;
/// A browser sends its request at once. An open connection without one is closed.
const HEAD_LIMIT: Duration = Duration::from_secs(2);
const LINGER_LIMIT: Duration = Duration::from_secs(1);

/// Who the learner signs in with. Each has registered one exact address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    OpenAiCodex,
    Anthropic,
    NotOrganic,
}

impl Provider {
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "openai-codex" => Some(Self::OpenAiCodex),
            "anthropic" => Some(Self::Anthropic),
            "notorganic" => Some(Self::NotOrganic),
            _ => None,
        }
    }

    pub fn port(self) -> u16 {
        match self {
            Self::OpenAiCodex => 1455,
            Self::Anthropic => 53692,
            Self::NotOrganic => 53693,
        }
    }

    pub fn path(self) -> &'static str {
        match self {
            Self::OpenAiCodex => "/auth/callback",
            Self::Anthropic => "/callback",
            Self::NotOrganic => "/notorganic/callback",
        }
    }
}

pub fn is_valid_state(state: &str) -> bool {
    (32..=512).contains(&state.len()) && state.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

/// A redirect that has the right form.
#[derive(Debug, PartialEq, Eq)]
pub struct Callback {
    /// Built anew under the listener's own origin, whatever the request says about its host.
    pub url: String,
    pub state: String,
}

impl Callback {
    /// Reads the target of a request. `origin` is the listener's own.
    pub fn read(target: &str, origin: &str, provider: Provider) -> Option<Self> {
        if !target.starts_with('/') || target.starts_with("//") || target.len() > MAX_TARGET_BYTES {
            return None;
        }
        let mut parts = target.split('%').skip(1).map(|part| part.as_bytes().get(..2));
        if !parts.all(|digits| digits.is_some_and(|digits| digits.iter().all(u8::is_ascii_hexdigit))) {
            return None;
        }
        let origin = Url::parse(origin).ok()?;
        let asked = origin.join(target).ok()?;
        if asked.path() != provider.path() || asked.query().is_some_and(|query| query.len() + 1 > MAX_QUERY_BYTES) {
            return None;
        }
        let all = |wanted: &str| -> Vec<String> {
            asked.query_pairs().filter(|(name, _)| name == wanted).map(|(_, value)| value.into_owned()).collect()
        };
        let (codes, states, errors) = (all("code"), all("state"), all("error"));
        // Not Organic also sends the learner back when they said no.
        let is_one = |values: &[String]| values.len() == 1 && !values[0].is_empty();
        let accepted = is_one(&codes) && errors.is_empty();
        let denied = provider == Provider::NotOrganic && is_one(&errors) && codes.is_empty();
        if !is_one(&states) || !(accepted || denied) {
            return None;
        }
        let mut url = origin.join(provider.path()).ok()?;
        url.query_pairs_mut().extend_pairs(asked.query_pairs());
        Some(Self { url: url.into(), state: states.into_iter().next()? })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Accepted,
    /// Belongs to another sign-in. The one that waits goes on waiting.
    Wrong,
    /// Used or too old.
    Over,
}

/// One sign-in. It is good for one callback.
pub struct Attempt {
    state: String,
    end: Instant,
    used: bool,
}

impl Attempt {
    pub fn new(state: String, now: Instant) -> Self {
        Self { state, end: now + ATTEMPT_LIMIT, used: false }
    }

    pub fn judge(&mut self, state: &str, now: Instant) -> Verdict {
        if self.used || now >= self.end {
            Verdict::Over
        } else if state != self.state {
            Verdict::Wrong
        } else {
            self.used = true;
            Verdict::Accepted
        }
    }
}

type Deliver = dyn Fn(String) + Send + Sync;

/// The app's side: at most one sign-in waits at a time.
pub struct SignIns {
    deliver: Arc<Deliver>,
    /// Grows with every new sign-in and every cancellation, so that a callback for an older one stops at once.
    current: Arc<AtomicU64>,
    preparing: AtomicUsize,
    listener: tokio::sync::Mutex<Option<JoinHandle<()>>>,
}

impl SignIns {
    /// `deliver` gets the address of an accepted callback.
    pub fn new(deliver: impl Fn(String) + Send + Sync + 'static) -> Self {
        Self {
            deliver: Arc::new(deliver),
            current: Arc::default(),
            preparing: AtomicUsize::new(0),
            listener: tokio::sync::Mutex::default(),
        }
    }

    /// Opens the listener for a new sign-in and ends the one before. False
    /// means that the browser cannot reach the app, and the learner is offered another way.
    pub async fn prepare(&self, state: &str, provider: &str) -> Result<bool> {
        let provider = Provider::named(provider).ok_or_else(|| told("Unsupported desktop OAuth provider."))?;
        if !is_valid_state(state) {
            return Err(told("Invalid OAuth callback state."));
        }
        if self.preparing.fetch_add(1, Ordering::SeqCst) >= MAX_PREPARING {
            self.preparing.fetch_sub(1, Ordering::SeqCst);
            return Ok(false);
        }
        let available = self.open(state, provider).await;
        self.preparing.fetch_sub(1, Ordering::SeqCst);
        Ok(available)
    }

    async fn open(&self, state: &str, provider: Provider) -> bool {
        let number = self.current.fetch_add(1, Ordering::SeqCst) + 1;
        let mut listener = self.listener.lock().await;
        close(listener.take()).await;
        if self.current.load(Ordering::SeqCst) != number {
            return false;
        }
        let Ok(socket) = TcpListener::bind((Ipv4Addr::LOCALHOST, provider.port())).await else { return false };
        let (deliver, current) = (self.deliver.clone(), self.current.clone());
        let deliver = move |url| {
            let is_current = current.load(Ordering::SeqCst) == number;
            if is_current {
                deliver(url);
            }
            is_current
        };
        *listener = Some(tokio::spawn(serve(socket, provider, state.to_owned(), deliver)));
        true
    }

    pub async fn cancel(&self) {
        self.current.fetch_add(1, Ordering::SeqCst);
        close(self.listener.lock().await.take()).await;
    }
}

/// Closes the port. Answers on their way to the browser still arrive.
async fn close(listener: Option<JoinHandle<()>>) {
    if let Some(listener) = listener {
        listener.abort();
        let _ = listener.await;
    }
}

struct SignIn {
    origin: String,
    provider: Provider,
    attempt: Mutex<Attempt>,
    /// False when the sign-in was cancelled in the meantime.
    deliver: Box<dyn Fn(String) -> bool + Send + Sync>,
}

/// Answers browsers on `listener` for as long as the sign-in may take.
pub async fn serve(
    listener: TcpListener,
    provider: Provider,
    state: String,
    deliver: impl Fn(String) -> bool + Send + Sync + 'static,
) {
    let Ok(address) = listener.local_addr() else { return };
    let sign_in = Arc::new(SignIn {
        origin: format!("http://{address}"),
        provider,
        attempt: Mutex::new(Attempt::new(state, Instant::now())),
        deliver: Box::new(deliver),
    });
    let places = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let _ = timeout(ATTEMPT_LIMIT, async {
        loop {
            match listener.accept().await {
                Ok((connection, _)) => {
                    let Ok(place) = places.clone().try_acquire_owned() else { continue };
                    let sign_in = sign_in.clone();
                    tokio::spawn(async move {
                        let _ = converse(connection, &sign_in).await;
                        drop(place);
                    });
                }
                // Too many open files, for example. Trying again at once would only keep the computer busy.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        }
    })
    .await;
}

/// One request and one answer.
async fn converse(mut connection: TcpStream, sign_in: &SignIn) -> io::Result<()> {
    let mut head = Vec::with_capacity(1024);
    let answer = loop {
        let mut part = [0; 1024];
        let room = part.len().min(MAX_HEAD_BYTES - head.len());
        let count = timeout(HEAD_LIMIT, connection.read(&mut part[..room])).await??;
        if count == 0 {
            return Ok(());
        }
        head.extend_from_slice(&part[..count]);
        match read_head(&head) {
            Head::Unfinished => {}
            Head::Broken => break Answer::refuse(400),
            Head::Whole(request) => break sign_in.answer(&request),
        }
    };
    connection.write_all(answer.to_string().as_bytes()).await?;
    connection.shutdown().await?;
    // Closing while the browser still sends would throw the answer away.
    let mut rest = [0; 1024];
    let _ = timeout(LINGER_LIMIT, async { while matches!(connection.read(&mut rest).await, Ok(1..)) {} }).await;
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
enum Head {
    Unfinished,
    Broken,
    Whole(Request),
}

#[derive(Debug, PartialEq, Eq)]
struct Request {
    method: String,
    target: String,
    has_body: bool,
}

fn read_head(bytes: &[u8]) -> Head {
    let mut headers = [httparse::EMPTY_HEADER; MAX_HEADERS];
    let mut request = httparse::Request::new(&mut headers);
    match request.parse(bytes) {
        Ok(httparse::Status::Partial) if bytes.len() < MAX_HEAD_BYTES => Head::Unfinished,
        Ok(httparse::Status::Complete(_)) => Head::Whole(Request {
            method: request.method.unwrap_or_default().to_owned(),
            target: request.path.unwrap_or_default().to_owned(),
            has_body: request.headers.iter().any(|header| {
                header.name.eq_ignore_ascii_case("transfer-encoding")
                    || (header.name.eq_ignore_ascii_case("content-length") && header.value != b"0")
            }),
        }),
        _ => Head::Broken,
    }
}

impl SignIn {
    fn answer(&self, request: &Request) -> Answer {
        if request.method != "GET" {
            return Answer { with_body: request.method != "HEAD", ..Answer::refuse(405) };
        }
        let callback = (!request.has_body).then(|| Callback::read(&request.target, &self.origin, self.provider));
        let Some(callback) = callback.flatten() else { return Answer::refuse(400) };
        let verdict = {
            let mut attempt = self.attempt.lock().unwrap_or_else(PoisonError::into_inner);
            attempt.judge(&callback.state, Instant::now())
        };
        match verdict {
            Verdict::Accepted if (self.deliver)(callback.url) => {
                Answer { status: 200, text: RECEIVED, with_body: true }
            }
            Verdict::Accepted => Answer::refuse(500),
            Verdict::Wrong => Answer::refuse(400),
            Verdict::Over => Answer { status: 410, text: ALREADY_USED, with_body: true },
        }
    }
}

const RECEIVED: &str =
    "Keating received the callback. Return to Keating to confirm sign-in; this window may now be closed.";
const NOT_ACCEPTED: &str = "Keating could not accept this callback. Return to Keating and try again.";
const ALREADY_USED: &str = "This sign-in callback was already used. Return to Keating.";

/// A fixed page. Nothing of the request is repeated in it.
struct Answer {
    status: u16,
    text: &'static str,
    with_body: bool,
}

impl Answer {
    fn refuse(status: u16) -> Self {
        Self { status, text: NOT_ACCEPTED, with_body: true }
    }
}

impl std::fmt::Display for Answer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self { status, text, with_body } = self;
        let (reason, title) = match status {
            200 => ("OK", "Return to Keating"),
            405 => ("Method Not Allowed", "Keating sign-in"),
            410 => ("Gone", "Keating sign-in"),
            500 => ("Internal Server Error", "Keating sign-in"),
            _ => ("Bad Request", "Keating sign-in"),
        };
        let page = format!(
            r#"<!doctype html><html lang="en"><meta charset="utf-8"><title>{title}</title><p>{text}</p></html>"#
        );
        let length = page.len();
        let allow = if *status == 405 { "allow: GET\r\n" } else { "" };
        write!(
            formatter,
            "HTTP/1.1 {status} {reason}\r\n\
             cache-control: no-store\r\n\
             connection: close\r\n\
             content-length: {length}\r\n\
             content-security-policy: default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'\r\n\
             content-type: text/html; charset=utf-8\r\n\
             referrer-policy: no-referrer\r\n\
             {allow}x-content-type-options: nosniff\r\n\r\n{}",
            if *with_body { &page } else { "" }
        )
    }
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc;

    use super::*;

    const STATE: &str = "0123456789abcdefghijklmnopqrstuv";

    struct Fixture {
        address: std::net::SocketAddr,
        delivered: mpsc::UnboundedReceiver<String>,
        listener: JoinHandle<()>,
    }

    /// A listener on a free port. `accept` is what the app's side answers to a delivery.
    async fn fixture(accept: bool) -> Fixture {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = socket.local_addr().unwrap();
        let (sender, delivered) = mpsc::unbounded_channel();
        let deliver = move |url| {
            sender.send(url).unwrap();
            accept
        };
        let listener = tokio::spawn(serve(socket, Provider::OpenAiCodex, STATE.into(), deliver));
        Fixture { address, delivered, listener }
    }

    async fn ask(address: std::net::SocketAddr, parts: &[&str]) -> String {
        let mut connection = TcpStream::connect(address).await.unwrap();
        for part in parts {
            // The listener may answer and close before the last part.
            let _ = connection.write_all(part.as_bytes()).await;
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let mut answer = String::new();
        let _ = connection.read_to_string(&mut answer).await;
        answer
    }

    fn redirect() -> String {
        format!("GET /auth/callback?code=c&state={STATE} HTTP/1.1\r\nHost: x\r\n\r\n")
    }

    #[tokio::test]
    async fn reads_a_request_that_arrives_in_pieces() {
        let mut fixture = fixture(true).await;
        let request = redirect();
        let (start, rest) = request.split_at(20);
        assert!(ask(fixture.address, &[start, rest]).await.starts_with("HTTP/1.1 200 OK\r\n"));
        let url = format!("http://{}/auth/callback?code=c&state={STATE}", fixture.address);
        assert_eq!(fixture.delivered.recv().await, Some(url));
    }

    #[tokio::test]
    async fn refuses_a_head_without_an_end() {
        let fixture = fixture(true).await;
        let long = format!("GET /auth/callback HTTP/1.1\r\nA: {}", "a".repeat(9_000));
        assert!(ask(fixture.address, &[&long]).await.starts_with("HTTP/1.1 400"));
        let many = format!("GET /auth/callback HTTP/1.1\r\n{}\r\n", "A: b\r\n".repeat(65));
        assert!(ask(fixture.address, &[&many]).await.starts_with("HTTP/1.1 400"));
        // One that sends nothing more is closed without an answer, and hinders nobody.
        let started = Instant::now();
        let silent = tokio::spawn(async move { ask(fixture.address, &["GET /auth"]).await });
        assert!(ask(fixture.address, &[&redirect()]).await.starts_with("HTTP/1.1 200"));
        assert_eq!(silent.await.unwrap(), "");
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[tokio::test]
    async fn says_so_when_the_sign_in_was_cancelled() {
        let mut fixture = fixture(false).await;
        assert!(ask(fixture.address, &[&redirect()]).await.starts_with("HTTP/1.1 500"));
        assert!(fixture.delivered.recv().await.is_some());
        fixture.listener.abort();
        let _ = fixture.listener.await;
        assert!(TcpStream::connect(fixture.address).await.is_err());
    }

    #[tokio::test]
    async fn an_answer_repeats_nothing_from_the_request() {
        let fixture = fixture(true).await;
        for method in ["GET", "HEAD", "PUT"] {
            let request = format!("{method} /auth/callback?code=c0de&state=5ta7e HTTP/1.1\r\nHost: evil\r\n\r\n");
            let answer = ask(fixture.address, &[&request]).await;
            assert!(!answer.contains("c0de") && !answer.contains("5ta7e") && !answer.contains("evil"), "{answer}");
            assert_eq!(answer.ends_with("\r\n\r\n"), method == "HEAD");
            assert_eq!(answer.contains("allow: GET\r\n"), method != "GET");
        }
    }

    /// This uses the real ports, so everything about them is in one test.
    #[tokio::test]
    async fn the_newest_sign_in_is_the_only_one() {
        let (sender, mut delivered) = mpsc::unbounded_channel();
        let sign_ins = SignIns::new(move |url| sender.send(url).unwrap());
        assert_eq!(sign_ins.prepare(STATE, "google").await, Err(told("Unsupported desktop OAuth provider.")));
        assert_eq!(sign_ins.prepare("short", "anthropic").await, Err(told("Invalid OAuth callback state.")));
        if !sign_ins.prepare(STATE, "anthropic").await.unwrap() {
            eprintln!("skipped: another program uses the port of the sign-in");
            return;
        }
        let address = (Ipv4Addr::LOCALHOST, Provider::Anthropic.port()).into();
        let other = "v".repeat(32);
        assert!(sign_ins.prepare(&other, "anthropic").await.unwrap(), "the port is free again at once");
        let request = |state: &str| format!("GET /callback?code=c&state={state} HTTP/1.1\r\nHost: x\r\n\r\n");
        assert!(ask(address, &[&request(STATE)]).await.starts_with("HTTP/1.1 400"));
        assert!(ask(address, &[&request(&other)]).await.starts_with("HTTP/1.1 200"));
        assert_eq!(delivered.recv().await.unwrap(), format!("http://{address}/callback?code=c&state={other}"));
        sign_ins.cancel().await;
        assert!(TcpStream::connect(address).await.is_err());

        // Another program has the port.
        let _taken = TcpListener::bind(address).await.unwrap();
        assert_eq!(sign_ins.prepare(STATE, "anthropic").await, Ok(false));
    }
}
