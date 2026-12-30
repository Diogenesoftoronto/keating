//! The tools of a lesson. Their names, words, schemas and risks are those of
//! the web app, recorded in `desktop/contract/tools.json`. Only the words
//! about pages in HTML differ, because this app opens them in a browser.
//!
//! As there, the model is not offered tools for making quizzes and decks: it
//! writes those in the lesson language. Neither are there tools to look up the
//! learner's profile, goals and due cards: all of that is in the prompt.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};

use keating_core::{
    failure::{Result, told},
    workspace::Workspace,
};
use keating_store::Store;
use serde::Deserialize;
use serde_json::Value;

use crate::{
    ask::ToolText,
    search::Search,
    tool::{self, Call, Outcome, Risk, Tool},
};

mod grading;
mod learner;
mod pages;
mod workspace;

#[derive(Deserialize)]
struct Recorded {
    #[serde(flatten)]
    text: ToolText,
    risk: Risk,
}

static RECORDED: LazyLock<HashMap<String, Recorded>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct File {
        tools: Vec<Recorded>,
    }
    let file = include_str!("../../../../contract/tools.json");
    let file: File = serde_json::from_str(file).expect("the recorded tools can be read");
    let reword = |mut tool: Recorded| {
        for (there, here) in pages::WORDS {
            tool.text.description = tool.text.description.replace(there, here);
        }
        (tool.text.name.clone(), tool)
    };
    file.tools.into_iter().map(reword).collect()
});

/// The tool with this name in the web app, done by a Rust function.
fn recorded<T, R, O>(name: &str, on: &T, run: fn(T, Call) -> R) -> Arc<dyn Tool>
where
    T: Clone + Send + Sync + 'static,
    R: Future<Output = Result<O>> + Send + 'static,
    O: Into<Outcome>,
{
    let Recorded { text, risk } = &RECORDED[name];
    tool::from_function(text.clone(), *risk, on.clone(), run)
}

/// Data that a tool hands to a screen inside its text, as the web app marks it: a JSON text in a JSON text.
fn marked(name: &str, data: &Value) -> String {
    format!("<{name} json={} />", Value::from(data.to_string()))
}

/// The tools of a plain lesson. They write into the learner's records.
pub fn of_a_lesson(store: &Store) -> Vec<Arc<dyn Tool>> {
    vec![
        recorded("feedback", store, grading::feedback),
        recorded("grade_quiz", store, grading::grade_quiz),
        recorded("grade_question_checks", store, grading::grade_question_checks),
        recorded("remember_learner_profile", store, learner::remember),
        recorded("set_learner_goal", store, learner::set_goal),
        recorded("update_goal_step", store, learner::update_goal_step),
        recorded("revise_study_plan", store, learner::revise_study_plan),
        recorded("animate", store, pages::animate),
        recorded("interactive_page", &(), pages::interactive_page),
    ]
}

/// The name of the tool that searches the web.
pub const SEARCH: &str = "client-web-search";

/// The tool that searches the web.
pub fn of_the_web(search: &Arc<dyn Search>) -> Arc<dyn Tool> {
    recorded(SEARCH, search, search_the_web)
}

async fn search_the_web(search: Arc<dyn Search>, call: Call) -> Result<String> {
    let query = call.text("query");
    if query.is_empty() {
        return Err(told("A web search query is required."));
    }
    let found = search.search(query).await?;
    call.trust.has_read_the_web();
    Ok(found)
}

/// The tools for a folder on this computer. Its programs run with the learner's own rights.
pub fn of_a_workspace(workspace: &Arc<Workspace>) -> Vec<Arc<dyn Tool>> {
    vec![
        recorded("workspace_inspect", workspace, workspace::inspect),
        recorded("workspace_exec", workspace, workspace::execute),
        recorded("workspace_change", workspace, workspace::change),
    ]
}

#[cfg(test)]
mod tests {
    use keating_cases::{Answer, gives, hold};
    use keating_contracts::message::Message;
    use keating_store::fake::Memory;
    use regex::Regex;
    use serde_json::{Map, json};

    use super::*;
    use crate::{answers::Boxed, arguments, clock, plans, tool::Trust};

