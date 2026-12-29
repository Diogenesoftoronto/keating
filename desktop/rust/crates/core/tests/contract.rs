//! Holds this app to the cases in `desktop/contract/cases`, which the Electron
//! app passes too. A whole file of cases is one test, and every case that went
//! wrong is named.

mod support;

use std::{collections::BTreeMap, path::Path};

use keating_core::{
    environment::{self, Environment},
    failure::Result,
    links,
    offline::{
        catalogue::CATALOGUE,
        request::{Attachment, Conversation, LabelRequest, Part, TutorRequest, answer_text, read_scores},
    },
    safe_storage,
    vault::{Document, Vault, check_id, check_value},
};
use serde_json::{Value, json};
use support::{cases, expand, list, matches, short, text};

#[track_caller]
fn expect_none(problems: impl IntoIterator<Item = String>) {
    let problems: Vec<_> = problems.into_iter().collect();
    assert!(problems.is_empty(), "{} cases went wrong:\n{}", problems.len(), problems.join("\n"));
}

/// What happened, in the words of the case files.
fn outcome(result: Result<Value>) -> Value {
    match result {
        Ok(result) => json!({ "result": result }),
        Err(error) => json!({ "error": error.to_string() }),
    }
}

#[test]
fn addresses_for_the_browser() {
    let file = cases("navigation");
    let app = text(&file["appOrigin"]);
    // This app shows no page, so the addresses of the web app's own pages mean nothing here.
    let is_page = |item: &&Value| item["to"] == "app" || text(&item["url"]).starts_with(app);
    let items = list(&file["navigate"]).iter().chain(list(&file["newWindow"])).filter(|item| !is_page(item));
    expect_none(items.filter_map(|item| {
        let found = links::for_browser(text(&item["url"])).unwrap_or_else(|| "refuse".into());
        (found != text(&item["to"])).then(|| format!("{item}: {found}"))
    }));
}

#[test]
fn names_and_contents_of_credentials() {
    let file = cases("credentials");
    let wrong = |items: &Value, field: &str, check: fn(&str) -> Result<()>| {
        let is_wrong = |item: &&Value| {
            // Something that is not a text is refused before it gets here.
            let accepted = expand(&item[field]).as_str().is_some_and(|text| check(text).is_ok());
            accepted != (item["valid"] == true)
        };
        list(items).iter().filter(is_wrong).map(short).collect::<Vec<_>>()
    };
    expect_none([wrong(&file["ids"], "id", check_id), wrong(&file["values"], "value", check_value)].concat());
}

fn write_private(path: &Path, content: &str) {
    std::fs::write(path, content).unwrap();
    #[cfg(unix)]
    set_mode(path, 0o600);
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
}

#[test]
fn the_credential_file() {
    let file = cases("vault");
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("credentials.v1.json");
    let key = safe_storage::Key::linux(b"password");
    expect_none(list(&file["documents"]).iter().filter_map(|item| {
        let mut content = item["text"].as_str().map_or_else(|| expand(&item["document"]).to_string(), str::to_owned);
        while (content.len() as u64) < item["padTo"].as_u64().unwrap_or(0) {
            content.push(' ');
        }
        write_private(&path, &content);
        let vault = Vault::new(path.clone());
        let found = vault.ids().map(|mut ids| {
            ids.sort();
            if item.get("count").is_some() { ids.len().into() } else { ids.into() }
        });
        let found = outcome(found);
        let expected = match (item.get("error"), item.get("count"), item.get("ids")) {
            (Some(error), ..) => json!({ "error": error }),
            (_, count, ids) => json!({ "result": count.or(ids) }),
        };
        // A file that was refused is not replaced either.
        let is_kept = item.get("error").is_none_or(|error| {
            vault.set("openai", "x", &key).unwrap_err().to_string() == text(error)
                && std::fs::read_to_string(&path).unwrap() == content
        });
        (!matches(&found, &expected, true) || !is_kept)
            .then(|| format!("{}: {}, kept: {is_kept}", short(item), short(&found)))
    }));

    let written = &file["written"];
    let document = Document::read(text(&written["text"]).as_bytes()).unwrap();
    assert_eq!(String::from_utf8(document.write()).unwrap(), text(&written["text"]));
    assert_eq!(serde_json::from_slice::<Value>(&document.write()).unwrap(), written["document"]);
}

