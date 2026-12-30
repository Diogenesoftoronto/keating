//! The keeper with small stand-ins for the host, which end or fail when they are told to, and with the real one.

use std::{fs, path::Path, time::Duration};

use keating_core::{
    environment::{self, Environment},
    failure::{Result, told},
    folders::{DataFolder, Resources},
    host::Settings,
};
use keating_store::{
    keeper::{Keeper, Patience, Plan, Service},
    writer::{Change, Writer},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::time::{Instant, sleep};

/// Speaks the host's language, writes down what it is asked, and misbehaves as the names of the keys say.
const FAKE: &str = r#"
const fs = require("node:fs");
const { HOME, BEHAVE = "" } = process.env;
const log = (line) => fs.appendFileSync(HOME + "/log", line + "\n");
const say = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const first = (name) => { try { fs.writeFileSync(HOME + "/" + name, "", { flag: "wx" }); return true; } catch { return false; } };
log("start " + process.pid);
if (BEHAVE === "ends") process.exit(1);
say({ event: "host.ready", payload: { version: BEHAVE === "newer" ? 2 : 1 } });
let taken = Number(process.env.TAKEN ?? 0);
function answer({ id, method, params }) {
  const done = (result) => say({ id, ok: true, result });
  const refuse = (message) => say({ id, ok: false, error: { message } });
  if (method !== "store.get" || params.key.includes("once")) log(method + (params.environment ? " " + params.environment.NITRO_PORT : ""));
  switch (method) {
    case "store.open": return BEHAVE.startsWith("refuse ") ? refuse(BEHAVE.slice(7)) : done({ peers: 0, writableLength: 7, topicHex: "ab" });
    case "store.get":
      if (params.key === "crash" || (params.key === "crash once" && first("crashed"))) process.exit(7);
      if (params.key === "hang once" && first("hung")) return;
      if (params.key === "stats") say({ event: "store.stats", payload: { peers: 3, writableLength: 9, topicHex: "ab" } });
      if (params.key === "server") say({ event: "server.exit", payload: { code: 1 } });
      if (params.key === "full") return refuse("IO error: No space left on device: /home/learner/p2p/db/000004.log");
      if (params.key === "secret") return refuse("EACCES /home/learner/p2p");
      return done(params.key + "\ud83c");
    case "server.start":
      if (taken-- > 0) return refuse("The server's port is already in use.");
      return done({ origin: "http://127.0.0.1:" + params.environment.NITRO_PORT });
    case "close": process.exit(0);
    default: done();
  }
}
let rest = "";
process.stdin.setEncoding("utf8").on("data", (text) => { const lines = (rest + text).split("\n"); rest = lines.pop(); lines.forEach((line) => answer(JSON.parse(line))); });
process.stdin.on("end", () => { log("alone"); process.exit(0); });
"#;

struct Fake {
    folder: TempDir,
    keeper: Keeper,
}

impl Fake {
    fn new(variables: &[(&str, &str)]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("host.js"), FAKE).unwrap();
        let mut environment = environment::inherited(&environment::own());
        environment.insert("HOME".into(), folder.path().into());
        environment.extend(variables.iter().map(|(name, value)| (name.into(), value.into())));
        let mut plan = plan(folder.path());
        plan.host = Settings { node: "node".into(), script: folder.path().join("host.js"), environment };
        plan.patience = Patience {
            starts: 4,
            within: Duration::from_secs(3),
            pause: Duration::from_millis(5),
            store_answer: Duration::from_millis(1_500),
        };
        Self { keeper: Keeper::new(plan), folder }
    }

    async fn get(&self, key: &str) -> Result<String> {
        self.keeper.ask(Service::Store, "get", &json!({ "storeName": "s", "key": key })).await
    }

    /// What the hosts wrote down, without the numbers of their processes.
    fn log(&self) -> Vec<String> {
        let log = fs::read_to_string(self.folder.path().join("log")).unwrap_or_default();
        log.lines().map(|line| if line.starts_with("start ") { "start" } else { line }.to_owned()).collect()
    }

    fn processes(&self) -> Vec<u32> {
        let log = fs::read_to_string(self.folder.path().join("log")).unwrap_or_default();
        log.lines().filter_map(|line| line.strip_prefix("start ")?.parse().ok()).collect()
    }

    async fn until_log_is(&self, expected: &[&str]) {
        let start = Instant::now();
        while self.log() != expected {
            assert!(start.elapsed() < Duration::from_secs(20), "{:?} is not {expected:?}", self.log());
            sleep(Duration::from_millis(10)).await;
        }
    }
}

fn plan(folder: &Path) -> Plan {
    let resources = Resources::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist"));
    let mut plan = Plan::new(&resources, DataFolder::open(&folder.join("data")).unwrap(), Environment::new());
    plan.host.environment = environment::host(&environment::own());
    plan.is_shared = false;
    plan
}