    fn call(tool: &Arc<dyn Tool>, arguments: &Value, said: &[Message]) -> Call {
        Call {
            id: "call".into(),
            arguments: arguments::check(tool.text(), arguments).unwrap(),
            session: "lesson".into(),
            said: said.to_vec(),
            trust: Trust::default(),
            stop: Default::default(),
        }
    }

    /// What a tool of a lesson says, and beside it the data for a card.
    async fn answer(store: &Store, name: &str, arguments: &Value, said: &[Message]) -> Value {
        let tools = of_a_lesson(store);
        let tool = tools.iter().find(|tool| tool.text().name == name).unwrap().clone();
        let call = call(&tool, arguments, said);
        match tool.run(call).await {
            Ok(outcome) => read(outcome.content[0]["text"].as_str().unwrap()),
            Err(failure) => json!({ "error": failure.to_string() }),
        }
    }

    fn read(text: &str) -> Value {
        let card = text.split_once("\n\n<").and_then(|(words, card)| Some((words, card.split_once(" json=")?)));
        let Some((words, (name, data))) = card else { return text.into() };
        let data: String = serde_json::from_str(data.strip_suffix(" />").unwrap()).unwrap();
        json!({ "text": words, name: serde_json::from_str::<Value>(&data).unwrap() })
    }

    /// What was done and saved. Names that contain chance lose it.
    fn done(answers: Vec<Value>, saved: Map<String, Value>) -> Answer {
        let mut text = json!({ "answers": answers, "saved": saved }).to_string();
        for (name, short) in [
            (r"\b(goal|step\d+)-[0-9a-f]{12}\b", "${1}-new"),
            (r"\b\d{13}-[0-9a-f]{9}\b", "new"),
            (r"\bplan-rev-[0-9a-f-]{36}\b", "plan-rev-new"),
        ] {
            text = Regex::new(name).unwrap().replace_all(&text, short).into_owned();
        }
        gives(serde_json::from_str::<Value>(&text).unwrap())
    }

