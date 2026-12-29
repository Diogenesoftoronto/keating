//! Brings large files to this computer. A download that stopped goes on where
//! it was, and only exactly the right file is ever used.

use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::{Client, StatusCode, header};
use sha2::{Digest, Sha256};
use tokio::{fs, io::AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use super::catalogue::Asset;
use crate::{
    failure::{Failure, Result, told},
    random::to_hex,
};

const CONNECT_LIMIT: Duration = Duration::from_secs(30);
/// A connection that brings nothing for this long is given up; the next try resumes.
const SILENCE_LIMIT: Duration = Duration::from_secs(90);

pub const CANCELLED: &str = "Offline model download cancelled. Download again to resume.";
const INTERRUPTED: &str = "The download was interrupted. Download again to resume.";

/// For the servers that hold the models. It uses the proxy and the certificates of this computer.
pub fn client() -> Result<Client> {
    builder().https_only(true).build().map_err(Failure::hidden)
}

/// For a server on this computer, which no proxy can reach.
pub fn local_client() -> Result<Client> {
    builder().no_proxy().build().map_err(Failure::hidden)
}

fn builder() -> reqwest::ClientBuilder {
    // Does nothing when it was done before.
    #[cfg(target_os = "linux")]
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder().user_agent("Keating").connect_timeout(CONNECT_LIMIT)
}

pub fn partial(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".partial");
    name.into()
}

