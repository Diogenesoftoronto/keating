//! The folder in which the tutor can work: it reads files there, runs programs
//! and changes files. The Rust version of `createWorkspaceCapabilityTools` in
//! `web/src/keating/browser-tools/workspace.ts`, as far as it is about a folder
//! on this computer.

use std::{sync::Arc, time::Duration};

use keating_core::{
    failure::{Failure, Result, told},
    workspace::Workspace,
};
use serde_json::{Value, json};
use tokio::{select, time::sleep};
use tokio_util::sync::CancellationToken;

use crate::tool::Call;

/// How many letters of one text the model reads.
const MOST: usize = 12_000;

/// One thing after the other, each with its text. The error of one that failed is a text too.
type Section = Result<String, String>;

pub async fn inspect(workspace: Arc<Workspace>, call: Call) -> Result<String> {
    let mut sections = Vec::new();
    for request in call.list("requests") {
        let path = request["path"].as_str().map(str::trim).filter(|path| !path.is_empty()).unwrap_or(".");
        let ask = |operation| workspace.execute(operation, json!({ "path": path }));
        let (verb, section) = match request["operation"].as_str().unwrap_or_default() {
            "list" => ("List", ask("fs.list").await.map(|entries| listed(path, &entries))),
            "read" => ("Read", ask("fs.read").await.map(|file| written(&file))),
            _ => ("Diff", ask("source.diff").await.map(|program| ran(&program))),
        };
        sections.push(section.map_err(|failure| failed(verb, path, failure)));
    }
    report(sections)
}

/// Stops at the first command that fails: the next ones may count on it.
pub async fn execute(workspace: Arc<Workspace>, call: Call) -> Result<String> {
    let mut sections = Vec::new();
    for command in call.list("commands") {
        let mut order = json!({ "command": command["command"], "stdinClosed": true });
        match command["args"].as_array() {
            Some(args) if !args.is_empty() => order["args"] = command["args"].clone(),
            // A whole line, as one would type it.
            _ => order["shell"] = true.into(),
        }
        for (field, name) in [("cwd", "cwd"), ("timeoutMs", "timeout_ms")] {
            if !command[name].is_null() {
                order[field] = command[name].clone();
            }
        }
        if !run(&workspace, order, &call.stop, &mut sections).await {
            break;
        }
    }
    report(sections)
}

/// Stops at the first edit that fails, or whose test does.
pub async fn change(workspace: Arc<Workspace>, call: Call) -> Result<String> {
    let mut sections = Vec::new();
    for edit in call.list("edits") {
        let path = edit["path"].as_str().unwrap_or_default();
        let order = json!({ "path": path, "search": edit["search"], "replace": edit["replace"] });
        let edited = workspace.execute("fs.edit", order).await;
        let is_done = edited.is_ok();
        let section = edited.map(|_| format!("# Edited {path}"));
        sections.push(section.map_err(|failure| failed("Edit", path, failure)));
        if !is_done {
            break;
        }
        if let Some(script) = edit["test_script"].as_str().filter(|script| !script.trim().is_empty()) {
            let order = json!({ "command": script, "shell": true, "stdinClosed": true });
            if !run(&workspace, order, &call.stop, &mut sections).await {
                break;
            }
        }
    }
    report(sections)
}

/// Runs a program to its end, and says whether it went well.
async fn run(workspace: &Arc<Workspace>, order: Value, stop: &CancellationToken, sections: &mut Vec<Section>) -> bool {
    let command = order["command"].as_str().unwrap_or_default().to_owned();
    match ended(workspace.clone(), order, stop.clone()).await {
        Ok(program) => {
            sections.push(Ok(ran(&program)));
            program["exitCode"] == 0 && program["timedOut"] != true
        }
        Err(failure) => {
            sections.push(Err(failed("Command", &command, failure)));
            false
        }
    }
}

/// The program after its end. It runs on a task of its own, because this one
/// ends at once when the learner stops the tutor, and the program must end too.
async fn ended(workspace: Arc<Workspace>, order: Value, stop: CancellationToken) -> Result<Value> {
    let work = async move {
        let program = workspace.execute("process.start", order).await?;
        let name = json!({ "processId": program["processId"] });
        let mut pause = Duration::from_millis(5);
        loop {
            select! {
                () = stop.cancelled() => return workspace.execute("process.stop", name).await,
                () = sleep(pause) => {}
            }
            let program = workspace.execute("process.poll", name.clone()).await?;
            if program["running"] == false {
                return Ok(program);
            }
            pause = (pause * 2).min(Duration::from_millis(100));
        }
    };
    tokio::spawn(work).await.map_err(Failure::hidden)?
}

