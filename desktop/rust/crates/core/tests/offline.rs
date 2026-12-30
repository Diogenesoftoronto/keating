//! The offline tutors with small files, a download server on this computer, a shell script in the place of
//! `keating-offline`, and `fake-llama-server` in the place of the server of Bonsai. Nothing comes from the network.
#![cfg(unix)]

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use keating_core::{
    failure::Result,
    offline::{
        DAMAGED, MISSING, Offline, OfflineStatus,
        catalogue::CATALOGUE,
        fake::FakeOffline,
        request::{LabelRequest, TutorRequest},
        size_in_words,
    },
};
use rustix::process::{Pid, test_kill_process};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};

/// The two small tutors and the large one.
fn ids() -> [&'static str; 3] {
    [&CATALOGUE.tutors[0], &CATALOGUE.tutors[1], &CATALOGUE.tutors[2]].map(String::as_str)
}

fn question(more: Value) -> TutorRequest {
    let mut request = json!({ "prompt": "Why are there two tides a day?" });
    request.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    TutorRequest::read(&request).unwrap()
}

fn picture() -> Value {
    json!([{ "turn": 0, "type": "image", "data": "aGk=", "mimeType": "image/png" }])
}

async fn ask(offline: &Offline, id: &str, more: Value) -> Result<String> {
    offline.answer(id, &question(more), &mut |_| {}).await
}

/// What the learner reads when it goes wrong.
async fn refusal(offline: &Offline, id: &str, more: Value) -> String {
    ask(offline, id, more).await.unwrap_err().to_string()
}

async fn until<T>(what: &str, mut look: impl AsyncFnMut() -> Option<T>) -> T {
    for _ in 0..1_000 {
        if let Some(found) = look().await {
            return found;
        }
        sleep(Duration::from_millis(10)).await;
    }
    panic!("this did not happen in ten seconds: {what}");
}

async fn status_when(offline: &Offline, id: &str, is_so: impl Fn(&OfflineStatus) -> bool) -> OfflineStatus {
    until("the status", async || Some(offline.status(id).await.unwrap()).filter(&is_so)).await
}

/// Waits until a file has a complete line, and reads it.
async fn read(path: PathBuf) -> String {
    let read = async || fs::read_to_string(&path).ok().filter(|text| text.ends_with(['\n', '}']));
    until(&path.display().to_string(), read).await.trim().to_owned()
}

async fn has_ended(pid: &str) {
    let pid = Pid::from_raw(pid.parse().unwrap()).unwrap();
    until("the end of the program", async || {
        let state = fs::read_to_string(format!("/proc/{}/stat", pid.as_raw_nonzero())).unwrap_or_default();
        (test_kill_process(pid).is_err() || state.contains(") Z ")).then_some(())
    })
    .await;
}

#[tokio::test]
async fn a_download_stops_and_goes_on() {
    let fake = FakeOffline::start("The Moon pulls.").await.unwrap();
    let [mini, ..] = ids();
    let offline = fake.open();
    let status = offline.status(mini).await.unwrap();
    assert!(status.available && !status.installed && !status.downloading && status.error.is_none(), "{status:?}");
    assert_eq!((status.downloaded_bytes, status.total_bytes), (0, 1_553_670));
    assert!(!fake.folder().join("offline-tutor").exists(), "looking changes nothing");
    assert_eq!(refusal(&offline, mini, json!({})).await, MISSING);

    // The learner makes a pause.
    fake.send_only(600_000);
    let download = tokio::spawn({
        let offline = offline.clone();
        async move { offline.download(mini).await }
    });
    let status = status_when(&offline, mini, |status| status.downloaded_bytes == 600_000).await;
    assert!(status.downloading && !status.installed);
    offline.pause(mini).await.unwrap();
    assert!(download.await.unwrap().is_err());
    let status = offline.status(mini).await.unwrap();
    assert!(!status.downloading && status.downloaded_bytes == 600_000 && status.error.is_none(), "{status:?}");

    // It goes on, and the app is closed meanwhile.
    fake.send_only(900_000);
    let download = tokio::spawn({
        let offline = offline.clone();
        async move { offline.download(mini).await }
    });
    status_when(&offline, mini, |status| status.downloaded_bytes == 900_000).await;
    offline.stop().await;
    assert!(download.await.unwrap().is_err());
    assert!(offline.download(mini).await.is_err() && ask(&offline, mini, json!({})).await.is_err());

    let offline = fake.open();
    fake.send_only(usize::MAX);
    let status = offline.status(mini).await.unwrap();
    assert!(!status.downloading && !status.installed && status.downloaded_bytes == 900_000, "{status:?}");
    offline.download(mini).await.unwrap();
    let status = offline.status(mini).await.unwrap();
    assert!(status.installed && !status.downloading && status.downloaded_bytes == status.total_bytes, "{status:?}");
    assert_eq!(fake.downloads().iter().map(|(_, from)| *from).collect::<Vec<_>>(), [0, 600_000, 900_000]);
    assert_eq!(ask(&offline, mini, json!({})).await, Ok("The Moon pulls.".into()));
}