/// The size of a file, or 0 when there is none.
pub async fn size(path: &Path) -> Result<u64> {
    match fs::metadata(path).await {
        Ok(found) => Ok(found.len()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(Failure::file(&error)),
    }
}

pub async fn remove_file(path: &Path) -> Result<()> {
    match fs::remove_file(path).await {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(Failure::file(&error)),
        _ => Ok(()),
    }
}

pub async fn remove_folder(path: &Path) -> Result<()> {
    match fs::remove_dir_all(path).await {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(Failure::file(&error)),
        _ => Ok(()),
    }
}

/// The SHA-256 of a file, read on a thread of its own.
pub async fn hash(path: &Path, cancel: &CancellationToken) -> Result<String> {
    let (path, cancel) = (path.to_owned(), cancel.clone());
    let work = tokio::task::spawn_blocking(move || {
        let mut file = File::open(path).map_err(|error| Failure::file(&error))?;
        let mut digest = Sha256::new();
        let mut part = vec![0; 1024 * 1024];
        loop {
            if cancel.is_cancelled() {
                return Err(told(CANCELLED));
            }
            match file.read(&mut part).map_err(|error| Failure::file(&error))? {
                0 => return Ok(to_hex(&digest.finalize())),
                count => digest.update(&part[..count]),
            }
        }
    });
    work.await.map_err(Failure::hidden)?
}

pub async fn is_verified(path: &Path, asset: &Asset, cancel: &CancellationToken) -> Result<bool> {
    Ok(size(path).await? == asset.bytes && hash(path, cancel).await? == asset.sha256)
}

/// Downloads `asset` to `path`.
pub async fn fetch(client: &Client, asset: &Asset, path: &Path, cancel: &CancellationToken) -> Result<()> {
    let partial = partial(path);
    let mut have = size(&partial).await?;
    if have > asset.bytes {
        remove_file(&partial).await?;
        have = 0;
    }
    if have < asset.bytes {
        have = receive(client, asset, &partial, have, cancel).await?;
    }
    if have != asset.bytes {
        return Err(told(INTERRUPTED));
    }
    if !is_verified(&partial, asset, cancel).await? {
        remove_file(&partial).await?;
        return Err(told("The downloaded file is not the expected one. Download again to get a verified copy."));
    }
    if cancel.is_cancelled() {
        return Err(told(CANCELLED));
    }
    fs::rename(&partial, path).await.map_err(|error| Failure::file(&error))
}

/// Adds what is missing to the unfinished file and says how much there is now.
async fn receive(
    client: &Client,
    asset: &Asset,
    partial: &Path,
    mut have: u64,
    cancel: &CancellationToken,
) -> Result<u64> {
    let mut request = client.get(&asset.url).header(header::ACCEPT_ENCODING, "identity");
    if have > 0 {
        request = request.header(header::RANGE, format!("bytes={have}-"));
    }
    let unreachable = || told("The download server cannot be reached. Check the connection and try again.");
    let mut response = tokio::select! {
        () = cancel.cancelled() => return Err(told(CANCELLED)),
        response = tokio::time::timeout(SILENCE_LIMIT, request.send()) =>
            response.map_err(|_| unreachable())?.map_err(|_| unreachable())?,
    };
    match response.status() {
        StatusCode::PARTIAL_CONTENT => {
            let range = response.headers().get(header::CONTENT_RANGE).and_then(|range| range.to_str().ok());
            if range != Some(format!("bytes {have}-{}/{}", asset.bytes - 1, asset.bytes).as_str()) {
                return Err(told("The download server sent another part than the missing one. Try again later."));
            }
        }
        // The server does not resume, so the file begins again.
        StatusCode::OK => have = 0,
        status => {
            return Err(told(format!("The download failed (HTTP {}). Try again to resume.", status.as_u16())));
        }
    }
    let mut options = fs::OpenOptions::new();
    options.create(true);
    if have > 0 {
        options.append(true);
    } else {
        options.write(true).truncate(true);
    }
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(partial).await.map_err(|error| Failure::file(&error))?;
    let received = async {
        loop {
            // The file is only written between two parts, so what is there is always a correct beginning.
            let part = tokio::select! {
                () = cancel.cancelled() => return Err(told(CANCELLED)),
                part = tokio::time::timeout(SILENCE_LIMIT, response.chunk()) => part,
            };
            let Ok(Ok(part)) = part else { return Err(told(INTERRUPTED)) };
            let Some(part) = part else { return Ok(()) };
            if have + part.len() as u64 > asset.bytes {
                return Err(told("The download is larger than expected. Try again later."));
            }
            file.write_all(&part).await.map_err(|error| Failure::file(&error))?;
            have += part.len() as u64;
        }
    }
    .await;
    // Also after a failure: the next download starts from what is really on the disk.
    let kept = async {
        file.flush().await?;
        file.sync_all().await
    };
    let kept = kept.await.map_err(|error| Failure::file(&error));
    received.and(kept).map(|()| have)
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::mpsc,
    };

    use super::*;

    const CONTENT: &[u8] = b"a model that is short enough for a test";

    /// Answers every request with the next of `answers`, and reports the range each one asked for.
    async fn server(answers: Vec<String>) -> (Asset, mpsc::UnboundedReceiver<Option<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, ranges) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            for answer in answers {
                let (mut connection, _) = listener.accept().await.unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(connection.read_u8().await.unwrap());
                }
                let head = String::from_utf8(head).unwrap().to_lowercase();
                let range = head.lines().find_map(|line| line.strip_prefix("range: ")).map(str::to_owned);
                sender.send(range).unwrap();
                connection.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let sha256 = to_hex(&Sha256::digest(CONTENT));
        let url = format!("http://{address}/model");
        (Asset { file: "model".into(), url, bytes: CONTENT.len() as u64, sha256 }, ranges)
    }

    fn whole(content: &[u8], announced: usize) -> String {
        let content = String::from_utf8_lossy(content);
        format!("HTTP/1.1 200 OK\r\nContent-Length: {announced}\r\nConnection: close\r\n\r\n{content}")
    }

    fn part(from: usize, range: &str) -> String {
        let content = String::from_utf8_lossy(&CONTENT[from..]);
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: {range}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{content}",
            content.len()
        )
    }

    struct Fixture {
        folder: tempfile::TempDir,
        client: Client,
        cancel: CancellationToken,
    }

    impl Fixture {
        fn new() -> Self {
            Self {
                folder: tempfile::tempdir().unwrap(),
                client: local_client().unwrap(),
                cancel: CancellationToken::new(),
            }
        }

        fn path(&self) -> PathBuf {
            self.folder.path().join("model")
        }

        async fn fetch(&self, asset: &Asset) -> Result<()> {
            fetch(&self.client, asset, &self.path(), &self.cancel).await
        }

        fn partial(&self) -> Option<Vec<u8>> {
            std::fs::read(partial(&self.path())).ok()
        }
    }

    #[tokio::test]
    async fn goes_on_where_it_stopped() {
        let fixture = Fixture::new();
        let length = CONTENT.len();
        let (asset, mut ranges) =
            server(vec![whole(&CONTENT[..10], length), part(10, &format!("bytes 10-{}/{length}", length - 1))]).await;
        assert_eq!(fixture.fetch(&asset).await, Err(told(INTERRUPTED)));
        assert_eq!(fixture.partial().unwrap(), &CONTENT[..10]);
        assert!(!fixture.path().exists());
        fixture.fetch(&asset).await.unwrap();
        assert_eq!(std::fs::read(fixture.path()).unwrap(), CONTENT);
        assert_eq!(fixture.partial(), None);
        assert_eq!(ranges.recv().await, Some(None));
        assert_eq!(ranges.recv().await, Some(Some("bytes=10-".into())));
    }

    #[tokio::test]
    async fn begins_again_when_the_server_does_not_resume() {
        let fixture = Fixture::new();
        std::fs::write(partial(&fixture.path()), "something else").unwrap();
        let (asset, _ranges) = server(vec![whole(CONTENT, CONTENT.len())]).await;
        fixture.fetch(&asset).await.unwrap();
        assert_eq!(std::fs::read(fixture.path()).unwrap(), CONTENT);
    }

    #[tokio::test]
    async fn never_uses_a_wrong_file() {
        let fixture = Fixture::new();
        let mut changed = CONTENT.to_vec();
        changed[0] = b'A';
        let longer = [CONTENT, b"!"].concat();
        let (asset, _ranges) = server(vec![
            whole(&changed, changed.len()),
            whole(&longer, longer.len()),
            "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
        ])
        .await;
        let refusal = fixture.fetch(&asset).await.unwrap_err().to_string();
        assert!(refusal.contains("not the expected one"), "{refusal}");
        assert_eq!(fixture.partial(), None, "a wrong file does not hinder the next download");
        let refusal = fixture.fetch(&asset).await.unwrap_err().to_string();
        assert!(refusal.contains("larger than expected"), "{refusal}");
        std::fs::write(partial(&fixture.path()), &CONTENT[..5]).unwrap();
        let refusal = fixture.fetch(&asset).await.unwrap_err().to_string();
        assert_eq!(refusal, "The download failed (HTTP 503). Try again to resume.");
        assert_eq!(fixture.partial().unwrap(), &CONTENT[..5]);
        assert!(!fixture.path().exists());
    }

    #[tokio::test]
    async fn refuses_another_part_than_the_missing_one() {
        let fixture = Fixture::new();
        std::fs::write(partial(&fixture.path()), &CONTENT[..5]).unwrap();
        let (asset, _ranges) = server(vec![part(4, &format!("bytes 4-{}/{}", CONTENT.len() - 1, CONTENT.len()))]).await;
        assert!(fixture.fetch(&asset).await.is_err());
        assert_eq!(fixture.partial().unwrap(), &CONTENT[..5]);
    }

    #[tokio::test]
    async fn a_cancelled_download_keeps_what_it_has() {
        let fixture = Fixture::new();
        // The server announces more than it sends and then stays silent.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let asset = Asset { file: "model".into(), url, bytes: CONTENT.len() as u64, sha256: String::new() };
        let silent = tokio::spawn(async move {
            let (mut connection, _) = listener.accept().await.unwrap();
            let answer = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", CONTENT.len());
            connection.write_all(answer.as_bytes()).await.unwrap();
            connection.write_all(&CONTENT[..7]).await.unwrap();
            std::future::pending::<()>().await;
        });
        let cancel = async {
            while fixture.partial().is_none_or(|content| content.len() < 7) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            fixture.cancel.cancel();
        };
        let (outcome, ()) = tokio::join!(fixture.fetch(&asset), cancel);
        assert_eq!(outcome, Err(told(CANCELLED)));
        assert_eq!(fixture.partial().unwrap(), &CONTENT[..7]);
        silent.abort();
    }

    #[tokio::test]
    async fn an_unreachable_server_is_named_in_no_message() {
        let fixture = Fixture::new();
        let url = "http://127.0.0.1:1/model".to_owned();
        let asset = Asset { file: "model".into(), url, bytes: 1, sha256: String::new() };
        let refusal = fixture.fetch(&asset).await.unwrap_err().to_string();
        assert!(!refusal.contains("127.0.0.1"), "{refusal}");
    }
}
