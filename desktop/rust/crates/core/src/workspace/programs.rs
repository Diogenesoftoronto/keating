//! Programs that the learner or the tutor runs in the workspace. They run with
//! the learner's own rights, so this is no sandbox. What it promises: a program
//! has limits, finds only the listed environment, and never outlives the app.

use std::{
    io::ErrorKind,
    path::Path,
    process::{ExitStatus, Stdio},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, Command},
    sync::{Notify, mpsc, watch},
    task::JoinHandle,
    time::{sleep, timeout_at},
};

use super::{Payload, STOPPING, paths, switch, text};
use crate::{
    environment::{self, Environment},
    failure::{Failure, Result, told},
    json::is_blank,
    random,
    tree::{self, Tree},
};

const MAX_RUNNING: usize = 8;
const MAX_REMEMBERED: usize = 64;
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
const MAX_WAITING_INPUT_BYTES: usize = 64 * 1024;
const MAX_ARGUMENTS: usize = 256;
const MAX_ARGUMENT_BYTES: usize = 64 * 1024;
const MAX_ID_BYTES: usize = 128;
const USUAL_LIMIT_MS: f64 = 120_000.0;
const MAX_LIMIT_MS: f64 = 1_800_000.0;
/// How long the last output may take once the program itself has ended.
const LAST_WORDS: Duration = Duration::from_secs(1);
/// How long the app waits for its programs when it closes.
const STOP_LIMIT: Duration = Duration::from_millis(2_500);

pub struct Programs {
    environment: Environment,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    stopped: bool,
    starting: usize,
    /// The oldest first.
    known: Vec<Arc<Program>>,
}

struct Program {
    id: String,
    command: String,
    args: Vec<String>,
    started: Instant,
    /// Nothing when the program was started without input.
    input: Option<Input>,
    kill: Notify,
    progress: Mutex<Progress>,
    ended: watch::Sender<bool>,
}

struct Input {
    queue: mpsc::UnboundedSender<Vec<u8>>,
    waiting: Arc<AtomicUsize>,
}

#[derive(Default)]
struct Progress {
    stdout: Output,
    stderr: Output,
    /// Both outputs share one limit.
    bytes: usize,
    timed_out: bool,
    end: Option<End>,
}

struct End {
    code: i32,
    signal: Option<String>,
    after: Duration,
}

/// One output as text. A letter can arrive in two parts, so an unfinished one waits for its rest.
#[derive(Default)]
struct Output {
    text: String,
    unfinished: Vec<u8>,
    truncated: bool,
}

#[derive(Clone, Copy)]
enum Channel {
    Stdout,
    Stderr,
}

/// What a request asks to run, after every check.
struct Order {
    command: String,
    args: Vec<String>,
    shell: bool,
    has_input: bool,
    limit: Duration,
    process: Command,
}