#[tokio::test]
async fn gives_the_runner_the_question_and_its_attachments() {
    let fake = FakeOffline::start("").await.unwrap();
    fake.runs(
        r#"printf '%s|' "$@" > "$dir/args"; cat > "$dir/asked"; env > "$dir/env"
           path=$(sed -n '3s/.*"path":"\([^"]*\)".*/\1/p' "$dir/asked"); cp "$path" "$dir/image"; echo "$path" > "$dir/path"
           printf '{"content":"Because."}'"#,
    )
    .unwrap();
    let [_, gemma, _] = ids();
    let offline = fake.open();
    offline.download(gemma).await.unwrap();
    let mut heard = Vec::new();
    let request = question(json!({ "media": picture(), "maxTokens": 9, "temperature": 0 }));
    let answer = offline.answer(gemma, &request, &mut |piece| heard.push(piece.to_owned())).await;
    assert_eq!((answer, heard), (Ok("Because.".into()), vec!["Because.".to_owned()]));
    let written = |name: &str| fs::read_to_string(fake.folder().join(name)).unwrap();
    let weights = fake.folder().join("offline-tutor/gemma-4-E4B-it.litertlm");
    assert_eq!(written("args"), format!("{}|9|0|--multimodal|", weights.display()));
    assert!(fake.asked().starts_with("null\n[]\n{\"role\":\"user\""), "{}", fake.asked());
    assert_eq!(written("image"), "hi");
    assert!(!Path::new(written("path").trim()).exists(), "attachments are removed after the answer");
    assert!(!written("env").contains("CARGO"), "the program gets only what it needs");
}

#[tokio::test]
async fn says_what_went_wrong_without_naming_files() {
    let fake = FakeOffline::start("").await.unwrap();
    let [mini, ..] = ids();
    let offline = fake.open();
    offline.download(mini).await.unwrap();
    for (script, sentence) in [
        ("exit 3", "Check available memory."),
        ("exit 4", "Try a shorter conversation."),
        ("echo /home/learner/secret >&2; exit 1", "stopped before it had an answer"),
        ("kill -9 $$", "stopped before it had an answer"),
        ("printf nonsense", "cannot read"),
        ("head -c 1100000 /dev/zero", "exceeded its time or response limit"),
    ] {
        fake.runs(script).unwrap();
        let refusal = refusal(&offline, mini, json!({})).await;
        assert!(refusal.contains(sentence) && !refusal.contains("learner"), "{script}: {refusal}");
    }
    assert!(refusal(&offline, mini, json!({ "media": picture() })).await.starts_with("Choose Gemma"));
    assert_eq!(refusal(&offline, "gpt-7", json!({})).await, "Unknown offline model.");
}

#[tokio::test]
async fn a_dropped_answer_leaves_nothing_behind() {
    let fake = FakeOffline::start("").await.unwrap();
    fake.runs(
        r#"cat > "$dir/asked"; path=$(sed -n '3s/.*"path":"\([^"]*\)".*/\1/p' "$dir/asked"); echo "$path" > "$dir/path"
           sleep 30 & echo $! > "$dir/pid"; wait"#,
    )
    .unwrap();
    let [_, gemma, _] = ids();
    let offline = fake.open();
    offline.download(gemma).await.unwrap();
    let pid = tokio::select! {
        answer = ask(&offline, gemma, json!({ "media": picture() })) => panic!("{answer:?}"),
        pid = async {
            let pid = read(fake.folder().join("pid")).await;
            assert!(offline.status(gemma).await.unwrap().generating);
            let refusal = offline.remove(gemma).await.unwrap_err().to_string();
            assert!(refusal.contains("Stop the answer"), "{refusal}");
            pid
        } => pid,
    };
    has_ended(&pid).await;
    let path = PathBuf::from(read(fake.folder().join("path")).await);
    until("the attachments to go", async || (!path.exists()).then_some(())).await;
    assert!(!offline.status(gemma).await.unwrap().generating);
}