    /// Lets one case run in a store of its own.
    fn run<R: Future<Output = Answer>>(memory: &Arc<Memory>, now: i64, work: impl FnOnce(Store) -> R) -> Answer {
        memory.set_time(now);
        clock::STOPPED.set(Some(now));
        let folder = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async { work(memory.store(folder.path())).await })
    }

    /// The place of a new record in its store depends on chance, so they stand in the order of what they are about.
    fn about(record: &Value) -> String {
        ["title", "signal", "topic", "id"].map(|field| record[field].as_str().unwrap_or_default()).join("|")
    }

    #[test]
    fn a_tool_says_and_saves_what_that_of_the_web_app_does() {
        hold("lesson-tools", |_, args, now| {
            let memory = Arc::new(Memory::default());
            for (kind, records) in args.get::<HashMap<String, Vec<Value>>>(0) {
                for record in records {
                    memory.set(&format!("keating-db/{kind}"), record["id"].as_str().unwrap(), record.clone());
                }
            }
            run(&memory, now.unwrap(), async |store| {
                let mut answers = Vec::new();
                let said = args.get::<Option<Vec<Message>>>(3).unwrap_or_default();
                for (name, arguments) in args.get::<Vec<(String, Value)>>(1) {
                    answers.push(answer(&store, &name, &arguments, &said).await);
                }
                let mut saved = Map::new();
                for kind in args.get::<Vec<String>>(2) {
                    let mut records = store.learning().all(&kind).await.unwrap();
                    records.sort_by_key(about);
                    saved.insert(kind, records.into());
                }
                done(answers, saved)
            })
        });
    }

    #[test]
    fn a_plan_is_changed_or_a_change_is_proposed_as_in_the_web_app() {
        const SETTINGS: &str = "keating_ui_settings";
        hold("plan-changes", |_, args, now| {
            run(&Arc::default(), now.unwrap(), async |store| {
                store.ready().await.unwrap();
                for (name, value) in args.get::<HashMap<String, Value>>(0) {
                    let text = value.to_string();
                    let saving = if name == SETTINGS {
                        store.settings().set_text(&name, &text)
                    } else {
                        store.activities().set(&name, &text)
                    };
                    saving.await.unwrap();
                }
                let (mut answers, mut proposals) = (Vec::new(), Vec::new());
                for step in args.get::<Vec<Value>>(1) {
                    if let Some(number) = step["proposal"].as_u64() {
                        let id = proposals.get(number as usize).map_or("unknown", String::as_str);
                        let status = plans::settle(&store, id, step["agrees"] == true).await.unwrap();
                        answers.push(json!(status));
                        continue;
                    }
                    let answer = answer(&store, "revise_study_plan", &step, &[]).await;
                    proposals.extend(answer["keating-plan-revision"]["id"].as_str().map(str::to_owned));
                    answers.push(answer);
                }
                let names = ["openui-shared-actions", "plan-revision-history"]
                    .map(|kind| format!("keating:{kind}:v1:plan-doc"));
                let mut saved = store.activities().texts(names).await.unwrap();
                for name in [SETTINGS, "keating:plan-revision-proposals:v1"] {
                    saved.extend(store.settings().text(name).map(|text| (name.to_owned(), text)));
                }
                done(
                    answers,
                    saved.into_iter().map(|(name, text)| (name, serde_json::from_str(&text).unwrap())).collect(),
                )
            })
        });
    }

    #[test]
    fn every_word_of_the_web_app_that_is_not_true_here_is_still_there_to_be_changed() {
        let web: Value = serde_json::from_str(include_str!("../../../../contract/tools.json")).unwrap();
        let web: Vec<_> = web["tools"].as_array().unwrap().iter().map(|tool| tool["description"].to_string()).collect();
        for (there, here) in pages::WORDS {
            let written = Value::from(there).to_string();
            let count: usize = web.iter().map(|words| words.matches(written.trim_matches('"')).count()).sum();
            assert_eq!(count, 1, "{there}");
            assert!(RECORDED.values().any(|tool| tool.text.description.contains(here)), "{here}");
        }
        for untrue in ["inline in the chat", "next message", "chat column", "to tutor", "what was sent"] {
            let tool = RECORDED.values().find(|tool| tool.text.description.contains(untrue));
            assert!(tool.is_none(), "{untrue}: {}", tool.unwrap().text.name);
        }
    }

    #[tokio::test]
    async fn the_result_of_a_page_is_copied_and_a_page_without_one_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let store = Arc::new(Memory::default()).store(folder.path());
        let mut page =
            json!({ "title": "Tides", "description": "Shows how the moon pulls the sea.", "html": "<p>Sea</p>" });
        let ready =
            "The interactive page “Tides” is ready. The learner opens it in their browser from the card in the chat.";
        let answered = answer(&store, "interactive_page", &page, &[]).await;
        assert_eq!(answered["text"], ready);
        assert_eq!(answered["keating-interactive"]["html"], page["html"]);

        page["purpose"] = "exercise".into();
        let refused = answer(&store, "interactive_page", &page, &[]).await;
        assert!(
            refused["error"].as_str().unwrap().starts_with("A page with purpose \"exercise\" must call keating.share")
        );

        page["html"] = "<button onclick='keating.share({})'>Done</button>".into();
        let answered = answer(&store, "interactive_page", &page, &[]).await;
        assert_eq!(
            answered["text"],
            format!("{ready} They copy their result there and paste it into a message to you.")
        );
        assert_eq!(answered["keating-interactive"]["purpose"], "exercise");
    }

    /// Knows only the tides.
    struct Almanac;

    impl Search for Almanac {
        fn search<'a>(&'a self, query: &'a str) -> Boxed<'a, Result<String>> {
            let found = if query == "tides" { Ok("The moon.".to_owned()) } else { Err(told("Nothing is known.")) };
            Box::pin(async { found })
        }
    }

    #[tokio::test]
    async fn after_a_search_nothing_runs_that_a_web_page_could_have_asked_for() {
        let tool = of_the_web(&(Arc::new(Almanac) as _));
        for (query, found) in [
            (" tides\n", Ok("The moon.")),
            (" ", Err("A web search query is required.")),
            ("sun", Err("Nothing is known.")),
        ] {
            let call = call(&tool, &json!({ "query": query }), &[]);
            let trust = call.trust.clone();
            let outcome = tool.clone().run(call).await;
            assert_eq!(trust.allows(Risk::CodeExecution).is_ok(), found.is_err());
            assert!(trust.allows(Risk::StateChange).is_ok());
            let outcome = outcome.map(|outcome| outcome.content[0]["text"].as_str().unwrap().to_owned());
            assert_eq!(outcome.map_err(|failure| failure.to_string()), found.map(str::to_owned).map_err(str::to_owned));
        }
    }
}