impl Programs {
    pub fn new(environment: Environment) -> Self {
        Self { environment, state: Mutex::default() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn are_stopped(&self) -> bool {
        self.state().stopped
    }

    pub fn start(&self, root: &Path, payload: &Payload) -> Result<Value> {
        Ok(json!({ "processId": self.launch(root, payload, true)?.id }))
    }

    /// Runs a program to its end and forgets it.
    pub async fn run(&self, root: &Path, payload: &Payload) -> Result<Value> {
        let program = self.launch(root, payload, false)?;
        program.wait().await;
        self.state().known.retain(|known| known.id != program.id);
        Ok(program.describe(true))
    }

    pub fn list(&self) -> Value {
        self.state().known.iter().map(|program| program.describe(false)).collect()
    }

    pub fn poll(&self, payload: &Payload) -> Result<Value> {
        Ok(self.find(payload)?.describe(true))
    }

    pub fn write(&self, payload: &Payload) -> Result<Value> {
        let program = self.find(payload)?;
        if program.progress().end.is_some() {
            return Err(told("Process has exited."));
        }
        let input = text(payload.get("input"), "Process input", MAX_WAITING_INPUT_BYTES)?;
        let Some(target) = &program.input else { return Err(told("The program was started without input.")) };
        if target.waiting.fetch_add(input.len(), Ordering::Relaxed) + input.len() > MAX_WAITING_INPUT_BYTES {
            target.waiting.fetch_sub(input.len(), Ordering::Relaxed);
            return Err(told("Process input buffer is full."));
        }
        // A program may close its input and run on. What is written then is lost, as in a terminal.
        let _ = target.queue.send(input.into());
        Ok(json!({ "ok": true }))
    }

    pub async fn stop(&self, payload: &Payload) -> Result<Value> {
        let program = self.find(payload)?;
        program.kill.notify_one();
        program.wait().await;
        Ok(program.describe(true))
    }

    pub async fn stop_all(&self) {
        let known = {
            let mut state = self.state();
            state.stopped = true;
            std::mem::take(&mut state.known)
        };
        for program in &known {
            program.kill.notify_one();
        }
        let deadline = tokio::time::Instant::now() + STOP_LIMIT;
        for program in &known {
            let _ = timeout_at(deadline, program.wait()).await;
        }
    }

    fn find(&self, payload: &Payload) -> Result<Arc<Program>> {
        let id = text(payload.get("processId"), "Process id", MAX_ID_BYTES)?;
        let known = self.state().known.iter().find(|program| program.id == id).cloned();
        known.ok_or_else(|| told("Native process no longer exists."))
    }

    fn launch(&self, root: &Path, payload: &Payload, can_have_input: bool) -> Result<Arc<Program>> {
        let _place = self.reserve()?;
        let mut order = self.order(root, payload)?;
        order.has_input &= can_have_input;
        // The lock is held while the program starts, so that closing the app
        // either prevents the start or finds the program in the list.
        let mut state = self.state();
        if state.stopped {
            return Err(told(STOPPING));
        }
        while state.known.len() >= MAX_REMEMBERED
            && let Some(oldest) = state.known.iter().position(|program| program.progress().end.is_some())
        {
            state.known.remove(oldest);
        }
        let program = order.start()?;
        state.known.push(program.clone());
        Ok(program)
    }

    /// Counts a program that is about to start, so that two at once cannot both take the last place.
    fn reserve(&self) -> Result<Place<'_>> {
        let mut state = self.state();
        if state.stopped {
            return Err(told(STOPPING));
        }
        let running = state.known.iter().filter(|program| program.progress().end.is_none()).count();
        if running + state.starting >= MAX_RUNNING {
            return Err(told("Too many native processes. Stop a process before starting another."));
        }
        state.starting += 1;
        Ok(Place(self))
    }

    fn order(&self, root: &Path, payload: &Payload) -> Result<Order> {
        let command = text(payload.get("command"), "Command", MAX_ARGUMENT_BYTES)?.to_owned();
        if is_blank(&command) {
            return Err(told("Command must not be empty."));
        }
        let args = match payload.get("args") {
            None => Vec::new(),
            Some(Value::Array(args)) if args.len() <= MAX_ARGUMENTS => args
                .iter()
                .map(|arg| text(Some(arg), "Argument", MAX_ARGUMENT_BYTES).map(str::to_owned))
                .collect::<Result<_>>()?,
            Some(_) => return Err(told("Command arguments are invalid.")),
        };
        let folder = paths::resolve(root, payload.get("cwd"), true)?;
        let limit = match payload.get("timeoutMs") {
            None | Some(Value::Null) => Some(USUAL_LIMIT_MS),
            Some(limit) => limit.as_f64().filter(|limit| (1.0..=MAX_LIMIT_MS).contains(limit)),
        };
        let limit = limit.ok_or_else(|| told("Timeout must be between 1 and 1800000 milliseconds."))?;
        let environment = environment::workspace(&self.environment, payload.get("env"))?;
        let is_closed = switch(payload, "stdinClosed", "stdinClosed must be boolean.")?;
        let shell = switch(payload, "shell", "Shell mode must be boolean.")?;
        if shell && !args.is_empty() {
            return Err(told("Shell command cannot also provide arguments."));
        }
        // Without this the system would say about a missing folder that the program is missing.
        match std::fs::metadata(&folder) {
            Ok(found) if found.is_dir() => {}
            Ok(_) => return Err(told("The working folder is a file.")),
            Err(error) => return Err(Failure::file(&error)),
        }
        // Only `shell` gives the text to a shell. Otherwise no letter of the command or its arguments is special.
        let mut process = if shell { shell_command(&command, &environment) } else { Command::new(&command) };
        process.args(&args).current_dir(folder).env_clear().envs(environment);
        let limit = Duration::from_secs_f64(limit / 1_000.0);
        Ok(Order { command, args, shell, has_input: !is_closed, limit, process })
    }
}

#[cfg(not(windows))]
fn shell_command(command: &str, _: &Environment) -> Command {
    let mut process = Command::new("/bin/sh");
    process.arg("-c").arg(command);
    process
}

#[cfg(windows)]
fn shell_command(command: &str, environment: &Environment) -> Command {
    use std::ffi::OsStr;

    let shell = environment.get(OsStr::new("COMSPEC")).map_or(OsStr::new("cmd.exe"), |shell| shell.as_os_str());
    let mut process = Command::new(shell);
    // With /s, cmd takes away the outer quotes and reads the rest as it was typed.
    process.raw_arg(format!("/d /s /c \"{command}\""));
    process
}

struct Place<'a>(&'a Programs);