#[tokio::test]
async fn one_question_waits_for_the_other() {
    let fake = FakeOffline::start("").await.unwrap();
    fake.runs(
        r#"cat > /dev/null; echo begin >> "$dir/log"; sleep 0.2; echo end >> "$dir/log"; printf '{"content":"Yes."}'"#,
    )
    .unwrap();
    let [mini, gemma, _] = ids();
    let offline = fake.open();
    tokio::try_join!(offline.download(mini), offline.download(gemma)).unwrap();
    let both = tokio::join!(ask(&offline, mini, json!({})), ask(&offline, gemma, json!({})));
    assert_eq!(both, (Ok("Yes.".into()), Ok("Yes.".into())));
    assert_eq!(fs::read_to_string(fake.folder().join("log")).unwrap(), "begin\nend\nbegin\nend\n");
}

#[tokio::test]
async fn a_damaged_file_is_never_used() {
    let fake = FakeOffline::start("Yes.").await.unwrap();
    let [mini, ..] = ids();
    fake.open().download(mini).await.unwrap();
    let weights = fake.folder().join("offline-tutor/MiniCPM5-2B_int4.litertlm");
    fs::write(&weights, vec![b'!'; 1_553_670]).unwrap();
    let offline = fake.open();
    assert!(offline.status(mini).await.unwrap().installed, "its size is right");
    assert_eq!(refusal(&offline, mini, json!({})).await, DAMAGED);
    assert_eq!(fake.asked(), "");
    let status = offline.status(mini).await.unwrap();
    assert_eq!((status.installed, status.downloaded_bytes, status.error.as_deref()), (false, 0, Some(DAMAGED)));
    offline.download(mini).await.unwrap();
    assert_eq!(offline.status(mini).await.unwrap().error, None);
    assert_eq!(ask(&offline, mini, json!({})).await, Ok("Yes.".into()));
}