#[cfg(unix)]
#[test]
fn who_may_open_the_credential_file() {
    use std::os::unix::fs::PermissionsExt;
    let file = cases("vault");
    let empty = text(&file["documents"][0]["text"]);
    for item in list(&file["files"]) {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("credentials.v1.json");
        match item["kind"].as_str() {
            Some("folder") => std::fs::create_dir(&path).unwrap(),
            Some(_) => {
                write_private(&folder.path().join("elsewhere"), empty);
                std::os::unix::fs::symlink(folder.path().join("elsewhere"), &path).unwrap();
            }
            None => write_private(&path, empty),
        }
        if let Some(mode) = item["mode"].as_str() {
            set_mode(&path, u32::from_str_radix(mode, 8).unwrap());
        }
        let refusal = Vault::new(path).ids().err().map(|error| error.to_string());
        assert_eq!(refusal.as_deref(), item["error"].as_str(), "{item}");
    }
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("new/credentials.v1.json");
    Vault::new(path.clone()).set("openai", "x", &safe_storage::Key::linux(b"password")).unwrap();
    let mode = |path: &Path| format!("{:04o}", std::fs::metadata(path).unwrap().permissions().mode() & 0o777);
    assert_eq!(mode(&path), text(&file["written"]["mode"]));
    assert_eq!(mode(path.parent().unwrap()), "0700");
}

#[test]
fn encryption_as_electron_does_it() {
    use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
    use safe_storage::Key;
    let file = cases("safe-storage");
    let bytes = |hex: &str| -> Vec<u8> {
        (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap()).collect()
    };
    let password = |system: &str| text(&file[system]["password"]).as_bytes();
    for (system, key) in [
        ("linux", Key::linux(password("linux"))),
        ("macos", Key::mac_os(password("macos"))),
        ("windows", Key::Windows(bytes(text(&file["windows"]["key"])).try_into().unwrap())),
    ] {
        match &key {
            Key::Linux(key) | Key::MacOs(key) => assert_eq!(key.as_slice(), bytes(text(&file[system]["key"]))),
            Key::Windows(_) => {}
        }
        for item in list(&file[system]["cases"]) {
            let (plain, sealed) = (text(&item["plaintext"]), BASE64.decode(text(&item["ciphertext"])).unwrap());
            assert_eq!(key.decrypt(&sealed).as_deref(), Ok(plain), "{system}");
            assert_eq!(key.decrypt(&key.encrypt(plain)).as_deref(), Ok(plain), "{system}");
            // Only Windows uses a new random value every time.
            assert_eq!(key.encrypt(plain) == sealed, system != "windows", "{system}");
        }
        for item in list(&file[system]["refused"]) {
            assert!(key.decrypt(&BASE64.decode(text(&item["ciphertext"])).unwrap()).is_err(), "{system}: {item}");
        }
    }
}

fn environment_of(value: &Value) -> Environment {
    value.as_object().unwrap().iter().map(|(name, value)| (name.into(), text(value).into())).collect()
}

