//! The conversation as a provider takes it: answers of other models, broken
//! answers, pictures for a model without eyes, calls that no tool answered.

use std::{borrow::Cow, collections::HashMap};

use keating_contracts::{
    message::{Message, Part, Role, StopReason, ToolCall},
    model::Model,
};
use serde_json::{Map, Value};

const NO_PICTURE: &str = "(image omitted: model does not support images)";
const NO_TOOL_PICTURE: &str = "(tool image omitted: model does not support images)";

/// `rename` makes an id that the provider accepts from one that another model made, in the answer that it gets.
pub fn for_provider<'a>(
    messages: &'a [Message],
    model: &Model,
    rename: impl Fn(&str, &Message) -> String,
) -> Vec<Cow<'a, Message>> {
    let mut history = Vec::with_capacity(messages.len());
    let mut renamed = HashMap::new();
    // The calls of the last answer that still wait for their results.
    let mut waiting: Vec<(String, String)> = Vec::new();
    for message in messages {
        let role = message.role();
        if matches!(role, Role::Assistant | Role::User) {
            history.extend(waiting.drain(..).map(|(id, name)| Cow::Owned(no_result(&id, &name))));
        }
        match role {
            Role::User => history.push(without_pictures(message, model, NO_PICTURE)),
            // A broken answer would only confuse the model, and some providers refuse it.
            Role::Assistant if matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted)) => {}
            Role::Assistant => {
                let answer = answer_for(message, model, &rename, &mut renamed);
                waiting = answer.tool_calls().map(|call| (call.id.to_owned(), call.name.to_owned())).collect();
                history.push(answer);
            }
            Role::ToolResult => {
                let mut result = without_pictures(message, model, NO_TOOL_PICTURE);
                let (id, _) = message.answered_call();
                if let Some(new) = renamed.get(id) {
                    result.to_mut().set("toolCallId", String::clone(new));
                }
                waiting.retain(|(waiting, _)| waiting != result.answered_call().0);
                history.push(result);
            }
            Role::Other => {}
        }
    }
    history.extend(waiting.into_iter().map(|(id, name)| Cow::Owned(no_result(&id, &name))));
    history
}

fn no_result(id: &str, name: &str) -> Message {
    let call = ToolCall { id, name, arguments: &Value::Null };
    Message::tool_result(call, vec![Part::Text("No result provided").into()], Value::Null, true, 0)
}

fn without_pictures<'a>(message: &'a Message, model: &Model, instead: &str) -> Cow<'a, Message> {
    if model.takes("image") || !message.parts().any(|part| matches!(part, Part::Image(_))) {
        return Cow::Borrowed(message);
    }
    let mut parts: Vec<Value> = Vec::new();
    for part in message.parts() {
        match part {
            // One sentence stands for all pictures in a row.
            Part::Image(_) if parts.last().is_some_and(|last| last["text"] == instead) => {}
            Part::Image(_) => parts.push(Part::Text(instead).into()),
            other => parts.push(other.into()),
        }
    }
    let mut message = message.clone();
    message.set("content", parts);
    Cow::Owned(message)
}

/// Thoughts and signatures mean something only to the model that wrote them.
fn answer_for<'a>(
    message: &'a Message,
    model: &Model,
    rename: impl Fn(&str, &Message) -> String,
    renamed: &mut HashMap<String, String>,
) -> Cow<'a, Message> {
    let is_same = message.model() == (model.provider(), model.id()) && message.get("api") == model.api();
    let has_empty_thoughts = message
        .get("content")
        .as_array()
        .is_some_and(|parts| parts.iter().any(|part| part["type"] == "thinking" && !is_worth_keeping(part)));
    if is_same && !has_empty_thoughts {
        return Cow::Borrowed(message);
    }
    let mut answer = message.clone();
    let parts = std::mem::take(answer.content_mut());
    *answer.content_mut() = parts
        .into_iter()
        .filter_map(|mut part| {
            let kind = part["type"].as_str().unwrap_or_default();
            match kind {
                "thinking" if is_same => is_worth_keeping(&part).then_some(part),
                "thinking" => {
                    let text = part["thinking"].as_str().filter(|text| !text.trim().is_empty())?;
                    (part["redacted"] != true).then(|| Part::Text(text).into())
                }
                "text" if !is_same => part["text"].as_str().map(|text| Part::Text(text).into()),
                "toolCall" if !is_same => {
                    part.as_object_mut().map(|fields: &mut Map<_, _>| fields.shift_remove("thoughtSignature"));
                    let id = part["id"].as_str().unwrap_or_default().to_owned();
                    let new = rename(&id, message);
                    part["id"] = new.clone().into();
                    renamed.insert(id, new);
                    Some(part)
                }
                _ => Some(part),
            }
        })
        .collect();
    Cow::Owned(answer)
}

fn is_worth_keeping(thinking: &Value) -> bool {
    let is_filled = |field: &str| thinking[field].as_str().is_some_and(|text| !text.is_empty());
    thinking["redacted"] == true
        || is_filled("thinkingSignature")
        || thinking["thinking"].as_str().is_some_and(|text| !text.trim().is_empty())
}