impl Drop for Place<'_> {
    fn drop(&mut self) {
        self.0.state().starting -= 1;
    }
}

impl Order {
    fn start(self) -> Result<Arc<Program>> {
        let Self { command, args, shell, has_input, limit, mut process } = self;
        process
            .stdin(if has_input { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, tree) = tree::spawn(&mut process).map_err(|error| {
            told(match error.kind() {
                ErrorKind::NotFound if !shell => "The program was not found.",
                ErrorKind::PermissionDenied => "The system does not allow this program to start.",
                ErrorKind::ArgumentListTooLong => "The command is too long for the system.",
                _ => "The program could not be started.",
            })
        })?;
        let program = Arc::new(Program {
            id: random::hex::<16>(),
            command,
            args,
            started: Instant::now(),
            input: child.stdin.take().map(Input::new),
            kill: Notify::new(),
            progress: Mutex::default(),
            ended: watch::Sender::new(false),
        });
        let outputs = [
            child.stdout.take().map(|output| tokio::spawn(read(program.clone(), Channel::Stdout, output))),
            child.stderr.take().map(|output| tokio::spawn(read(program.clone(), Channel::Stderr, output))),
        ];
        tokio::spawn(watch(program.clone(), child, tree, limit, outputs));
        Ok(program)
    }
}

/// Stays with a program until it and everything it started have ended.
async fn watch(
    program: Arc<Program>,
    mut child: Child,
    tree: Tree,
    limit: Duration,
    outputs: [Option<JoinHandle<()>>; 2],
) {
    let time_is_up = sleep(limit);
    tokio::pin!(time_is_up);
    let mut in_time = true;
    let status = loop {
        tokio::select! {
            status = child.wait() => break status,
            () = program.kill.notified() => tree.kill(),
            () = &mut time_is_up, if in_time => {
                in_time = false;
                program.progress().timed_out = true;
                tree.kill();
            }
        }
    };
    tree.kill();
    // A program that left the group can hold the output open for ever, so this waits only a moment.
    let deadline = tokio::time::Instant::now() + LAST_WORDS;
    for mut output in outputs.into_iter().flatten() {
        if timeout_at(deadline, &mut output).await.is_err() {
            output.abort();
        }
    }
    program.finish(status.ok());
}

async fn read(program: Arc<Program>, channel: Channel, mut output: impl AsyncRead + Unpin) {
    let mut buffer = vec![0; 16 * 1024];
    // Reads on when the limit is reached: a program whose output nobody takes would stand still.
    while let Ok(count @ 1..) = output.read(&mut buffer).await {
        program.progress().append(channel, &buffer[..count]);
    }
}

impl Input {
    fn new(mut target: ChildStdin) -> Self {
        let (queue, mut chunks) = mpsc::unbounded_channel::<Vec<u8>>();
        let waiting = Arc::new(AtomicUsize::new(0));
        let left = waiting.clone();
        tokio::spawn(async move {
            while let Some(chunk) = chunks.recv().await {
                let written = target.write_all(&chunk).await;
                left.fetch_sub(chunk.len(), Ordering::Relaxed);
                if written.is_err() {
                    break;
                }
            }
        });
        Self { queue, waiting }
    }
}

impl Program {
    fn progress(&self) -> MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn wait(&self) {
        // The sender lives in `self`, so the channel stays open.
        let _ = self.ended.subscribe().wait_for(|ended| *ended).await;
    }