#[test]
fn the_environment_of_programs_and_of_the_local_server() {
    let file = cases("environment");
    let as_value = |environment: Environment| -> Value {
        let text = |text: std::ffi::OsString| text.into_string().unwrap();
        environment.into_iter().map(|(name, value)| (text(name), Value::from(text(value)))).collect()
    };
    expect_none(list(&file["workspace"]).iter().filter_map(|item| {
        let extra = item.get("extra").map(expand);
        let found = outcome(environment::workspace(&environment_of(&item["parent"]), extra.as_ref()).map(as_value));
        let is_right = match (item.get("error"), item["count"].as_u64()) {
            (Some(error), _) => found == json!({ "error": error }),
            (None, Some(count)) => found["result"].as_object().is_some_and(|fields| fields.len() as u64 == count),
            (None, None) => found == json!({ "result": item["result"] }),
        };
        (!is_right).then(|| format!("{}: {}", short(item), short(&found)))
    }));

    let inherited: Vec<_> = list(&file["inherited"]).iter().map(text).collect();
    let unlisted = ["NODE_PATH", "XDG_RUNTIME_DIR", "ANTHROPIC_API_KEY"];
    let everything = inherited.iter().chain(&unlisted).map(|name| (name.into(), "x".into())).collect();
    let found = environment::inherited(&everything);
    let mut names: Vec<_> = found.keys().map(|name| name.to_str().unwrap()).collect();
    names.sort_by_key(|name| inherited.iter().position(|known| known == name));
    assert_eq!(names, inherited);

    for item in list(&file["server"]) {
        let port = item["port"].as_u64().unwrap() as u16;
        let found: BTreeMap<_, _> =
            environment::server(&environment_of(&item["parent"]), Path::new(text(&item["data"])), port);
        assert!(matches(&json!(found), &item["includes"], false), "{found:?}");
    }
}

#[test]
fn sign_in_addresses_states_and_attempts() {
    use keating_core::oauth::{Attempt, Callback, Provider, Verdict, is_valid_state};
    let file = cases("oauth");
    let providers = file["providers"].as_object().unwrap();
    for (name, place) in providers {
        let provider = Provider::named(name).unwrap();
        assert_eq!(json!({ "port": provider.port(), "path": provider.path() }), *place);
    }
    assert!(Provider::named("google").is_none());
    let states = list(&file["states"]).iter().filter(|item| {
        let valid = expand(&item["state"]).as_str().is_some_and(is_valid_state);
        valid != (item["valid"] == true)
    });
    let callbacks = list(&file["callbacks"]["cases"]).iter().filter(|item| {
        let provider = Provider::named(text(&item["provider"])).unwrap();
        let origin = format!("http://127.0.0.1:{}", provider.port());
        let callback = Callback::read(text(&expand(&item["target"])), &origin, provider);
        callback.map_or(Value::Null, |callback| callback.url.into()) != expand(&item["url"])
    });
    expect_none(states.chain(callbacks).map(short));

    let state = |name: &Value| text(name)[..1].repeat(32);
    for item in list(&file["attempts"]["cases"]) {
        let start = tokio::time::Instant::now();
        let mut attempt = Attempt::new(state(&"right".into()), start);
        for step in list(&item["steps"]) {
            let now = start + std::time::Duration::from_millis(step["at"].as_u64().unwrap());
            let status = match attempt.judge(&state(&step["state"]), now) {
                Verdict::Accepted => 200,
                Verdict::Wrong => 400,
                Verdict::Over => 410,
            };
            assert_eq!(status, step["status"], "{item}");
        }
    }
}

#[tokio::test]
async fn sign_in_requests_on_a_real_socket() {
    use keating_core::oauth::{Provider, serve};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
        sync::mpsc,
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (state, other) = ("s".repeat(40), "o".repeat(40));
    let (sender, mut delivered) = mpsc::unbounded_channel();
    let deliver = move |url| sender.send(url).is_ok();
    let server = tokio::spawn(serve(listener, Provider::OpenAiCodex, state.clone(), deliver));
    let mut problems = Vec::new();
    for item in list(&cases("oauth")["requests"]["cases"]) {
        let fill = |value: &Value| text(value).replace("{state}", &state).replace("{other}", &other);
        let mut connection = TcpStream::connect(address).await.unwrap();
        connection.write_all(fill(&item["send"]).as_bytes()).await.unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).await.unwrap();
        let status = answer.split(' ').nth(1).and_then(|status| status.parse::<u64>().ok());
        let expected = item.get("delivered").map(|target| format!("http://{address}{}", fill(target)));
        let found = delivered.try_recv().ok();
        let repeats = answer.contains(&state) || answer.contains("abc");
        let says_get = status != Some(405) || answer.contains("\r\nallow: GET\r\n");
        if status != item["status"].as_u64() || found != expected || repeats || !says_get {
            problems.push(format!("{}: {answer}, delivered {found:?}", short(item)));
        }
    }
    server.abort();
    expect_none(problems);
}