#[tokio::test]
async fn the_judge_abstains_when_anything_is_wrong() {
    let fake = FakeOffline::start("").await.unwrap();
    let [mini, ..] = ids();
    let request = json!({ "requestId": "a", "modelId": mini, "prompt": "0 or 1?", "labelCount": 2 });
    let request = LabelRequest::read(&request).unwrap();
    let print = |text| format!(r#"[ "$1" = --score-labels ] || exit 9; cat > /dev/null; printf '%s' '{text}'"#);
    let offline = fake.open();
    assert_eq!(offline.score(&request).await, None, "there is no model yet");
    offline.download(mini).await.unwrap();
    for (script, scores) in [
        (print("[9,2]"), Some(vec![9.0, 2.0])),
        (print("[1]"), None),
        (print("{}"), None),
        (format!("{}; exit 1", print("[9,2]")), None),
    ] {
        fake.runs(&script).unwrap();
        assert_eq!(offline.score(&request).await, scores, "{script}");
    }
    fake.runs(r#"cat > "$dir/asked"; sleep 30"#).unwrap();
    tokio::select! {
        answer = ask(&offline, mini, json!({})) => panic!("{answer:?}"),
        () = async {
            status_when(&offline, mini, |status| status.generating).await;
            assert_eq!(offline.score(&request).await, None, "nobody waits for a judge");
        } => {}
    }
}

#[tokio::test]
async fn without_the_runner_only_bonsai_is_offered() {
    let fake = FakeOffline::start("").await.unwrap();
    fs::write(fake.folder().join("keating-offline"), "#!/bin/sh\necho something else\n").unwrap();
    let [mini, gemma, bonsai] = ids();
    let offline = fake.open();
    for id in [mini, gemma] {
        let status = offline.status(id).await.unwrap();
        assert!(!status.available && status.error.unwrap().contains("Reinstall"));
        assert!(offline.download(id).await.unwrap_err().to_string().contains("Reinstall"));
    }
    assert!(offline.status(bonsai).await.unwrap().available);
    assert_eq!(fake.downloads(), []);
}

#[tokio::test]
async fn removes_its_files() {
    let fake = FakeOffline::start("").await.unwrap();
    let [mini, ..] = ids();
    let offline = fake.open();
    offline.download(mini).await.unwrap();
    let models = fake.folder().join("offline-tutor");
    fs::write(models.join("MiniCPM5-2B_int4.litertlm.partial"), "x").unwrap();
    offline.remove(mini).await.unwrap();
    assert_eq!(fs::read_dir(&models).unwrap().count(), 0);
    let status = offline.status(mini).await.unwrap();
    assert!(!status.installed && status.downloaded_bytes == 0);
}

#[test]
fn sizes_for_the_learner() {
    let sizes = [1_553_670_064, 6_593_675_629, 620_400_000, 17_779_725, 900].map(size_in_words);
    assert_eq!(sizes, ["1.55 GB", "6.59 GB", "620 MB", "17.78 MB", "0.90 KB"]);
}

mod bonsai {
    use super::*;

    struct Computer {
        fake: FakeOffline,
        offline: Offline,
    }

    impl Computer {
        /// With Bonsai on it, whose server follows `script`.
        async fn with(script: &str) -> Self {
            let mut fake = FakeOffline::start("From a small tutor.").await.unwrap();
            fake.serves(Path::new(env!("CARGO_BIN_EXE_fake-llama-server")), script).unwrap();
            let offline = fake.open();
            offline.download(ids()[2]).await.unwrap();
            Self { fake, offline }
        }

        fn file(&self, name: &str) -> PathBuf {
            self.fake.folder().join("offline-tutor/bonsai-2-27b").join(name)
        }

        /// What the server wrote beside its model.
        async fn written(&self, name: &str) -> Value {
            serde_json::from_str(&read(self.file(&format!("Ternary-Bonsai-2-27B-PTQ1_0.gguf.{name}"))).await).unwrap()
        }

        async fn pid(&self) -> String {
            self.written("seen").await["pid"].to_string()
        }

        async fn ask(&self, more: Value) -> Result<String> {
            ask(&self.offline, ids()[2], more).await
        }
    }

    #[tokio::test]
    async fn starts_its_server_once_and_says_the_answer_piece_by_piece() {
        let computer = Computer::with("loading 500\nsay The Moon\nsay  pulls.").await;
        let status = computer.offline.status(ids()[2]).await.unwrap();
        assert!(status.available && status.installed && status.downloaded_bytes == status.total_bytes, "{status:?}");
        let mut heard = Vec::new();
        let request = question(json!({ "maxTokens": 4096, "temperature": 0.5 }));
        let answer = computer.offline.answer(ids()[2], &request, &mut |piece| heard.push(piece.to_owned())).await;
        assert_eq!((answer, heard), (Ok("The Moon pulls.".into()), vec!["The Moon".into(), " pulls.".into()]));

        let seen = computer.written("seen").await;
        let args: Vec<_> = seen["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap()).collect();
        let value = |name| args[args.iter().position(|arg| *arg == name).unwrap() + 1];
        assert_eq!((value("--host"), value("--alias"), value("-c")), ("127.0.0.1", "bonsai-2-27b", "8192"));
        // The password is only in the environment: every user of the computer can read the arguments.
        assert!(!args.iter().any(|arg| arg.contains("key") || arg.len() == 64), "{args:?}");
        let environment = seen["environment"].as_array().unwrap();
        assert!(environment.contains(&json!("LLAMA_API_KEY")));
        assert!(!environment.iter().any(|name| name.as_str().unwrap().starts_with("CARGO")), "{environment:?}");

        let asked = computer.written("asked").await;
        assert_eq!(
            (&asked["max_tokens"], &asked["temperature"], &asked["stream"]),
            (&json!(512), &json!(0.5), &json!(true))
        );
        assert_eq!(asked["messages"][0]["role"], "system");
        let question = json!([{ "type": "text", "text": "Why are there two tides a day?" }]);
        assert_eq!(asked["messages"][1], json!({ "role": "user", "content": question }));

        assert_eq!(computer.ask(json!({})).await, Ok("The Moon pulls.".into()));
        assert_eq!(computer.written("seen").await["pid"], seen["pid"], "the server stays");
        computer.offline.stop().await;
        has_ended(&seen["pid"].to_string()).await;
    }

    #[tokio::test]
    async fn sees_pictures_and_hears_nothing() {
        let computer = Computer::with("say A tide table.").await;
        assert_eq!(computer.ask(json!({ "media": picture() })).await, Ok("A tide table.".into()));
        let content = &computer.written("asked").await["messages"][1]["content"];
        let seen = json!({ "type": "image_url", "image_url": { "url": "data:image/png;base64,aGk=" } });
        assert_eq!(content[1], seen);
        let recording = json!([{ "turn": 0, "type": "audio", "data": "aGk=", "mimeType": "audio/wav" }]);
        let refusal = computer.ask(json!({ "media": recording })).await.unwrap_err().to_string();
        assert!(refusal.contains("Choose Gemma for WAV recordings."), "{refusal}");
    }

    #[tokio::test]
    async fn says_what_went_wrong_without_naming_files() {
        for (script, sentence) in [
            ("refuse", "Bonsai could not start. Check the available memory"),
            ("say The Moon\nfail", "Bonsai stopped before it had an answer."),
            ("loading 0", "Bonsai returned no answer."),
        ] {
            let computer = Computer::with(script).await;
            let refusal = computer.ask(json!({})).await.unwrap_err().to_string();
            assert!(refusal.starts_with(sentence) && !refusal.contains("gguf"), "{script}: {refusal}");
        }
    }

    #[tokio::test]
    async fn a_stopped_answer_is_not_written_on() {
        let computer = Computer::with("say The\nwait").await;
        for _ in 0..2 {
            let (heard, mut pieces) = tokio::sync::mpsc::unbounded_channel();
            let (request, mut hear) = (question(json!({})), |_: &str| heard.send(()).unwrap());
            tokio::select! {
                answer = computer.offline.answer(ids()[2], &request, &mut hear) => panic!("{answer:?}"),
                _ = pieces.recv() => {}
            }
            let left = computer.file("Ternary-Bonsai-2-27B-PTQ1_0.gguf.left");
            until("the server to notice", async || fs::remove_file(&left).ok()).await;
        }
        let refusal = {
            let answer = computer.ask(json!({}));
            let stop = async {
                status_when(&computer.offline, ids()[2], |status| status.generating).await;
                computer.offline.stop().await;
            };
            tokio::join!(answer, stop).0.unwrap_err().to_string()
        };
        assert_eq!(refusal, "Offline generation cancelled.");
        has_ended(&computer.pid().await).await;
    }

    #[tokio::test]
    async fn a_server_that_still_loads_ends_with_the_answer() {
        let computer = Computer::with("loading 30000").await;
        let answer = timeout(Duration::from_millis(1_500), computer.ask(json!({}))).await;
        assert!(answer.is_err());
        has_ended(&computer.pid().await).await;
    }

    #[tokio::test]
    async fn makes_room_for_another_tutor() {
        let computer = Computer::with("say The Moon.").await;
        computer.offline.download(ids()[0]).await.unwrap();
        computer.ask(json!({})).await.unwrap();
        let pid = computer.pid().await;
        assert_eq!(ask(&computer.offline, ids()[0], json!({})).await, Ok("From a small tutor.".into()));
        has_ended(&pid).await;
        // And it comes back when it is asked again.
        assert_eq!(computer.ask(json!({})).await, Ok("The Moon.".into()));
        assert_ne!(computer.pid().await, pid);
    }

    #[tokio::test]
    async fn a_damaged_server_is_not_started() {
        let computer = Computer::with("say The Moon.").await;
        let Computer { fake, .. } = &computer;
        fs::write(computer.file("runtime/llama/llama-server"), "#!/bin/sh\necho changed\n").unwrap();
        let offline = fake.open();
        assert_eq!(refusal(&offline, ids()[2], json!({})).await, DAMAGED);
        let status = offline.status(ids()[2]).await.unwrap();
        assert!(!status.installed && status.error.as_deref() == Some(DAMAGED), "{status:?}");
        let before = fake.downloads().len();
        offline.download(ids()[2]).await.unwrap();
        assert_eq!(fake.downloads().len(), before, "what is right is not downloaded again");
        assert_eq!(ask(&offline, ids()[2], json!({})).await, Ok("The Moon.".into()));
    }

    #[tokio::test]
    async fn goes_away_completely() {
        let computer = Computer::with("say The Moon.").await;
        computer.ask(json!({})).await.unwrap();
        let pid = computer.pid().await;
        computer.offline.remove(ids()[2]).await.unwrap();
        has_ended(&pid).await;
        let left: Vec<_> = fs::read_dir(computer.file("")).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        let is_from_the_test =
            |name: &std::ffi::OsString| [".seen", ".asked"].iter().any(|end| name.to_string_lossy().ends_with(end));
        assert!(left.iter().all(is_from_the_test), "{left:?}");
        assert_eq!(computer.ask(json!({})).await.unwrap_err().to_string(), MISSING);
    }

    #[tokio::test]
    async fn needs_a_computer_with_enough_memory() {
        let mut fake = FakeOffline::start("").await.unwrap();
        fake.memory = 8_000_000_000;
        let offline = fake.open();
        let status = offline.status(ids()[2]).await.unwrap();
        assert!(!status.available && status.error.unwrap().contains("at least 12 GB of RAM"));
        assert!(offline.download(ids()[2]).await.is_err() && fake.downloads().is_empty());
    }
}
