//! Shows what a tutor wrote in HTML in the learner's own browser, because this app draws none itself: a small server
//! that gives one document, on this computer only, at an address that nobody can guess.
//!
//! The document locks in what the tutor wrote (`desktop/contract/page`). This part takes care that nobody else gets to
//! read it. Whoever does not know the address gets the same empty answer to everything, and neither the address nor
//! the document is in a message or a log.

use std::{
    collections::VecDeque,
    net::Ipv4Addr,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use subtle::ConstantTimeEq as _;
use tokio::{net::TcpListener, sync::Notify, task::JoinHandle, time::timeout};

use crate::{
    failure::{Result, told},
    loopback::{self, Request},
    random,
};

/// An address that nobody has visited for this long stops working. Opening the page again makes a new one.
const IDLE_LIMIT: Duration = Duration::from_secs(30 * 60);
/// More at a time end the oldest. A page that the browser has already stays there.
const MAX_OPEN: usize = 8;

/// A whole page in HTML, and what the browser may let it do.
pub struct Document {
    pub html: String,
    /// The value of the header `Content-Security-Policy`.
    pub policy: &'static str,
}

/// The pages that the learner has opened. Their addresses end with this.
#[derive(Default)]
pub struct Pages(Mutex<VecDeque<JoinHandle<()>>>);

impl Pages {
    /// Gives a document an address of its own, for the learner's browser and nobody else.
    pub async fn show(&self, document: Document) -> Result<String> {
        self.show_until(document, IDLE_LIMIT).await
    }

    async fn show_until(&self, document: Document, idle: Duration) -> Result<String> {
        let closed = |_| told("Keating could not hand this page to your browser. Save it as a file and open the file.");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(closed)?;
        let host = listener.local_addr().map_err(closed)?.to_string();
        let path = format!("/{}", random::hex::<32>());
        let address = format!("http://{host}{path}");
        let visit = Arc::new(Notify::new());
        let visited = visit.clone();
        let page = write(&document);
        let answer = move |request: Option<Request>| {
            if !request.is_some_and(|request| is_for(&request, &host, &path)) {
                return NOTHING.to_vec();
            }
            visit.notify_one();
            page.clone()
        };
        let server = tokio::spawn(async move {
            tokio::select! {
                () = loopback::serve(listener, answer) => {}
                () = async { while timeout(idle, visited.notified()).await.is_ok() {} } => {}
            }
        });
        let mut open = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        open.retain(|server| !server.is_finished());
        open.push_back(server);
        if open.len() > MAX_OPEN {
            open.pop_front().inspect(JoinHandle::abort);
        }
        Ok(address)
    }
}

impl Drop for Pages {
    fn drop(&mut self) {
        self.0.get_mut().unwrap_or_else(PoisonError::into_inner).iter().for_each(JoinHandle::abort);
    }
}

/// A page of the web can make a browser ask here under another name (DNS rebinding), so the name has to be right too.
fn is_for(request: &Request, host: &str, path: &str) -> bool {
    request.method == "GET"
        && !request.has_body
        && request.host.as_deref() == Some(host)
        && request.target.as_bytes().ct_eq(path.as_bytes()).into()
}

const NOTHING: &[u8] =
    b"HTTP/1.1 404 Not Found\r\ncache-control: no-store\r\nconnection: close\r\ncontent-length: 0\r\n\r\n";

fn write(Document { html, policy }: &Document) -> Vec<u8> {
    format!(
        "HTTP/1.1 200 OK\r\n\
         cache-control: no-store\r\n\
         connection: close\r\n\
         content-length: {}\r\n\
         content-security-policy: {policy}; frame-ancestors 'none'\r\n\
         content-type: text/html; charset=utf-8\r\n\
         cross-origin-opener-policy: same-origin\r\n\
         cross-origin-resource-policy: same-origin\r\n\
         permissions-policy: camera=(), display-capture=(), geolocation=(), microphone=(), payment=(), usb=()\r\n\
         referrer-policy: no-referrer\r\n\
         x-content-type-options: nosniff\r\n\r\n{html}",
        html.len()
    )
    .into_bytes()
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpStream,
    };

    use super::*;

    fn document(html: &str) -> Document {
        Document { html: html.into(), policy: "default-src 'none'" }
    }

    /// Everything that comes back for these bytes, or nothing when nobody is there.
    async fn send(host: &str, bytes: &str) -> Option<String> {
        let mut connection = TcpStream::connect(host).await.ok()?;
        // The server may answer and close before everything is sent.
        let _ = connection.write_all(bytes.as_bytes()).await;
        let mut answer = String::new();
        let _ = connection.read_to_string(&mut answer).await;
        Some(answer)
    }

    fn parts(address: &str) -> (&str, &str) {
        let (host, _) = address.strip_prefix("http://").unwrap().split_once('/').unwrap();
        (host, &address["http://".len() + host.len()..])
    }

    async fn visit(address: &str) -> Option<String> {
        let (host, path) = parts(address);
        send(host, &format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n")).await
    }

    #[tokio::test]
    async fn the_address_gives_the_document_and_locks_it_in() {
        let pages = Pages::default();
        let address = pages.show(document("<p>Tides, high and løw</p>")).await.unwrap();
        let (host, path) = parts(&address);
        assert!(host.starts_with("127.0.0.1:") && path.len() == 65, "{address}");
        for _ in 0..2 {
            let answer = visit(&address).await.unwrap();
            let (head, body) = answer.split_once("\r\n\r\n").unwrap();
            assert_eq!(body, "<p>Tides, high and løw</p>");
            assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
            for header in [
                "content-security-policy: default-src 'none'; frame-ancestors 'none'",
                "content-length: 27",
                "cache-control: no-store",
                "referrer-policy: no-referrer",
                "x-content-type-options: nosniff",
                "cross-origin-opener-policy: same-origin",
            ] {
                assert!(head.split("\r\n").any(|line| line == header), "{header} is missing in {head}");
            }
            assert!(!head.contains("access-control"), "no other site may read it");
        }
    }

    #[tokio::test]
    async fn everybody_else_gets_the_same_empty_answer() {
        let pages = Pages::default();
        let address = pages.show(document("secret")).await.unwrap();
        let (host, path) = parts(&address);
        let port = host.split_once(':').unwrap().1;
        let other = if path.ends_with('0') { "1" } else { "0" };
        let near = format!("{}{other}", &path[..64]);
        let ask = |line: &str, headers: &str| format!("{line} HTTP/1.1\r\n{headers}\r\n");
        let right = format!("Host: {host}\r\n");
        let mut wrong = Vec::new();
        for target in ["/", "/favicon.ico", &near, &path[..64], &path.to_uppercase()] {
            wrong.push(ask(&format!("GET {target}"), &right));
        }
        for target in
            [format!("{path}/"), format!("{path}?a"), format!("/{path}"), format!("/.{path}"), address.clone()]
        {
            wrong.push(ask(&format!("GET {target}"), &right));
        }
        for name in [
            format!("localhost:{port}"),
            format!("rebound.example:{port}"),
            format!("{host}.rebound.example"),
            format!("127.0.0.1:{port}0"),
            "127.0.0.1".into(),
            format!("127.1:{port}"),
        ] {
            wrong.push(ask(&format!("GET {path}"), &format!("Host: {name}\r\n")));
        }
        wrong.push(ask(&format!("GET {path}"), ""));
        wrong.push(ask(&format!("GET {path}"), &format!("{right}Host: rebound.example\r\n")));
        for method in ["HEAD", "POST", "PUT", "OPTIONS", "get"] {
            wrong.push(ask(&format!("{method} {path}"), &right));
        }
        wrong.push(ask(&format!("GET {path}"), &format!("{right}Content-Length: 4\r\n")) + "body");
        wrong.push("nonsense\r\n\r\n".into());
        wrong.push(format!("GET {path} HTTP/1.1\r\n{right}A: {}", "a".repeat(9_000)));
        wrong.push(ask(&format!("GET {path}"), &format!("{right}{}", "A: b\r\n".repeat(64))));
        let nothing = std::str::from_utf8(NOTHING).unwrap();
        for request in &wrong {
            assert_eq!(send(host, request).await.as_deref(), Some(nothing), "{request}");
        }
        assert!(visit(&address).await.unwrap().ends_with("secret"), "the right visitor still gets it");
    }

    #[tokio::test]
    async fn a_visitor_who_says_little_hinders_nobody() {
        let pages = Pages::default();
        let address = pages.show(document("page")).await.unwrap();
        let (host, path) = parts(&address);
        let started = Instant::now();
        let mut slow = TcpStream::connect(host).await.unwrap();
        slow.write_all(format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nA: ").as_bytes()).await.unwrap();
        assert!(visit(&address).await.unwrap().ends_with("page"));
        // A letter now and then does not keep the connection.
        let (mut reader, mut writer) = slow.into_split();
        let writing = tokio::spawn(async move {
            while writer.write_all(b"a").await.is_ok() {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        });
        let mut answer = Vec::new();
        let _ = reader.read_to_end(&mut answer).await;
        assert!(answer.is_empty() && started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        writing.abort();
    }

    #[tokio::test]
    async fn a_page_does_not_give_another() {
        let pages = Pages::default();
        let (one, two) = (pages.show(document("one")).await.unwrap(), pages.show(document("two")).await.unwrap());
        let ((host, path), (other_host, other_path)) = (parts(&one), parts(&two));
        assert!(host != other_host && path != other_path);
        let crossed = send(host, &format!("GET {other_path} HTTP/1.1\r\nHost: {host}\r\n\r\n")).await.unwrap();
        assert!(crossed.starts_with("HTTP/1.1 404"), "{crossed}");
        assert!(visit(&one).await.unwrap().ends_with("one") && visit(&two).await.unwrap().ends_with("two"));
    }

    #[tokio::test]
    async fn an_address_ends_after_a_time_without_a_visit() {
        let pages = Pages::default();
        let address = pages.show_until(document("page"), Duration::from_millis(600)).await.unwrap();
        for _ in 0..3 {
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert!(visit(&address).await.is_some(), "a visit makes it last longer");
        }
        // Somebody who only tries does not.
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let _ = send(parts(&address).0, "GET / HTTP/1.1\r\nHost: x\r\n\r\n").await;
        }
        assert_eq!(visit(&address).await, None);
    }

    #[tokio::test]
    async fn addresses_end_with_the_app_and_when_there_are_too_many() {
        let pages = Pages::default();
        let mut addresses = Vec::new();
        for number in 0..=MAX_OPEN {
            addresses.push(pages.show(document(&number.to_string())).await.unwrap());
        }
        tokio::task::yield_now().await;
        assert_eq!(visit(&addresses[0]).await, None);
        assert!(visit(&addresses[1]).await.unwrap().ends_with('1'));
        drop(pages);
        tokio::task::yield_now().await;
        for address in &addresses {
            assert_eq!(visit(address).await, None);
        }
    }
}