/// The cases whose outcome is not the one they name.
fn wrong(items: &Value, run: impl Fn(&Value) -> Result<Value>) -> Vec<String> {
    let check = |item: &Value| {
        let found = outcome(run(item));
        let is_right = match (item.get("error"), item["valid"].as_bool()) {
            (Some(error), _) => found == json!({ "error": error }),
            (None, Some(valid)) => found.get("result").is_some() == valid,
            (None, None) if item["fails"] == true => found.get("error").is_some(),
            (None, None) => {
                let expected = ["result", "lines", "text", "scores"].iter().find_map(|name| item.get(name));
                found.get("result").is_some_and(|found| matches(found, &expand(expected.unwrap()), true))
            }
        };
        (!is_right).then(|| format!("{}: {}", short(item), short(&found)))
    };
    list(items).iter().filter_map(check).collect()
}

#[test]
fn questions_for_the_offline_tutor() {
    let file = cases("offline");
    expect_none(wrong(&file["requests"], |item| Ok(json!(TutorRequest::read(&expand(&item["request"]))?))));
    expect_none(wrong(&file["labels"], |item| LabelRequest::read(&expand(&item["request"])).map(|_| Value::Null)));
    expect_none(wrong(&file["conversations"], |item| {
        let attachments: Vec<_> = list(&item["media"])
            .iter()
            .map(|media| {
                let path = text(&media["path"]).to_owned();
                let part = if media["type"] == "image" { Part::Image { path } } else { Part::Audio { path } };
                Attachment { turn: media["turn"].as_u64().unwrap(), part }
            })
            .collect();
        let lines = Conversation::read(text(&item["prompt"]), &attachments)?.lines();
        Ok(lines.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()).collect())
    }));
    expect_none(wrong(&file["answers"], |item| answer_text(text(&item["raw"])).map(Value::from)));
    expect_none(wrong(&file["scores"], |item| {
        Ok(json!(read_scores(text(&item["printed"]), item["count"].as_u64().unwrap() as usize)))
    }));
}

#[test]
fn offline_models() {
    assert_eq!(CATALOGUE.tutors.len(), 3);
    assert!(CATALOGUE.tutors[..2].iter().all(|id| CATALOGUE.lite_rt.contains_key(id)));
    assert_eq!(CATALOGUE.tutors[2], CATALOGUE.bonsai.id);
    assert_eq!(CATALOGUE.judges, [CATALOGUE.tutors[0].clone(), CATALOGUE.julia.id.clone()]);
    let bonsai = &CATALOGUE.bonsai;
    let files = CATALOGUE.lite_rt.values().map(|model| &model.asset).chain([&bonsai.model, &bonsai.projector]);
    for asset in files.chain(bonsai.runtimes.values()) {
        assert!(asset.url.starts_with("https://") && asset.url.ends_with(&asset.file), "{asset:?}");
        assert!(asset.bytes > 0 && asset.sha256.len() == 64, "{asset:?}");
    }
}

#[cfg(unix)]
mod workspace {
    use std::{collections::HashMap, time::Duration};

    use keating_core::workspace::Workspace;

    use super::*;

    struct Planted {
        folder: tempfile::TempDir,
        workspace: Workspace,
    }

    impl Planted {
        fn new(tree: &Value) -> Self {
            let folder = tempfile::tempdir().unwrap();
            let root = folder.path().join("workspace");
            support::plant(&root, &folder.path().canonicalize().unwrap().join("outside"), tree.as_object().unwrap());
            Self { workspace: Workspace::open(&root, environment::own()).unwrap(), folder }
        }

