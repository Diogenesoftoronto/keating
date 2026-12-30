//! The tools of a lesson. Their names, words, schemas and risks are those of
//! the web app, recorded in `desktop/contract/tools.json`.
//!
//! As there, the model is not offered tools for making quizzes and decks: it
//! writes those in the lesson language. Neither are there tools to look up the
//! learner's profile, goals and due cards: all of that is in the prompt.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};

use keating_core::failure::{Result, told};
use keating_store::Store;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    answers::Boxed,
    ask::ToolText,
    tool::{Call, Outcome, Risk, Tool},
};

mod grading;
mod learner;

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
    file.tools.into_iter().map(|tool| (tool.text.name.clone(), tool)).collect()
});

/// A tool made of its recorded words and a function that answers with a text.
struct Written<T, R> {
    recorded: &'static Recorded,
    /// What it works with.
    on: T,
    run: fn(T, Call) -> R,
}

fn written<T, R>(name: &str, on: &T, run: fn(T, Call) -> R) -> Arc<dyn Tool>
where
    T: Clone + Send + Sync + 'static,
    R: Future<Output = Result<String>> + Send + 'static,
{
    Arc::new(Written { recorded: &RECORDED[name], on: on.clone(), run })
}

impl<T, R> Tool for Written<T, R>
where
    T: Clone + Send + Sync + 'static,
    R: Future<Output = Result<String>> + Send + 'static,
{
    fn text(&self) -> &ToolText {
        &self.recorded.text
    }

    fn risk(&self) -> Risk {
        self.recorded.risk
    }

    fn run(self: Arc<Self>, call: Call) -> Boxed<'static, Result<Outcome>> {
        Box::pin(async move {
            let text = (self.run)(self.on.clone(), call).await?;
            if text.trim().is_empty() {
                return Err(told("Tool returned an empty result."));
            }
            Ok(Outcome::text(&text).with_details(json!({ "tool": self.recorded.text.name })))
        })
    }
}

/// Data that a tool hands to a screen inside its text, as the web app marks it: a JSON text in a JSON text.
fn marked(name: &str, data: &Value) -> String {
    format!("<{name} json={} />", Value::from(data.to_string()))
}

/// The tools of a plain lesson. They write into the learner's records.
pub fn of_a_lesson(store: &Store) -> Vec<Arc<dyn Tool>> {
    vec![
        written("feedback", store, grading::feedback),
        written("grade_quiz", store, grading::grade_quiz),
        written("grade_question_checks", store, grading::grade_question_checks),
        written("remember_learner_profile", store, learner::remember),
        written("set_learner_goal", store, learner::set_goal),
        written("update_goal_step", store, learner::update_goal_step),
    ]
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};
    use keating_store::fake::Memory;
    use regex::Regex;

    use super::*;
    use crate::{arguments, tool::Trust};

    /// What a tool says, and beside it the data for a card.
    fn read(text: &str) -> Value {
        let card = text.split_once("\n\n<").and_then(|(words, card)| Some((words, card.split_once(" json=")?)));
        let Some((words, (name, data))) = card else { return text.into() };
        let data: String = serde_json::from_str(data.strip_suffix(" />").unwrap()).unwrap();
        json!({ "text": words, name: serde_json::from_str::<Value>(&data).unwrap() })
    }

    /// Names that contain chance lose it.
    fn named(value: Value) -> Value {
        let text = value.to_string();
        let text = Regex::new(r"\b(goal|step\d+)-[0-9a-f]{12}\b").unwrap().replace_all(&text, "${1}-new");
        let text = Regex::new(r"\b\d{13}-[0-9a-f]{9}\b").unwrap().replace_all(&text, "new");
        serde_json::from_str(&text).unwrap()
    }

    /// The place of a new record in its store depends on chance, so they stand in the order of what they are about.
    fn about(record: &Value) -> String {
        ["title", "signal", "topic", "id"].map(|field| record[field].as_str().unwrap_or_default()).join("|")
    }

    async fn use_tools(store: Store, calls: Vec<(String, Value)>, kinds: Vec<String>) -> Value {
        let tools = of_a_lesson(&store);
        let mut answers: Vec<Value> = Vec::new();
        for (name, arguments) in calls {
            let tool = tools.iter().find(|tool| tool.text().name == name).unwrap().clone();
            let arguments = arguments::check(tool.text(), &arguments).unwrap();
            let call = Call {
                id: "call".into(),
                arguments,
                session: "lesson".into(),
                trust: Trust::default(),
                stop: Default::default(),
            };
            answers.push(match tool.run(call).await {
                Ok(outcome) => read(outcome.content[0]["text"].as_str().unwrap()),
                Err(failure) => json!({ "error": failure.to_string() }),
            });
        }
        let mut saved = serde_json::Map::new();
        for kind in kinds {
            let mut records = store.learning().all(&kind).await.unwrap();
            records.sort_by_key(about);
            saved.insert(kind, records.into());
        }
        named(json!({ "answers": answers, "saved": saved }))
    }

    #[test]
    fn a_tool_says_and_saves_what_that_of_the_web_app_does() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        hold("lesson-tools", |_, args, now| {
            let memory = Arc::new(Memory::default());
            memory.set_time(now.unwrap());
            for (kind, records) in args.get::<HashMap<String, Vec<Value>>>(0) {
                for record in records {
                    memory.set(&format!("keating-db/{kind}"), record["id"].as_str().unwrap(), record.clone());
                }
            }
            let folder = tempfile::tempdir().unwrap();
            gives(runtime.block_on(async { use_tools(memory.store(folder.path()), args.get(1), args.get(2)).await }))
        });
    }
}
