//! `mistral-conversations`: Mistral's own protocol.

use std::{borrow::Cow, cell::RefCell, collections::HashMap};

use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
    text::trim,
};
use keating_core::failure::Result;
use serde_json::{Value, json};

use super::{Protocol, Read, Request, cut, data, headers, history, said, url};
use crate::{answer::Answer, ask::Ask, hash::short_hash, size, sse};

pub struct Conversations;

impl Protocol for Conversations {
    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let affinity = [("x-affinity", ask.session)];
        let mut headers = headers(ask.model, if ask.session.is_empty() { &[] } else { &affinity });
        self.sign(&mut headers, key)?;
        Ok(Request { url: url(ask.model, "v1/chat/completions"), headers, body: body(ask) })
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        Box::new(Reader { model: ask.model.clone(), open: None, calls: Vec::new(), is_over: false })
    }
}

fn body(ask: &Ask) -> Value {
    let model = ask.model;
    let mut body = json!({ "model": model.id(), "stream": true, "messages": messages(ask) });
    if !ask.tools.is_empty() {
        let tools = ask.tools.iter().map(|tool| {
            let function = json!({
                "name": tool.name, "description": tool.description, "parameters": tool.parameters, "strict": false,
            });
            json!({ "type": "function", "function": function })
        });
        body["tools"] = tools.collect();
    }
    let room = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    if room > 0 {
        body["max_tokens"] = room.into();
    }
    if let Some(temperature) = ask.temperature {
        body["temperature"] = temperature.into();
    }
    if !ask.session.is_empty() {
        body["prompt_cache_key"] = ask.session.into();
    }
    let level = model.nearest_thinking_level(ask.thinking);
    if model.can_think() && level != ThinkingLevel::Off {
        if ["mistral-small-2603", "mistral-small-latest", "mistral-medium-3.5"].contains(&model.id()) {
            let effort = model.mapped_level(level).and_then(Value::as_str);
            body["reasoning_effort"] = effort.unwrap_or("high").into();
        } else {
            body["prompt_mode"] = "reasoning".into();
        }
    }
    body
}

/// Mistral takes only ids of nine letters and digits.
fn nine_letters(id: &str, attempt: usize) -> String {
    const LENGTH: usize = 9;
    let plain: String = id.chars().filter(char::is_ascii_alphanumeric).collect();
    if attempt == 0 && plain.len() == LENGTH {
        return plain;
    }
    let seed = if plain.is_empty() { id } else { &plain };
    let hash = if attempt == 0 { short_hash(seed) } else { short_hash(&format!("{seed}:{attempt}")) };
    hash.chars().take(LENGTH).collect()
}