        fn outside(&self) -> String {
            self.folder.path().canonicalize().unwrap().join("outside").to_str().unwrap().to_owned()
        }

        /// A refusal in the shell's own words may not say where the learner's files are.
        fn tells_no_path(&self, found: &Value) -> bool {
            found["error"].as_str().is_some_and(|error| !error.contains(self.folder.path().to_str().unwrap()))
        }
    }

    #[test]
    fn paths_in_the_workspace() {
        let file = cases("workspace-paths");
        let planted = Planted::new(&file["tree"]);
        let root = planted.workspace.root();
        expect_none(list(&file["cases"]).iter().filter_map(|item| {
            let path = item.get("path").map(|path| match expand(path) {
                Value::String(path) => {
                    path.replace("{root}", root.to_str().unwrap()).replace("{outside}", &planted.outside()).into()
                }
                other => other,
            });
            let found = planted.workspace.resolve(path.as_ref(), item["allowRoot"] != false);
            let found = outcome(found.map(|path| path.strip_prefix(root).unwrap().to_str().unwrap().into()));
            let is_right = match item.get("error") {
                Some(error) => found == json!({ "error": error }),
                None if item["fails"] == true => planted.tells_no_path(&found),
                None => found == json!({ "result": item["to"] }),
            };
            (!is_right).then(|| format!("{}: {}", short(item), short(&found)))
        }));
    }

    /// Puts the process ids of earlier steps in the place of their names.
    fn named(value: Value, names: &HashMap<String, Value>) -> Value {
        match value {
            Value::String(text) => {
                let name = text.strip_prefix('{').and_then(|text| text.strip_suffix('}'));
                name.and_then(|name| names.get(name)).cloned().unwrap_or(Value::String(text))
            }
            Value::Array(items) => items.into_iter().map(|item| named(item, names)).collect(),
            Value::Object(fields) => fields.into_iter().map(|(name, item)| (name, named(item, names))).collect(),
            other => other,
        }
    }

    async fn group(group: Value) -> Vec<String> {
        let planted = Planted::new(&group["tree"]);
        let mut names = HashMap::new();
        let mut problems = Vec::new();
        for (index, step) in list(&group["steps"]).iter().enumerate() {
            let payload = step.get("payload").map_or(Value::Null, |payload| named(expand(payload), &names));
            let expected = ["result", "includes", "eventually"].iter().find_map(|name| step.get(name));
            let expected = expected.map(|expected| named(expand(expected), &names));
            let mut tries = if step.get("eventually").is_some() { 500 } else { 1 };
            let found = loop {
                let found = outcome(planted.workspace.execute(text(&step["operation"]), payload.clone()).await);
                let is_right = match (step.get("error"), &expected) {
                    (Some(error), _) => found == json!({ "error": error }),
                    (None, Some(expected)) => {
                        found.get("result").is_some_and(|found| matches(found, expected, step.get("result").is_some()))
                    }
                    (None, None) => planted.tells_no_path(&found),
                };
                tries -= 1;
                if is_right || tries == 0 {
                    break if is_right { Ok(found) } else { Err(found) };
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            };
            match found {
                Ok(found) => {
                    if let Some(name) = step["as"].as_str() {
                        names.insert(name.to_owned(), found["result"]["processId"].clone());
                    }
                }
                Err(found) => {
                    let operation = text(&step["operation"]);
                    problems.push(format!("{}, step {} ({operation}): {}", group["name"], index + 1, short(&found)));
                }
            }
        }
        planted.workspace.stop().await;
        problems
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn operations_and_programs() {
        // The groups have nothing in common, so they need not wait for each other.
        let file = cases("workspace-operations");
        let groups: Vec<_> = list(&file["groups"]).iter().cloned().map(|item| tokio::spawn(group(item))).collect();
        let mut problems = Vec::new();
        for group in groups {
            problems.extend(group.await.unwrap());
        }
        expect_none(problems);
    }
}
