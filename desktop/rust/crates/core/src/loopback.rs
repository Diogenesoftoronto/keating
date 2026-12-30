//! What the listeners of the app have in common. A browser on this computer sends one short request and gets one
//! answer. Whoever else connects cannot keep a listener busy for long.

use std::{io, sync::Arc, time::Duration};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};

const MAX_CONNECTIONS: usize = 32;
const MAX_HEAD_BYTES: usize = 8 * 1024;
const MAX_HEADERS: usize = 64;
/// A browser sends its request at once. An open connection without a whole one is closed.
const HEAD_LIMIT: Duration = Duration::from_secs(2);
/// It also takes the answer at once, since it runs on the same computer.
const ANSWER_LIMIT: Duration = Duration::from_secs(20);
const LINGER_LIMIT: Duration = Duration::from_secs(1);

#[derive(Debug, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    pub target: String,
    /// Whom the browser means to talk to. Nothing when it names nobody, or several.
    pub host: Option<String>,
    pub has_body: bool,
}

/// Answers for as long as it runs. `answer` gets nothing when what arrived is no request.
pub async fn serve(listener: TcpListener, answer: impl Fn(Option<Request>) -> Vec<u8> + Send + Sync + 'static) {
    let (answer, places) = (Arc::new(answer), Arc::new(Semaphore::new(MAX_CONNECTIONS)));
    loop {
        match listener.accept().await {
            Ok((connection, _)) => {
                let Ok(place) = places.clone().try_acquire_owned() else { continue };
                let answer = answer.clone();
                tokio::spawn(async move {
                    let _ = converse(connection, &*answer).await;
                    drop(place);
                });
            }
            // Too many open files, for example. Trying again at once would only keep the computer busy.
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
}

/// One request and one answer.
async fn converse(mut connection: TcpStream, answer: &impl Fn(Option<Request>) -> Vec<u8>) -> io::Result<()> {
    let request = timeout(HEAD_LIMIT, listen(&mut connection)).await??;
    timeout(ANSWER_LIMIT, connection.write_all(&answer(request))).await??;
    connection.shutdown().await?;
    // Closing while the browser still sends would throw the answer away.
    let mut rest = [0; 1024];
    let _ = timeout(LINGER_LIMIT, async { while matches!(connection.read(&mut rest).await, Ok(1..)) {} }).await;
    Ok(())
}

async fn listen(connection: &mut TcpStream) -> io::Result<Option<Request>> {
    let mut head = Vec::with_capacity(1024);
    loop {
        let mut part = [0; 1024];
        let room = part.len().min(MAX_HEAD_BYTES - head.len());
        let count = connection.read(&mut part[..room]).await?;
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        head.extend_from_slice(&part[..count]);
        match read_head(&head) {
            Head::Unfinished => {}
            Head::Broken => return Ok(None),
            Head::Whole(request) => return Ok(Some(request)),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Head {
    Unfinished,
    Broken,
    Whole(Request),
}

fn read_head(bytes: &[u8]) -> Head {
    let mut headers = [httparse::EMPTY_HEADER; MAX_HEADERS];
    let mut request = httparse::Request::new(&mut headers);
    match request.parse(bytes) {
        Ok(httparse::Status::Partial) if bytes.len() < MAX_HEAD_BYTES => Head::Unfinished,
        Ok(httparse::Status::Complete(_)) => {
            let mut hosts = request.headers.iter().filter(|header| header.name.eq_ignore_ascii_case("host"));
            let host = hosts.next().filter(|_| hosts.next().is_none());
            Head::Whole(Request {
                method: request.method.unwrap_or_default().to_owned(),
                target: request.path.unwrap_or_default().to_owned(),
                host: host.and_then(|header| String::from_utf8(header.value.to_vec()).ok()),
                has_body: request.headers.iter().any(|header| {
                    header.name.eq_ignore_ascii_case("transfer-encoding")
                        || (header.name.eq_ignore_ascii_case("content-length") && header.value != b"0")
                }),
            })
        }
        _ => Head::Broken,
    }
}
