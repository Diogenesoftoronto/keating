//! A computer for tests and photographs on which the offline tutors can run: small files under the real names, a
//! server that has them for download, and a shell script in the place of the program that runs them.

use std::{
    collections::HashMap,
    fs, io,
    net::SocketAddr,
    path::Path,
    process::Command,
    sync::{Arc, Mutex, PoisonError},
};

use serde_json::json;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
};

use super::{
    Offline, Settings,
    bonsai::target,
    catalogue::{Asset, CATALOGUE, Catalogue},
    download::local_client,
};
use crate::{environment, random::to_hex};

/// What the download server has under each name, and where each of the downloads began.
#[derive(Default)]
struct Shelf {
    files: HashMap<String, Arc<[u8]>>,
    begun: Vec<(String, usize)>,
}

pub struct FakeOffline {
    folder: TempDir,
    catalogue: Catalogue,
    /// Of this computer, in bytes.
    pub memory: u64,
    address: SocketAddr,
    shelf: Arc<Mutex<Shelf>>,
    limit: watch::Sender<usize>,
}

impl FakeOffline {
    /// The two small tutors answer every question with `answer`.
    pub async fn start(answer: &str) -> io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let (limit, limits) = watch::channel(usize::MAX);
        let mut fake = Self {
            folder: tempfile::tempdir()?,
            catalogue: CATALOGUE.clone(),
            memory: 16_000_000_000,
            address: listener.local_addr()?,
            shelf: Arc::default(),
            limit,
        };
        let mut catalogue = CATALOGUE.clone();
        let bonsai = &mut catalogue.bonsai;
        bonsai.runtimes = [(target(), bonsai.runtimes["linux:x64:cpu"].clone())].into();
        let assets = catalogue.lite_rt.values_mut().map(|model| &mut model.asset);
        for asset in assets.chain(bonsai.runtimes.values_mut()).chain([&mut bonsai.model, &mut bonsai.projector]) {
            // A thousandth of the real size, so that 1.55 GB become 1.55 MB.
            fake.publish(asset, vec![b'.'; asset.bytes as usize / 1000]);
        }
        fake.catalogue = catalogue;
        fake.says(answer)?;
        fake.runs(r#"cat > "$dir/asked"; cat "$dir/answer""#)?;
        let shelf = fake.shelf.clone();
        tokio::spawn(async move {
            while let Ok((connection, _)) = listener.accept().await {
                // A download that was paused ends in the middle.
                tokio::spawn(send(connection, shelf.clone(), limits.clone()));
            }
        });
        Ok(fake)
    }

    fn publish(&self, asset: &mut Asset, content: Vec<u8>) {
        asset.url = format!("http://{}/{}", self.address, asset.file);
        asset.bytes = content.len() as u64;
        asset.sha256 = to_hex(&Sha256::digest(&content));
        lock(&self.shelf).files.insert(asset.file.clone(), content.into());
    }

    pub fn says(&self, answer: &str) -> io::Result<()> {
        fs::write(self.folder().join("answer"), json!({ "content": answer }).to_string())
    }

    /// What the program does with a question, in the language of the shell. `$dir` is the folder of this computer.
    pub fn runs(&self, script: &str) -> io::Result<()> {
        let probe = format!(r#"[ "$1" = --probe ] && {{ echo {}; exit; }}"#, CATALOGUE.runner.identity);
        let (text, program) = (self.folder().join("script"), self.folder().join("keating-offline"));
        fs::write(&text, format!("#!/bin/sh\n{probe}\ndir=$(dirname \"$0\")\n{script}\n"))?;
        // Written by another process: a program that is still open for writing somewhere here does not start.
        run(Command::new("install").args(["-m", "700"]).args([text, program]))
    }

    /// Puts `program` in the place of `llama-server`. It finds `script` in the file that should hold the model.
    pub fn serves(&mut self, program: &Path, script: &str) -> io::Result<()> {
        let (pack, archive) = (self.folder().join("pack"), self.folder().join("pack.tar.gz"));
        fs::create_dir_all(pack.join("llama"))?;
        fs::copy(program, pack.join("llama/llama-server"))?;
        run(Command::new("tar").arg("-czf").arg(&archive).arg("-C").arg(&pack).arg("llama"))?;
        let mut bonsai = self.catalogue.bonsai.clone();
        for runtime in bonsai.runtimes.values_mut() {
            self.publish(runtime, fs::read(&archive)?);
        }
        self.publish(&mut bonsai.model, script.into());
        self.catalogue.bonsai = bonsai;
        Ok(())
    }

    /// As when the app starts on this computer.
    pub fn open(&self) -> Offline {
        let place = |name| self.folder().join(name);
        let settings = Settings {
            folder: place("offline-tutor"),
            runner: place("keating-offline"),
            bundled: place("bundled"),
            environment: environment::own(),
        };
        let client = local_client().expect("a client for this computer");
        Offline::with(&self.catalogue, settings, client.clone(), client, self.memory)
    }

    pub fn folder(&self) -> &Path {
        self.folder.path()
    }

    /// Downloads stop after so many bytes of a file and wait there.
    pub fn send_only(&self, bytes: usize) {
        self.limit.send_replace(bytes);
    }

    /// The files that were asked for, each with the byte where the download began.
    pub fn downloads(&self) -> Vec<(String, usize)> {
        lock(&self.shelf).begun.clone()
    }

    /// What the program was given to read with the last question.
    pub fn asked(&self) -> String {
        fs::read_to_string(self.folder().join("asked")).unwrap_or_default()
    }
}

fn lock(shelf: &Mutex<Shelf>) -> std::sync::MutexGuard<'_, Shelf> {
    shelf.lock().unwrap_or_else(PoisonError::into_inner)
}

fn run(command: &mut Command) -> io::Result<()> {
    let ended = command.status()?;
    if ended.success() { Ok(()) } else { Err(io::Error::other(format!("{command:?} failed: {ended}"))) }
}

async fn send(
    mut connection: TcpStream,
    shelf: Arc<Mutex<Shelf>>,
    mut limits: watch::Receiver<usize>,
) -> io::Result<()> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        head.push(connection.read_u8().await?);
    }
    let head = String::from_utf8_lossy(&head);
    let name = head.split(' ').nth(1).unwrap_or_default().trim_start_matches('/');
    let range = head.lines().find_map(|line| line.strip_prefix("range: bytes=")?.strip_suffix('-')?.parse().ok());
    let from = range.unwrap_or(0);
    let content = {
        let mut shelf = lock(&shelf);
        shelf.begun.push((name.to_owned(), from));
        shelf.files.get(name).cloned()
    };
    let Some(content) = content else { return connection.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n").await };
    let all = content.len();
    let status = match range {
        Some(_) => format!("206 Partial Content\r\nContent-Range: bytes {from}-{}/{all}", all - 1),
        None => "200 OK".into(),
    };
    let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", all - from);
    connection.write_all(head.as_bytes()).await?;
    let mut sent = from;
    while sent < all {
        let limit = *limits.wait_for(|limit| *limit > sent).await.map_err(io::Error::other)?;
        let end = all.min(limit).min(sent + 65_536);
        connection.write_all(&content[sent..end]).await?;
        sent = end;
    }
    Ok(())
}