fn text(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

fn picture(mime_type: &str, data: &str) -> Value {
    json!({ "type": "image_url", "image_url": format!("data:{mime_type};base64,{data}") })
}

fn messages(ask: &Ask) -> Vec<Value> {
    let mut messages = Vec::new();
    if !ask.system.is_empty() {
        messages.push(json!({ "role": "system", "content": ask.system }));
    }
    // Whose nine letters these are. No two calls may have the same.
    let taken = RefCell::new(HashMap::new());
    let rename = |id: &str, _: &Message| {
        let mut taken = taken.borrow_mut();
        let mut names = (0..).map(|attempt| nine_letters(id, attempt));
        names.find(|name| taken.entry(name.clone()).or_insert_with(|| id.to_owned()) == id).unwrap_or_default()
    };
    let history = history::for_provider(ask.messages, ask.model, rename);
    messages.extend(history.iter().map(Cow::as_ref).filter_map(|message| match message.role() {
        Role::User => question(message),
        Role::Assistant => answer(message),
        Role::ToolResult => Some(tool_result(message)),
        Role::Other => None,
    }));
    messages
}

fn question(message: &Message) -> Option<Value> {
    if let Some(text) = message.get("content").as_str() {
        return Some(json!({ "role": "user", "content": text }));
    }
    let part = |part| match part {
        Part::Text(words) => Some(text(words)),
        Part::Image(image) => Some(picture(image.mime_type, image.data)),
        _ => None,
    };
    let content: Vec<_> = message.parts().filter_map(part).collect();
    (!content.is_empty()).then(|| json!({ "role": "user", "content": content }))
}

/// An earlier answer. Nothing when it is empty.
fn answer(message: &Message) -> Option<Value> {
    let is_filled = |text: &str| !text.trim().is_empty();
    let part = |part| match part {
        Part::Text(words) if is_filled(words) => Some(text(words)),
        Part::Thinking(thoughts) if is_filled(thoughts) => {
            Some(json!({ "type": "thinking", "thinking": [text(thoughts)] }))
        }
        _ => None,
    };
    let content: Vec<_> = message.parts().filter_map(part).collect();
    let calls = message.tool_calls().map(|call| {
        let function = json!({ "name": call.name, "arguments": call.arguments.to_string() });
        json!({ "id": call.id, "type": "function", "function": function, "index": 0 })
    });
    let calls: Vec<_> = calls.collect();
    if content.is_empty() && calls.is_empty() {
        return None;
    }
    let mut answer = json!({ "role": "assistant", "prefix": false });
    if !content.is_empty() {
        answer["content"] = content.into();
    }
    if !calls.is_empty() {
        answer["tool_calls"] = calls.into();
    }
    Some(answer)
}

fn tool_result(message: &Message) -> Value {
    let (id, name) = message.answered_call();
    let words = message.texts().collect::<Vec<_>>().join("\n");
    let pictures = message.parts().filter_map(|part| match part {
        Part::Image(image) => Some(picture(image.mime_type, image.data)),
        _ => None,
    });
    let pictures: Vec<_> = pictures.collect();
    let words = match trim(&words) {
        "" if pictures.is_empty() => "(no tool output)",
        "" => "(see attached image)",
        words => words,
    };
    let mark = if message.is_tool_error() { "[tool error] " } else { "" };
    let content: Vec<_> = std::iter::once(text(&format!("{mark}{words}"))).chain(pictures).collect();
    json!({ "role": "tool", "tool_call_id": id, "name": name, "content": content })
}

struct Reader {
    model: Model,
    /// The text or thought that is arriving, and whether it is a thought.
    open: Option<(usize, bool)>,
    /// The calls by their number, or else by their id, with their places.
    calls: Vec<(Value, usize)>,
    is_over: bool,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String> {
        if self.is_over || event.data.trim() == "[DONE]" {
            self.is_over = true;
            return Ok(());
        }
        let chunk = data(event)?;
        if !chunk["choices"].is_array() {
            return Err(format!("Mistral API error: {}", said(&chunk).unwrap_or_default()));
        }
        if let Some(id) = chunk["id"].as_str().filter(|_| answer.message().get("responseId").is_null()) {
            answer.message_mut().set("responseId", id);
        }
        if chunk["usage"].is_object() {
            answer.spend(&self.model, usage_of(&chunk["usage"]), 1.0);
        }
        let choice = &chunk["choices"][0];
        if let Some(word) = choice["finish_reason"].as_str().filter(|word| !word.is_empty()) {
            let reason = match word {
                "stop" => StopReason::Stop,
                "length" | "model_length" => StopReason::Length,
                "tool_calls" => StopReason::ToolUse,
                _ => StopReason::Error,
            };
            answer.stop(word, reason);
        }
        let delta = &choice["delta"];
        if let Some(text) = delta["content"].as_str() {
            self.text(answer, text, false);
        }
        for part in delta["content"].as_array().into_iter().flatten() {
            match part["type"].as_str() {
                Some("thinking") => {
                    let thoughts = part["thinking"].as_array().into_iter().flatten();
                    let thoughts: String = thoughts.filter_map(|thought| thought["text"].as_str()).collect();
                    if !thoughts.is_empty() {
                        self.text(answer, &thoughts, true);
                    }
                }
                Some("text") => self.text(answer, part["text"].as_str().unwrap_or_default(), false),
                _ => part.as_str().into_iter().for_each(|text| self.text(answer, text, false)),
            }
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            self.call(answer, call);
        }
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        self.close(answer);
        for (_, at) in &self.calls {
            answer.end(*at);
        }
        match answer.stop_reason() {
            StopReason::Pending => Err("Mistral stream ended without a finish reason".to_owned()),
            StopReason::Error => {
                Err(format!("Provider stopped with: {}", answer.message().get("rawStopReason").as_str().unwrap_or("?")))
            }
            _ => Ok(()),
        }
    }

    fn refusal(&self, status: u16, body: &str) -> String {
        match body.trim() {
            "" => format!("Mistral API error ({status}): Request failed with status {status}"),
            body => format!("Mistral API error ({status}): {}", cut(body)),
        }
    }
}

impl Reader {
    fn close(&mut self, answer: &mut Answer) {
        if let Some((at, _)) = self.open.take() {
            answer.end(at);
        }
    }

    fn text(&mut self, answer: &mut Answer, text: &str, is_thought: bool) {
        if self.open.is_none_or(|(_, thinks)| thinks != is_thought) {
            self.close(answer);
            let at = if is_thought { answer.start_thinking() } else { answer.start_text() };
            self.open = Some((at, is_thought));
        }
        match self.open {
            Some((at, true)) => answer.thinking(at, text),
            Some((at, false)) => answer.text(at, text),
            None => {}
        }
    }

    fn call(&mut self, answer: &mut Answer, call: &Value) {
        self.close(answer);
        let number = &call["index"];
        let id = call["id"].as_str().filter(|id| !["", "null"].contains(id)).map(str::to_owned);
        let id = id.unwrap_or_else(|| nine_letters(&format!("toolcall:{}", number.as_u64().unwrap_or(0)), 0));
        let function = &call["function"];
        let name = if number.is_null() { Value::from(id.as_str()) } else { number.clone() };
        let known = self.calls.iter().find(|(known, _)| *known == name).map(|(_, at)| *at);
        let at = known.unwrap_or_else(|| {
            let at = answer.start_tool_call(&id, function["name"].as_str().unwrap_or_default());
            self.calls.push((name, at));
            at
        });
        match &function["arguments"] {
            Value::String(more) => answer.tool_call(at, more),
            Value::Null => answer.tool_call(at, "{}"),
            whole => answer.tool_call(at, &whole.to_string()),
        }
    }
}

fn usage_of(usage: &Value) -> Usage {
    let count = |value: &Value| value.as_u64().unwrap_or_default();
    let cached = [
        &usage["prompt_tokens_details"]["cached_tokens"],
        &usage["prompt_token_details"]["cached_tokens"],
        &usage["num_cached_tokens"],
    ];
    let cached = cached.into_iter().find(|count| !count.is_null()).map_or(0, count);
    let sent = count(&usage["prompt_tokens"]);
    let cache_read = cached.min(sent);
    Usage { input: sent - cache_read, output: count(&usage["completion_tokens"]), cache_read, ..Usage::default() }
}
