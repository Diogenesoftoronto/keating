//! In the place of `llama-server`, for tests. The file that should hold the model says line by line what it does:
//! `loading` for so many milliseconds, `refuse` to start, `say` a piece of the answer, `fail` in the middle of it, or
//! `wait` until nobody listens any more. Beside that file it writes what it was given: `seen`, `asked`, and `left`
//! when somebody stopped listening.

use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process, thread,
    time::{Duration, Instant},
};

use serde_json::{Value, json};

fn main() -> io::Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args == ["--version"] {
        println!("version: 1 (fake)");
        return Ok(());
    }
    let value = |name| args.iter().skip_while(|arg| *arg != name).nth(1).cloned().unwrap_or_default();
    let model = value("-m");
    let script = fs::read_to_string(&model)?;
    let environment: Vec<_> = env::vars_os().map(|(name, _)| name.to_string_lossy().into_owned()).collect();
    let seen = json!({ "pid": process::id(), "args": args, "environment": environment });
    fs::write(format!("{model}.seen"), seen.to_string())?;
    if script.starts_with("refuse") {
        eprintln!("error: {model} does not fit into the memory");
        process::exit(1);
    }
    let loading = script.lines().find_map(|line| line.strip_prefix("loading ")?.parse().ok()).unwrap_or(0);
    let ready = Instant::now() + Duration::from_millis(loading);
    let key = env::var("LLAMA_API_KEY").map_err(io::Error::other)?;
    for connection in TcpListener::bind(format!("{}:{}", value("--host"), value("--port")))?.incoming() {
        let (connection, model, script) = (connection?, model.clone(), script.clone());
        let (key, alias) = (format!("Bearer {key}"), value("--alias"));
        thread::spawn(move || answer(connection, &model, &script, &key, &alias, ready));
    }
    Ok(())
}

fn answer(
    mut connection: TcpStream,
    model: &str,
    script: &str,
    key: &str,
    alias: &str,
    ready: Instant,
) -> io::Result<()> {
    let mut reader = BufReader::new(connection.try_clone()?);
    let (mut path, mut length, mut is_let_in) = (String::new(), 0, false);
    reader.read_line(&mut path)?;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line)?;
        match line.trim_end().split_once(": ") {
            Some((name, value)) if name.eq_ignore_ascii_case("authorization") => is_let_in = value == key,
            Some((name, value)) if name.eq_ignore_ascii_case("content-length") => length = value.parse().unwrap_or(0),
            Some(_) => {}
            None => break,
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    let is_question = path.starts_with("POST /v1/chat/completions ");
    let (status, content) = match () {
        () if !is_let_in => ("401 Unauthorized", String::new()),
        () if Instant::now() < ready => ("503 Service Unavailable", String::new()),
        () if is_question => ("200 OK", String::new()),
        () if path.starts_with("GET /v1/models ") => ("200 OK", json!({ "data": [{ "id": alias }] }).to_string()),
        () => ("404 Not Found", String::new()),
    };
    write!(connection, "HTTP/1.1 {status}\r\nConnection: close\r\n\r\n{content}")?;
    if status != "200 OK" || !is_question {
        return Ok(());
    }
    fs::write(format!("{model}.asked"), body)?;
    let mut send = |event: Value| write!(connection, "data: {event}\n\n");
    for line in script.lines() {
        match line.split_once(' ').unwrap_or((line, "")) {
            ("say", piece) => send(json!({ "choices": [{ "delta": { "content": piece } }] }))?,
            ("fail", _) => send(json!({ "error": { "message": format!("{model} is broken") } }))?,
            ("wait", _) => {
                while send(json!({ "choices": [{ "delta": {} }] })).is_ok() {
                    thread::sleep(Duration::from_millis(20));
                }
                return fs::write(format!("{model}.left"), "");
            }
            _ => {}
        }
    }
    write!(connection, "data: [DONE]\n\n")
}