    fn finish(&self, status: Option<ExitStatus>) {
        let mut progress = self.progress();
        progress.stdout.end();
        progress.stderr.end();
        progress.end = Some(End {
            code: status.and_then(|status| status.code()).unwrap_or(-1),
            signal: status.and_then(signal_name),
            after: self.started.elapsed(),
        });
        drop(progress);
        self.ended.send_replace(true);
    }

    fn describe(&self, with_output: bool) -> Value {
        let progress = self.progress();
        let end = progress.end.as_ref();
        let mut description = json!({
            "processId": self.id,
            "exitCode": end.map(|end| end.code),
            "running": end.is_none(),
            "timedOut": progress.timed_out,
            "truncated": progress.stdout.truncated || progress.stderr.truncated,
            "command": self.command,
            "args": self.args,
            "durationMs": end.map_or_else(|| self.started.elapsed(), |end| end.after).as_millis() as u64,
            "signal": end.and_then(|end| end.signal.as_deref()),
            "stdoutTruncated": progress.stdout.truncated,
            "stderrTruncated": progress.stderr.truncated,
        });
        if with_output {
            description["stdout"] = progress.stdout.text.as_str().into();
            description["stderr"] = progress.stderr.text.as_str().into();
        }
        description
    }
}

impl Progress {
    fn append(&mut self, channel: Channel, bytes: &[u8]) {
        let taken = bytes.len().min(MAX_OUTPUT_BYTES - self.bytes);
        self.bytes += taken;
        let output = match channel {
            Channel::Stdout => &mut self.stdout,
            Channel::Stderr => &mut self.stderr,
        };
        output.truncated |= taken < bytes.len();
        output.push(&bytes[..taken]);
    }
}

impl Output {
    fn push(&mut self, bytes: &[u8]) {
        let mut waiting = std::mem::take(&mut self.unfinished);
        waiting.extend_from_slice(bytes);
        for chunk in waiting.utf8_chunks() {
            self.text.push_str(chunk.valid());
            match std::str::from_utf8(chunk.invalid()) {
                Ok(_) => {}
                // Only the last letter can miss its end.
                Err(error) if error.error_len().is_none() => self.unfinished = chunk.invalid().to_vec(),
                Err(_) => self.text.push(char::REPLACEMENT_CHARACTER),
            }
        }
    }

