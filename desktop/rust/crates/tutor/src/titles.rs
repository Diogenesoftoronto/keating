//! A short name for a lesson, from the model that teaches it. The Rust version
//! of `web/src/hooks/agent/session-title.ts`.

use std::sync::Arc;

use keating_contracts::{
    message::{Message, StopReason},
    model::{Model, ThinkingLevel},
    session::{self, Session},
    text::{collapse, cut},
};

use crate::{
    answers::{Answers, Boxed, Step},
    clock, offline,
};

const TASK: &str = "\
You rename learning chat sessions. Return only a concise, specific title. No quotes. No punctuation-only titles. Maximum 7 words.";

/// Asks a model for a title. Nothing comes back when it gives none, for whatever reason:
/// the lesson keeps the title that it has, and the learner need not hear of it.
pub fn suggest(answers: &Arc<dyn Answers>, session: &Session, model: &Model) -> Boxed<'static, Option<String>> {
    // A tutor on this computer does one thing at a time, and the learner's next question would wait for the title.
    if model.provider() == offline::ID {
        return Box::pin(async { None });
    }
    let (answers, step) = (answers.clone(), step(session, model));
    Box::pin(async move {
        let answer = answers.answer(step, &mut ()).await;
        if matches!(answer.stop_reason(), Some(StopReason::Error | StopReason::Aborted)) {
            return None;
        }
        Some(clean(&answer.texts().collect::<Vec<_>>().join(" "))).filter(|title| !title.is_empty())
    })
}

fn step(session: &Session, model: &Model) -> Step {
    let preview = session::preview(session.messages());
    let text = format!("Conversation preview:\n{}\n\nCurrent title: {}", cut(&preview, 2400), session.title());
    // The web app allows 32 tokens and asks for a temperature. A model that thinks
    // uses the tokens up before it writes the title, and many refuse a temperature.
    let thinks = model.can_think();
    Step {
        model: model.clone(),
        system: TASK.to_owned(),
        messages: vec![Message::typed(&text, clock::now())],
        tools: Vec::new(),
        thinking: ThinkingLevel::Minimal,
        max_tokens: Some(if thinks { 1024 } else { 32 }),
        temperature: (!thinks).then_some(0.2),
        session: String::new(),
    }
}

/// The title without what the model was asked to leave out.
fn clean(answer: &str) -> String {
    let title = answer.trim_matches(['"', '\'', '`']);
    let label = title.get(..6).filter(|label| label.eq_ignore_ascii_case("title:"));
    cut(&collapse(&title[label.map_or(0, str::len)..]), 80).to_owned()
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};
    use serde_json::{Value, json};

    use super::*;
    use crate::answers::Live;

    fn model() -> Model {
        Model::new(serde_json::Map::new())
    }

    #[test]
    fn a_model_is_asked_and_its_title_is_cleaned_as_in_the_web_app() {
        hold("session-title", |call, args, now| match call {
            "cleanSuggestedTitle" => gives(clean(&args.get::<String>(0))),
            "sessionTitleContext" => {
                let session = json!({ "messages": args.get::<Value>(0), "title": args.get::<Value>(1) });
                let step = step(&serde_json::from_value(session).unwrap(), &model());
                let text: String = step.messages[0].texts().collect();
                let message = json!({ "role": "user", "timestamp": now, "content": text });
                gives(json!({ "systemPrompt": step.system, "messages": [message] }))
            }
            _ => panic!("{call} is not written in Rust"),
        });
    }

    /// Always gives this answer.
    struct Always(Message);

    impl Answers for Always {
        fn answer<'a>(&'a self, _: Step, _: &'a mut dyn Live) -> Boxed<'a, Message> {
            Box::pin(async { self.0.clone() })
        }
    }

    #[tokio::test]
    async fn an_answer_that_failed_is_no_title() {
        let session: Session = serde_json::from_value(json!({ "title": "Why are there" })).unwrap();
        let ask = async |model: &Model, reason: &str, text: &str| {
            let mut answer = Message::answer(model, 1);
            answer.set("stopReason", reason);
            answer.content_mut().push(json!({ "type": "text", "text": text }));
            suggest(&(Arc::new(Always(answer)) as _), &session, model).await
        };
        let title = "\"Title: Why tides rise\"";
        assert_eq!(ask(&model(), "stop", title).await.as_deref(), Some("Why tides rise"));
        assert_eq!(ask(&model(), "error", "Why ti").await, None);
        assert_eq!(ask(&model(), "stop", " \n").await, None);
        assert_eq!(ask(&offline::models()[0], "stop", title).await, None);
    }
}
