//! The tools of a lesson. Their names, their words and their schemas are those
//! of the web app, recorded in `desktop/contract/tools.json`.
//!
//! As there, the model is not offered tools for making quizzes and decks: it
//! writes those in the lesson language. Neither are there tools to look up the
//! learner's profile, goals and due cards: all of that is in the prompt.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};

use keating_core::failure::{Result, told};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    answers::Boxed,
    ask::ToolText,
    notebook::Notebook,
    tool::{Call, Outcome, Risk, Tool},
};

mod grading;

static TEXTS: LazyLock<HashMap<String, ToolText>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Recorded {
        tools: Vec<ToolText>,
    }
    let recorded = include_str!("../../../../contract/tools.json");
    let recorded: Recorded = serde_json::from_str(recorded).expect("the recorded tools can be read");
    recorded.tools.into_iter().map(|tool| (tool.name.clone(), tool)).collect()
});

/// A tool made of its recorded words and a function that answers with a text.
struct Written<F> {
    text: &'static ToolText,
    risk: Risk,
    run: F,
}

fn written<F, R>(name: &str, risk: Risk, run: F) -> Arc<dyn Tool>
where
    F: Fn(Call) -> R + Send + Sync + 'static,
    R: Future<Output = Result<String>> + Send + 'static,
{
    Arc::new(Written { text: &TEXTS[name], risk, run })
}

impl<F, R> Tool for Written<F>
where
    F: Fn(Call) -> R + Send + Sync + 'static,
    R: Future<Output = Result<String>> + Send + 'static,
{
    fn text(&self) -> &ToolText {
        self.text
    }

    fn risk(&self) -> Risk {
        self.risk
    }

    fn run(self: Arc<Self>, call: Call) -> Boxed<'static, Result<Outcome>> {
        Box::pin(async move {
            let text = (self.run)(call).await?;
            if text.trim().is_empty() {
                return Err(told("Tool returned an empty result."));
            }
            Ok(Outcome::text(&text).with_details(json!({ "tool": self.text.name })))
        })
    }
}

/// Data that a tool hands to a screen inside its text, as the web app marks it: a JSON text in a JSON text.
fn marked(name: &str, data: &Value) -> String {
    format!("<{name} json={} />", Value::from(data.to_string()))
}

/// The tools of a plain lesson that write into the learner's notebook.
pub fn of_a_lesson(notebook: &Arc<dyn Notebook>) -> Vec<Arc<dyn Tool>> {
    grading::tools(notebook)
}