    fn end(&mut self) {
        // The limit can cut through a letter. That is no fault of the program, so no sign stands for it.
        if !std::mem::take(&mut self.unfinished).is_empty() && !self.truncated {
            self.text.push(char::REPLACEMENT_CHARACTER);
        }
    }
}

#[cfg(unix)]
fn signal_name(status: ExitStatus) -> Option<String> {
    use rustix::process::Signal;
    let number = std::os::unix::process::ExitStatusExt::signal(&status)?;
    let known = [
        (Signal::HUP, "SIGHUP"),
        (Signal::INT, "SIGINT"),
        (Signal::QUIT, "SIGQUIT"),
        (Signal::ILL, "SIGILL"),
        (Signal::TRAP, "SIGTRAP"),
        (Signal::ABORT, "SIGABRT"),
        (Signal::BUS, "SIGBUS"),
        (Signal::FPE, "SIGFPE"),
        (Signal::KILL, "SIGKILL"),
        (Signal::USR1, "SIGUSR1"),
        (Signal::SEGV, "SIGSEGV"),
        (Signal::USR2, "SIGUSR2"),
        (Signal::PIPE, "SIGPIPE"),
        (Signal::ALARM, "SIGALRM"),
        (Signal::TERM, "SIGTERM"),
        (Signal::XCPU, "SIGXCPU"),
        (Signal::XFSZ, "SIGXFSZ"),
        (Signal::VTALARM, "SIGVTALRM"),
        (Signal::PROF, "SIGPROF"),
        (Signal::SYS, "SIGSYS"),
    ];
    let name = known.iter().find(|(signal, _)| signal.as_raw() == number).map(|(_, name)| (*name).to_owned());
    Some(name.unwrap_or_else(|| format!("signal {number}")))
}

#[cfg(windows)]
fn signal_name(_: ExitStatus) -> Option<String> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    struct Fixture {
        programs: Programs,
        folder: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            Self { programs: Programs::new(environment::own()), folder: tempfile::tempdir().unwrap() }
        }

        fn root(&self) -> std::path::PathBuf {
            self.folder.path().canonicalize().unwrap()
        }

        async fn shell(&self, command: &str) -> Value {
            let payload = json!({ "command": command, "shell": true, "timeoutMs": 20_000 });
            self.programs.run(&self.root(), payload.as_object().unwrap()).await.unwrap()
        }