#[tokio::test]
async fn a_question_survives_the_end_of_the_host() {
    let fake = Fake::new(&[]);
    assert_eq!(fake.log(), Vec::<String>::new(), "nothing starts before it is needed");
    assert_eq!(fake.get("a").await, Ok("a\u{fffd}".to_owned()), "half an emoji does not lose the answer");
    fake.keeper.open(Service::Needle).await.unwrap();
    assert_eq!(fake.get("crash once").await, Ok("crash once\u{fffd}".to_owned()));
    let opened = ["start", "store.open", "needle.open", "store.get"];
    assert_eq!(fake.log(), [&opened[..], &opened[..]].concat(), "everything is open again");

    // What ends every host is not asked for ever.
    assert!(fake.get("crash").await.is_err());
    assert_eq!(fake.get("b").await, Ok("b\u{fffd}".to_owned()));
    fake.keeper.close().await;
}

#[tokio::test]
async fn a_host_that_ends_by_itself_comes_back_unasked() {
    let fake = Fake::new(&[]);
    fake.keeper.open(Service::Store).await.unwrap();
    end(fake.processes()[0]);
    fake.until_log_is(&["start", "store.open", "start", "store.open"]).await;
    let stats = fake.keeper.stats();
    assert_eq!((stats.borrow().peers, stats.borrow().writable_length), (0, 7));
    fake.get("stats").await.unwrap();
    assert_eq!((stats.borrow().peers, stats.borrow().writable_length), (3, 9));
    fake.keeper.close().await;
}

async fn gives_up_for_a_while(behaviour: &str) {
    let fake = Fake::new(&[("BEHAVE", behaviour)]);
    for _ in 0..4 {
        assert!(!is_told(&fake.get("a").await));
    }
    let refusal = fake.get("a").await;
    assert!(is_told(&refusal) && fake.processes().len() == 4, "{refusal:?}");
    sleep(Duration::from_secs(3)).await;
    assert!(!is_told(&fake.get("a").await) && fake.processes().len() == 5, "it may try again later");
}

#[tokio::test]
async fn gives_up_on_a_host_that_does_not_stay() {
    gives_up_for_a_while("ends").await;
}

#[tokio::test]
async fn gives_up_on_a_host_from_another_version() {
    gives_up_for_a_while("newer").await;
}

fn is_told(answer: &Result<String>) -> bool {
    matches!(answer, Err(failure) if failure.to_string().contains("Close Keating and open it again"))
}

#[tokio::test]
async fn the_server_finds_a_port_and_keeps_it() {
    let fake = Fake::new(&[("TAKEN", "2")]);
    let origin = fake.keeper.server().await.unwrap();
    assert_eq!(fake.keeper.server().await.as_ref(), Ok(&origin));
    let ports: Vec<_> =
        fake.log().iter().filter_map(|line| Some(line.strip_prefix("server.start ")?.to_owned())).collect();
    assert_eq!(ports.len(), 3, "two were taken");
    assert_eq!(origin, format!("http://127.0.0.1:{}", ports[2]));
    // Only the server ended: it comes back alone, at the same address.
    let last = format!("server.start {}", ports[2]);
    let mut log = fake.log();
    fake.get("server").await.unwrap();
    log.extend(["store.open".to_owned(), last]);
    fake.until_log_is(&log.iter().map(String::as_str).collect::<Vec<_>>()).await;
    assert_eq!(fake.processes().len(), 1);
    assert_eq!(fake.keeper.server().await, Ok(origin));
    fake.keeper.close().await;
}

#[tokio::test]
async fn a_host_that_hangs_is_replaced() {
    let fake = Fake::new(&[]);
    assert_eq!(fake.get("hang once").await, Ok("hang once\u{fffd}".to_owned()));
    assert!(!is_running(fake.processes()[0]) && fake.processes().len() == 2);
    fake.keeper.close().await;
}

