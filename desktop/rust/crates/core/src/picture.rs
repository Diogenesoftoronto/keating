//! Brings one picture that a lesson points to, after the learner asked for it. The address comes from an answer or
//! from somebody's file, so it is not trusted: it leads to no computer in the learner's own network, brings no more
//! than a few megabytes, and the site hears nothing about the lesson.

use std::time::Duration;

use reqwest::{Client, RequestBuilder, redirect};
use url::{Host, Url};

use crate::failure::{Failure, Result, told};

const MOST: usize = 10 * 1024 * 1024;
const LIMIT: Duration = Duration::from_secs(20);
const REDIRECTS: usize = 5;

const NOT_BROUGHT: &str = "Keating does not load pictures from this address.";
const TOO_LARGE: &str = "This picture is larger than 10 MB, so Keating does not load it.";

/// Names that lead to a computer nearby, or nowhere.
const NOT_PUBLIC: [&str; 7] = ["localhost", "local", "lan", "home", "internal", "invalid", "test"];

/// The site that a picture comes from, for the learner to read first. Nothing for an address that is never loaded.
pub fn site(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    let has_credentials = !url.username().is_empty() || url.password().is_some();
    let Some(Host::Domain(name)) = url.host() else { return None };
    let name = name.trim_end_matches('.');
    let (_, last) = name.rsplit_once('.')?;
    (url.scheme() == "https" && !has_credentials && !NOT_PUBLIC.contains(&last)).then(|| name.to_owned())
}

/// The bytes that the site sends. They need not be a picture.
pub async fn fetch(address: &str) -> Result<Vec<u8>> {
    if site(address).is_none() {
        return Err(told(NOT_BROUGHT));
    }
    let follow = redirect::Policy::custom(|step| {
        if step.previous().len() > REDIRECTS || site(step.url().as_str()).is_none() {
            step.error(NOT_BROUGHT)
        } else {
            step.follow()
        }
    });
    let client = Client::builder().https_only(true).referer(false).redirect(follow);
    let client = client.user_agent("Keating").timeout(LIMIT).build().map_err(Failure::hidden)?;
    receive(client.get(address)).await
}

async fn receive(request: RequestBuilder) -> Result<Vec<u8>> {
    let answer = request.send().await.and_then(reqwest::Response::error_for_status);
    let mut answer = answer.map_err(Failure::hidden)?;
    if answer.content_length().is_some_and(|length| length > MOST as u64) {
        return Err(told(TOO_LARGE));
    }
    let mut picture = Vec::new();
    while let Some(piece) = answer.chunk().await.map_err(Failure::hidden)? {
        if picture.len() + piece.len() > MOST {
            return Err(told(TOO_LARGE));
        }
        picture.extend_from_slice(&piece);
    }
    Ok(picture)
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt as _, AsyncWriteExt as _},
        net::TcpListener,
    };

    use super::*;

    #[test]
    fn only_public_sites_are_asked() {
        for (address, name) in [
            ("https://upload.wikimedia.org/a/tide.png", Some("upload.wikimedia.org")),
            ("https://Pictures.Example.com:8443/x?y=1#z", Some("pictures.example.com")),
            ("https://example.com./x", Some("example.com")),
            ("http://example.com/x.png", None),
            ("https://name:word@example.com/x.png", None),
            ("https://localhost/x.png", None),
            ("https://printer/x.png", None),
            ("https://printer.local/x.png", None),
            ("https://nas.home./x.png", None),
            ("https://127.0.0.1/x.png", None),
            ("https://192.168.1.1/x.png", None),
            ("https://2130706433/x.png", None),
            ("https://[::1]/x.png", None),
            ("https://pictures.invalid/x.png", None),
            ("file:///etc/passwd", None),
            ("data:image/png;base64,AA==", None),
            ("artifact:tide", None),
            ("", None),
        ] {
            assert_eq!(site(address).as_deref(), name, "{address}");
        }
    }

    /// Asks a server that answers with this.
    async fn ask(answer: Vec<u8>) -> (Result<Vec<u8>>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/tide.png", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut asked = vec![0; 4096];
            let length = socket.read(&mut asked).await.unwrap();
            // The client hangs up as soon as it has seen enough.
            let _ = socket.write_all(&answer).await;
            asked.truncate(length);
            String::from_utf8(asked).unwrap()
        });
        let client = Client::builder().no_proxy().user_agent("Keating").build().unwrap();
        let picture = receive(client.get(address)).await;
        (picture, server.await.unwrap())
    }

    #[tokio::test]
    async fn a_picture_arrives_and_the_site_learns_nothing_more() {
        let (picture, asked) = ask(b"HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\ntides".to_vec()).await;
        assert_eq!(picture.unwrap(), b"tides");
        let names = asked.lines().skip(1).filter_map(|line| line.split_once(':')).map(|(name, _)| name.to_lowercase());
        assert_eq!(names.collect::<Vec<_>>(), ["accept", "user-agent", "host"]);
    }

    #[tokio::test]
    async fn too_much_is_refused_whether_it_is_said_first_or_not() {
        let said = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n", MOST + 1);
        assert_eq!(ask(said.into_bytes()).await.0, Err(told(TOO_LARGE)));
        let mut silent = b"HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n".to_vec();
        silent.resize(silent.len() + MOST + 1, b'x');
        assert_eq!(ask(silent).await.0, Err(told(TOO_LARGE)));
    }

    #[tokio::test]
    async fn an_answer_without_a_picture_is_a_failure() {
        let (picture, _) = ask(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n".to_vec()).await;
        assert!(matches!(picture, Err(Failure::Hidden(_))));
        assert_eq!(fetch("https://127.0.0.1/x.png").await, Err(told(NOT_BROUGHT)));
    }
}