        fn start(&self, command: Value) -> Result<Value> {
            self.programs.start(&self.root(), command.as_object().unwrap())
        }
    }

    fn by_id(id: &Value) -> Payload {
        json!({ "processId": id }).as_object().unwrap().clone()
    }

    fn lives(pid: &str) -> bool {
        // A process that ended but was not collected yet has the state Z.
        std::fs::read_to_string(format!("/proc/{}/stat", pid.trim()))
            .is_ok_and(|stat| !stat.rsplit(')').next().unwrap().trim_start().starts_with('Z'))
    }

    async fn ends(pid: &str) -> bool {
        for _ in 0..100 {
            if !lives(pid) {
                return true;
            }
            sleep(Duration::from_millis(20)).await;
        }
        false
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn ends_what_a_program_leaves_behind() {
        let fixture = Fixture::new();
        // After the program itself has ended.
        let left = fixture.shell("sleep 30 & echo $!").await;
        assert!(ends(left["stdout"].as_str().unwrap()).await);
        // On request, with a child of a child, and one that does not listen to a polite signal.
        let started = fixture
            .start(json!({ "command": "trap '' TERM HUP; (sleep 30 & echo $!; sleep 30) & wait", "shell": true }))
            .unwrap();
        let program = by_id(&started["processId"]);
        let pid = loop {
            let seen = fixture.programs.poll(&program).unwrap()["stdout"].as_str().unwrap().to_owned();
            if seen.ends_with('\n') {
                break seen;
            }
            sleep(Duration::from_millis(10)).await;
        };
        assert!(lives(&pid));
        fixture.programs.stop(&program).await.unwrap();
        assert!(ends(&pid).await);
        // When the app closes.
        let left = fixture.start(json!({ "command": "echo $$; exec sleep 30", "shell": true })).unwrap();
        let program = fixture.programs.find(&by_id(&left["processId"])).unwrap();
        while program.progress().stdout.text.is_empty() {
            sleep(Duration::from_millis(10)).await;
        }
        let pid = program.progress().stdout.text.clone();
        fixture.programs.stop_all().await;
        assert!(ends(&pid).await);
        assert_eq!(fixture.start(json!({ "command": "true" })), Err(told(STOPPING)));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn does_not_wait_for_ever_for_a_program_that_left_the_group() {
        let fixture = Fixture::new();
        let started = Instant::now();
        let result = fixture.shell("setsid sleep 6 & echo $!; sleep 0.2").await;
        assert_eq!(result["exitCode"], 0);
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        assert!(!result["stdout"].as_str().unwrap().is_empty());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_program_has_no_terminal() {
        let result = Fixture::new().shell("cut -d' ' -f1,6,7 /proc/$$/stat; true < /dev/tty").await;
        let stat = result["stdout"].as_str().unwrap();
        let [pid, session, terminal] = stat.split_whitespace().collect::<Vec<_>>()[..] else { panic!("{stat}") };
        assert_eq!((session, terminal), (pid, "0"));
        assert_ne!(result["exitCode"], 0);
    }

    #[tokio::test]
    async fn finds_only_the_listed_environment() {
        let mut parent = environment::own();
        parent.insert("OPENAI_API_KEY".into(), "secret".into());
        let folder = tempfile::tempdir().unwrap();
        let programs = Programs::new(parent);
        let payload = json!({ "command": "env", "env": { "ADDED": "1" } });
        let root = folder.path().canonicalize().unwrap();
        let output = programs.run(&root, payload.as_object().unwrap()).await.unwrap();
        let output = output["stdout"].as_str().unwrap();
        assert!(output.contains("ADDED=1") && output.contains("PATH=") && !output.contains("secret"), "{output}");
    }

    #[tokio::test]
    async fn input_has_a_limit_and_a_program_may_refuse_it() {
        let fixture = Fixture::new();
        let write = |id: &Value, length: usize| {
            let mut payload = by_id(id);
            payload.insert("input".into(), "x".repeat(length).into());
            fixture.programs.write(&payload)
        };
        let deaf = fixture.start(json!({ "command": "sleep", "args": ["30"] })).unwrap();
        let mut full = None;
        for _ in 0..8 {
            if let Err(error) = write(&deaf["processId"], 60_000) {
                full = Some(error);
                break;
            }
            sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(full, Some(told("Process input buffer is full.")));
        let closed = fixture.start(json!({ "command": "sleep", "args": ["30"], "stdinClosed": true })).unwrap();
        assert_eq!(write(&closed["processId"], 1), Err(told("The program was started without input.")));
        fixture.programs.stop_all().await;
    }

    #[tokio::test]
    async fn remembers_a_limited_number_of_programs() {
        let fixture = Fixture::new();
        let first = fixture.start(json!({ "command": "true" })).unwrap();
        let first = fixture.programs.find(&by_id(&first["processId"])).unwrap();
        first.wait().await;
        for _ in 0..MAX_REMEMBERED {
            let next = fixture.start(json!({ "command": "true" })).unwrap();
            fixture.programs.find(&by_id(&next["processId"])).unwrap().wait().await;
        }
        assert_eq!(fixture.programs.list().as_array().unwrap().len(), MAX_REMEMBERED);
        assert!(fixture.programs.find(&by_id(&first.id.as_str().into())).is_err());
    }

    #[test]
    fn puts_letters_together_again() {
        let mut output = Output::default();
        for bytes in [&b"a\xf0\x9f"[..], b"\x8c", b"\xb1b\xff", b"\xc3"] {
            output.push(bytes);
        }
        assert_eq!(output.text, "a🌱b\u{fffd}");
        output.end();
        assert_eq!(output.text, "a🌱b\u{fffd}\u{fffd}");
        let mut cut = Output::default();
        cut.push(b"a\xf0\x9f");
        cut.truncated = true;
        cut.end();
        assert_eq!(cut.text, "a");
    }
}