#[tokio::test]
async fn close_leaves_nothing_behind() {
    let fake = Fake::new(&[]);
    fake.keeper.open(Service::Store).await.unwrap();
    let host = fake.processes()[0];
    let (waiting, ()) = tokio::join!(fake.get("hang once"), async {
        sleep(Duration::from_millis(100)).await;
        fake.keeper.close().await;
    });
    assert!(waiting.is_err());
    assert!(!is_running(host));
    // A host's exit can wake the recovery task as the runtime shuts down. A
    // closed keeper must answer on the first poll, without spawning work.
    let closed = tokio::select! {
        biased;
        result = fake.get("a") => result,
        () = std::future::ready(()) => panic!("a closed keeper scheduled more work"),
    };
    assert_eq!(closed, Err(told("Keating is closing.")));
    assert_eq!(fake.processes().len(), 1);

    // An app that forgets to close does not leave the host behind either.
    let fake = Fake::new(&[]);
    fake.keeper.open(Service::Store).await.unwrap();
    let Fake { folder, keeper } = fake;
    drop(keeper);
    let start = Instant::now();
    while !fs::read_to_string(folder.path().join("log")).unwrap().ends_with("alone\n") {
        assert!(start.elapsed() < Duration::from_secs(20));
        sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn whoever_goes_away_in_the_middle_leaves_nothing_half_open() {
    let fake = Fake::new(&[]);
    for wait in [0, 1, 5, 20, 40, 60] {
        let _ = tokio::time::timeout(Duration::from_millis(wait), fake.get("a")).await;
    }
    assert_eq!(fake.get("a").await, Ok("a\u{fffd}".to_owned()));
    assert_eq!(fake.log(), ["start", "store.open"]);
    fake.keeper.close().await;
}

#[tokio::test]
async fn says_what_a_learner_can_do_and_names_no_file() {
    for (words, sentence) in [
        ("refuse File descriptor could not be locked", "already open"),
        (
            "refuse IO error: While lock file: /home/learner/p2p/db/LOCK: Resource temporarily unavailable",
            "already open",
        ),
        ("refuse IO error: No space left on device: While appending", "disk is full"),
        ("refuse CURRENT file corrupted /home/learner", "cannot open your saved lessons"),
        ("refuse EACCES: permission denied, mkdir '/home/learner/p2p'", "cannot open your saved lessons"),
    ] {
        let fake = Fake::new(&[("BEHAVE", words)]);
        let failure = fake.get("a").await.unwrap_err();
        let shown = failure.for_learner("general");
        assert!(shown.contains(sentence) && !shown.contains("/home"), "{words}: {shown}");
        fake.keeper.close().await;
    }
    let fake = Fake::new(&[]);
    assert!(fake.get("full").await.unwrap_err().for_learner("general").contains("disk is full"));
    assert_eq!(fake.get("secret").await.unwrap_err().for_learner("general"), "general");
    fake.keeper.close().await;
}

/// With the host that comes with the app, when it has been built.
#[tokio::test]
async fn the_real_store_is_opened_by_one_app_at_a_time() {
    let folder = tempfile::tempdir().unwrap();
    if !plan(folder.path()).host.script.exists() {
        eprintln!("skipped: desktop/dist/host was not built");
        return;
    }
    let one = Keeper::new(plan(folder.path()));
    let lesson = json!({ "title": "Tides", "text": "one\u{2028}two\n🌊", "steps": [1, 0.1, null] });
    let place = |key: &str| json!({ "storeName": "sessions", "key": key });
    let mutation = json!({ "type": "put", "store": "sessions", "key": "s", "value": lesson });
    one.ask::<()>(Service::Store, "batch", &json!({ "mutations": [mutation] })).await.unwrap();
    assert!(one.stats().borrow().topic_hex.len() == 64);

    let other = Keeper::new(plan(folder.path()));
    let refusal = other.ask::<Value>(Service::Store, "get", &place("s")).await;
    assert_eq!(refusal, Err(told("Keating is already open. Close its other window, then try again.")));
    one.restart().await.unwrap();
    assert_eq!(one.ask::<Value>(Service::Store, "get", &place("s")).await, Ok(lesson.clone()));
    one.close().await;
    assert_eq!(other.ask::<Value>(Service::Store, "get", &place("s")).await, Ok(lesson));
    assert_eq!(other.ask::<Value>(Service::Store, "get", &place("t")).await, Ok(Value::Null));

    // More at once than the host reads in one line.
    let writer = Writer::new(other.clone(), folder.path().to_owned());
    let picture = "x".repeat(9 << 20);
    let changes = (0..4).map(|number| Change::put("pictures", number.to_string(), &picture).unwrap());
    writer.write(changes.collect()).await.unwrap();
    assert_eq!(writer.read_all::<String>("pictures").await.unwrap().len(), 4);
    other.close().await;
}

#[cfg(unix)]
fn end(process: u32) {
    std::process::Command::new("kill").args(["-9", &process.to_string()]).status().unwrap();
}

#[cfg(unix)]
fn is_running(process: u32) -> bool {
    std::process::Command::new("kill").args(["-0", &process.to_string()]).output().unwrap().status.success()
}

#[cfg(windows)]
fn end(process: u32) {
    std::process::Command::new("taskkill").args(["/F", "/PID", &process.to_string()]).status().unwrap();
}

#[cfg(windows)]
fn is_running(process: u32) -> bool {
    let list = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {process}")]).output().unwrap();
    String::from_utf8_lossy(&list.stdout).contains(&process.to_string())
}