fn listed(path: &str, entries: &Value) -> String {
    let lines = entries.as_array().into_iter().flatten().map(|entry| {
        let sign = if entry["isDir"] == true { "📁" } else { "📄" };
        format!("{sign} {}", entry["path"].as_str().unwrap_or_default())
    });
    let title = format!("# Project Files: {}\n", if path == "." { "/" } else { path });
    std::iter::once(title).chain(lines).collect::<Vec<_>>().join("\n")
}

fn written(file: &Value) -> String {
    let [path, content] = ["path", "content"].map(|field| file[field].as_str().unwrap_or_default());
    format!("# {path}\n({} bytes)\n\n{}", content.len(), shortened(content))
}

fn ran(program: &Value) -> String {
    let args = program["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let line: Vec<_> = program["command"].as_str().into_iter().chain(args).collect();
    let code = match (&program["exitCode"], program["signal"].as_str()) {
        (_, Some(signal)) => format!("signal {signal}"),
        (Value::Null, None) => "unknown".to_owned(),
        (code, None) => code.to_string(),
    };
    let late = if program["timedOut"] == true { " (timed out)" } else { "" };
    let mut text =
        format!("# $ {}\n- exit code: {code}\n- duration: {}ms{late}\n", line.join(" "), program["durationMs"]);
    let outputs = ["stdout", "stderr"].map(|name| (name, program[name].as_str().unwrap_or_default()));
    for (name, output) in outputs.into_iter().filter(|(_, output)| !output.is_empty()) {
        let is_cut = program[format!("{name}Truncated")] == true;
        let end = if is_cut { "\n[truncated]" } else { "" };
        text.push_str(&format!("\n## {name}\n```\n{}{end}\n```", shortened(output)));
    }
    if outputs.iter().all(|(_, output)| output.is_empty()) {
        text.push_str("\n(no output)");
    }
    text
}

/// A long text without its middle. The beginning says what it is, and the end how it went.
fn shortened(text: &str) -> String {
    let letters = text.chars().count();
    if letters <= MOST {
        return text.to_owned();
    }
    let at = |letter: usize| text.char_indices().nth(letter).map_or(text.len(), |(at, _)| at);
    let (start, end) = (&text[..at(MOST / 2)], &text[at(letters - MOST / 2)..]);
    format!("{start}\n\n[{} letters are left out here. Read them in smaller parts.]\n\n{end}", letters - MOST)
}

fn failed(verb: &str, name: &str, failure: Failure) -> String {
    format!("# {verb} Failed: {name}\n\n{}", failure.for_learner("The system did not allow this."))
}

/// All sections together. It is a failure only when nothing worked.
fn report(sections: Vec<Section>) -> Result<String> {
    let has_failed = sections.iter().all(Result::is_err);
    let texts: Vec<_> = sections.into_iter().map(|section| section.unwrap_or_else(|failure| failure)).collect();
    let text = texts.join("\n\n---\n\n");
    if has_failed { Err(told(text)) } else { Ok(text) }
}

#[cfg(all(test, unix))]
mod tests {
    use std::{fs, path::Path, time::Instant};

    use keating_core::environment;

    use super::*;
    use crate::{
        tool::{Outcome, Tool},
        tools::of_a_workspace,
    };

    struct Work {
        folder: tempfile::TempDir,
        workspace: Arc<Workspace>,
        stop: CancellationToken,
    }

    fn work() -> Work {
        let folder = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(folder.path(), environment::own()).unwrap();
        fs::create_dir(folder.path().join("src")).unwrap();
        fs::write(folder.path().join("src/tide.txt"), "The moon pulls.\n").unwrap();
        fs::write(folder.path().join("notes.md"), "# Tides\n").unwrap();
        Work { folder, workspace: workspace.into(), stop: CancellationToken::new() }
    }

    impl Work {
        fn root(&self) -> &Path {
            self.folder.path()
        }

        async fn call(&self, name: &str, arguments: Value) -> Result<Outcome> {
            let tools = of_a_workspace(&self.workspace);
            let tool = tools.iter().find(|tool| tool.text().name == name).unwrap().clone();
            let (id, session) = Default::default();
            Tool::run(tool, Call { id, arguments, session, trust: Default::default(), stop: self.stop.clone() }).await
        }

        async fn says(&self, name: &str, arguments: Value) -> String {
            let outcome = self.call(name, arguments).await.unwrap();
            let text = outcome.content[0]["text"].as_str().unwrap();
            regex::Regex::new(r"\d+ms").unwrap().replace_all(text, "0ms").into_owned()
        }

        async fn fails(&self, name: &str, arguments: Value) -> String {
            self.call(name, arguments).await.unwrap_err().to_string()
        }
    }

    #[tokio::test]
    async fn files_are_read_together_and_a_missing_one_hides_no_other() {
        let work = work();
        let requests = json!([
            { "operation": "list" },
            { "operation": "read", "path": "src/tides.txt" },
            { "operation": "read", "path": "/workspace/src/tide.txt" },
        ]);
        assert_eq!(
            work.says("workspace_inspect", json!({ "requests": requests })).await,
            "# Project Files: /\n\n📄 notes.md\n📁 src\n\n---\n\n\
             # Read Failed: src/tides.txt\n\nThe file or folder does not exist.\n\n---\n\n\
             # src/tide.txt\n(16 bytes)\n\nThe moon pulls.\n"
        );
        let requests = json!([{ "operation": "read", "path": "../secret" }]);
        assert_eq!(
            work.fails("workspace_inspect", json!({ "requests": requests })).await,
            "# Read Failed: ../secret\n\nPath must stay inside the desktop workspace."
        );
    }

    #[tokio::test]
    async fn commands_run_one_after_the_other_until_one_fails() {
        let work = work();
        let commands = json!([
            { "command": "cat tide.txt | tr a-z A-Z", "cwd": "src" },
            { "command": "printf", "args": ["%s", "$HOME | wc"] },
            { "command": "echo no >&2; exit 3" },
            { "command": "touch never" },
        ]);
        assert_eq!(
            work.says("workspace_exec", json!({ "commands": commands })).await,
            "# $ cat tide.txt | tr a-z A-Z\n- exit code: 0\n- duration: 0ms\n\n## stdout\n```\nTHE MOON PULLS.\n\n```\n\n---\n\n\
             # $ printf %s $HOME | wc\n- exit code: 0\n- duration: 0ms\n\n## stdout\n```\n$HOME | wc\n```\n\n---\n\n\
             # $ echo no >&2; exit 3\n- exit code: 3\n- duration: 0ms\n\n## stderr\n```\nno\n\n```"
        );
        assert!(!work.root().join("never").exists());
        let late = json!({ "commands": [{ "command": "sleep 60", "timeout_ms": 50 }, { "command": "touch never" }] });
        assert!(work.says("workspace_exec", late).await.ends_with("0ms (timed out)\n\n(no output)"));
        let unknown = json!({ "commands": [{ "command": "no-such-program", "args": ["x"] }] });
        assert_eq!(
            work.fails("workspace_exec", unknown).await,
            "# Command Failed: no-such-program\n\nThe program was not found."
        );
        assert!(!work.root().join("never").exists());
    }

    #[tokio::test]
    async fn a_stop_ends_the_program_too() {
        let work = work();
        let started = Instant::now();
        let stop = work.stop.clone();
        let command = json!({ "commands": [{ "command": "echo $$ > id; sleep 60" }] });
        let (outcome, ()) = tokio::join!(work.call("workspace_exec", command), async {
            while !work.root().join("id").exists() {
                sleep(Duration::from_millis(5)).await;
            }
            stop.cancel();
        });
        assert!(outcome.is_ok() && started.elapsed() < Duration::from_secs(20));
        let programs = work.workspace.execute("process.list", json!({})).await.unwrap();
        assert!(programs.as_array().unwrap().iter().all(|program| program["running"] == false), "{programs}");
    }

    #[tokio::test]
    async fn edits_stop_at_the_first_that_fails_and_tell_what_is_done() {
        let work = work();
        let edit = |search: &str, replace: &str, test: &str| json!({ "path": "src/tide.txt", "search": search, "replace": replace, "test_script": test });
        let edits = json!([
            edit("moon", "moon and the sun", "grep -c sun src/tide.txt"),
            edit("pulls", "pull", "grep pulls src/tide.txt"),
            edit("The", "Never", ""),
        ]);
        let said = work.says("workspace_change", json!({ "edits": edits })).await;
        assert_eq!(said.matches("# Edited src/tide.txt").count(), 2, "{said}");
        assert!(said.contains("## stdout\n```\n1\n") && said.contains("- exit code: 1\n"), "{said}");
        let read = || fs::read_to_string(work.root().join("src/tide.txt")).unwrap();
        assert_eq!(read(), "The moon and the sun pull.\n");

        let edits = json!([edit("The", "Our", ""), edit("nowhere", "x", ""), edit("Our", "Never", "")]);
        assert_eq!(
            work.says("workspace_change", json!({ "edits": edits })).await,
            "# Edited src/tide.txt\n\n---\n\n# Edit Failed: src/tide.txt\n\nEdit search must match exactly once."
        );
        assert_eq!(read(), "Our moon and the sun pull.\n");
    }

    #[test]
    fn a_long_text_keeps_its_beginning_and_its_end() {
        let text = format!("a{}🌊", "é".repeat(MOST));
        let short = shortened(&text);
        assert!(short.starts_with("aé") && short.ends_with("é🌊"));
        assert!(short.contains("[2 letters are left out here."), "{}", short.len());
        assert_eq!(shortened("short"), "short");
    }
}
