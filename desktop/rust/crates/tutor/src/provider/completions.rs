//! `openai-completions`: OpenAI's older protocol, which most other providers,
//! gateways and local servers speak too, each in its own dialect.

use std::borrow::Cow;

use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::Result;
use reqwest::header::AUTHORIZATION;
use serde_json::{Map, Value, json};

use super::{Protocol, Read, Request, cut, data, headers, history, is_there, refusal, said, sign, url};
use crate::{answer::Answer, ask::Ask, hash::short_hash, size, sse};

mod dialect;

use dialect::Dialect;
pub use dialect::budget;

pub struct Completions;

impl Protocol for Completions {
    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let model = ask.model;
        let dialect = Dialect::of(model);
        let affinity: &[_] = match dialect.affinity {
            _ if ask.session.is_empty() || !dialect.sends_affinity => &[],
            "openrouter" => &[("x-session-id", ask.session)],
            "openai" => &[
                ("session_id", ask.session),
                ("x-client-request-id", ask.session),
                ("x-session-affinity", ask.session),
            ],
            _ => &[("x-client-request-id", ask.session), ("x-session-affinity", ask.session)],
        };
        let mut headers = headers(model, affinity);
        sign(&mut headers, AUTHORIZATION, "Bearer ", key)?;
        Ok(Request { url: url(model, "chat/completions"), headers, body: body(ask, &dialect) })
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        Box::new(Reader {
            model: ask.model.clone(),
            must_say_why: Dialect::of(ask.model).says_why_it_ends,
            text: None,
            thinking: None,
            reasoning: Vec::new(),
            calls: Vec::new(),
            is_over: false,
            has_reason: false,
        })
    }
}

fn body(ask: &Ask, dialect: &Dialect) -> Value {
    let model = ask.model;
    let mut body = json!({ "model": model.id(), "messages": messages(ask, dialect), "stream": true });
    if model.base_url().contains("api.openai.com") && !ask.session.is_empty() {
        body["prompt_cache_key"] = ask.session.chars().take(64).collect::<String>().into();
    }
    if dialect.reports_usage {
        body["stream_options"] = json!({ "include_usage": true });
    }
    if dialect.can_store {
        body["store"] = false.into();
    }
    let room = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    if room > 0 {
        body[dialect.limit] = room.into();
    }
    if let Some(temperature) = ask.temperature {
        body["temperature"] = temperature.into();
    }
    if !ask.tools.is_empty() {
        body["tools"] = ask
            .tools
            .iter()
            .map(|tool| {
                let mut function =
                    json!({ "name": tool.name, "description": tool.description, "parameters": tool.parameters });
                if dialect.knows_strict {
                    function["strict"] = false.into();
                }
                json!({ "type": "function", "function": function })
            })
            .collect();
        if dialect.streams_tools {
            body["tool_stream"] = true.into();
        }
    } else if ask
        .messages
        .iter()
        .any(|message| message.role() == Role::ToolResult || message.tool_calls().next().is_some())
    {
        // Some gateways refuse a conversation with tool calls when no tools are named.
        body["tools"] = json!([]);
    }
    if dialect.marks_cache {
        mark_cache(&mut body);
    }
    dialect.set_thinking(ask, room, &mut body);
    let own = model.get("compat");
    if own["openRouterRouting"].is_object() {
        body["provider"] = own["openRouterRouting"].clone();
    }
    let routing = &own["vercelGatewayRouting"];
    let routing: Map<_, _> = ["only", "order"]
        .into_iter()
        .filter(|name| is_there(&routing[*name]))
        .map(|name| (name.to_owned(), routing[name].clone()))
        .collect();
    if !routing.is_empty() {
        body["providerOptions"] = json!({ "gateway": routing });
    }
    for (name, value) in model.get("samplingParams").as_object().into_iter().flatten() {
        body[name] = value.clone();
    }
    body
}

fn messages(ask: &Ask, dialect: &Dialect) -> Vec<Value> {
    let model = ask.model;
    let mut messages = Vec::new();
    if !ask.system.is_empty() {
        let role = if model.can_think() && dialect.knows_developer { "developer" } else { "system" };
        messages.push(json!({ "role": role, "content": ask.system }));
    }
    let bridge = || json!({ "role": "assistant", "content": "I have processed the tool results." });
    let picture = |mime_type: &str, data: &str| json!({ "type": "image_url", "image_url": { "url": format!("data:{mime_type};base64,{data}") } });
    let history = history::for_provider(ask.messages, model, |id| call_id(id, model));
    let mut after_result = false;
    let mut history = history.iter().map(Cow::as_ref).peekable();
    while let Some(message) = history.next() {
        match message.role() {
            Role::User => {
                if dialect.needs_answer_after_result && after_result {
                    messages.push(bridge());
                }
                if let Some(text) = message.get("content").as_str() {
                    messages.push(json!({ "role": "user", "content": text }));
                    after_result = false;
                    continue;
                }
                let content: Vec<Value> = message
                    .parts()
                    .filter_map(|part| match part {
                        Part::Text(text) => Some(json!({ "type": "text", "text": text })),
                        Part::Image(image) => Some(picture(image.mime_type, image.data)),
                        Part::Audio(sound) if sound.is_for_model => {
                            let format = if sound.mime_type.to_lowercase().contains("wav") { "wav" } else { "mp3" };
                            let sound = json!({ "data": sound.data, "format": format });
                            Some(json!({ "type": "input_audio", "input_audio": sound }))
                        }
                        _ => None,
                    })
                    .collect();
                if !content.is_empty() {
                    messages.push(json!({ "role": "user", "content": content }));
                    after_result = false;
                }
            }
            Role::Assistant => {
                if let Some(answer) = answer(message, model, dialect) {
                    messages.push(answer);
                    after_result = false;
                }
            }
            Role::ToolResult => {
                let mut results = vec![message];
                while let Some(next) = history.next_if(|message| message.role() == Role::ToolResult) {
                    results.push(next);
                }
                messages.extend(results.iter().map(|result| tool_result(result, dialect)));
                let pictures: Vec<Value> = results
                    .iter()
                    .flat_map(|result| result.parts())
                    .filter_map(|part| match part {
                        Part::Image(image) if model.takes("image") => Some(picture(image.mime_type, image.data)),
                        _ => None,
                    })
                    .collect();
                after_result = pictures.is_empty();
                if !after_result {
                    if dialect.needs_answer_after_result {
                        messages.push(bridge());
                    }
                    let mut content = vec![json!({ "type": "text", "text": "Attached image(s) from tool result:" })];
                    content.extend(pictures);
                    messages.push(json!({ "role": "user", "content": content }));
                }
            }
            Role::Other => {}
        }
    }
    messages
}

fn tool_result(message: &Message, dialect: &Dialect) -> Value {
    let (id, name) = message.answered_call();
    let text = message.texts().collect::<Vec<_>>().join("\n");
    let has_picture = message.parts().any(|part| matches!(part, Part::Image(_)));
    let text = match text.as_str() {
        "" if has_picture => "(see attached image)",
        "" => "(no tool output)",
        text => text,
    };
    let mut result = json!({ "role": "tool", "content": text, "tool_call_id": id });
    if dialect.names_results && !name.is_empty() {
        result["name"] = name.into();
    }
    result
}

/// An earlier answer. Nothing when no provider would take it, because it is empty.
fn answer(message: &Message, model: &Model, dialect: &Dialect) -> Option<Value> {
    let is_filled = |text: &&str| !text.trim().is_empty();
    let texts: Vec<&str> = message.texts().filter(is_filled).collect();
    let thoughts: Vec<&str> = message
        .parts()
        .filter_map(|part| if let Part::Thinking(text) = part { Some(text) } else { None })
        .filter(is_filled)
        .collect();
    let parts = message.get("content").as_array().map_or(&[][..], Vec::as_slice);
    let signatures = parts.iter().filter(|part| part["type"] == "thinking").map(|part| &part["thinkingSignature"]);
    let details = signatures.clone().find_map(reasoning_details).or_else(|| {
        // Older sessions kept them with the tool calls.
        let calls = parts.iter().filter(|part| part["type"] == "toolCall");
        let details: Vec<_> = calls.filter_map(|call| encrypted_detail(&call["thoughtSignature"])).collect();
        (!details.is_empty()).then(|| details.into())
    });

    let mut answer = json!({ "role": "assistant", "content": null });
    if dialect.needs_answer_after_result {
        answer["content"] = "".into();
    }
    if dialect.thinks_in_text && !thoughts.is_empty() {
        let texts = texts.iter().map(|text| json!({ "type": "text", "text": text }));
        let thoughts = json!({ "type": "text", "text": thoughts.join("\n\n") });
        answer["content"] = std::iter::once(thoughts).chain(texts).collect();
    } else {
        if !texts.is_empty() {
            answer["content"] = texts.concat().into();
        }
        // The first thought says in which field this server wants its thoughts back.
        let field =
            parts
                .iter()
                .find(|part| part["thinking"].as_str().as_ref().is_some_and(is_filled))
                .and_then(|part| part["thinkingSignature"].as_str())
                .map(|field| {
                    if model.provider() == "opencode-go" && field == "reasoning" { "reasoning_content" } else { field }
                })
                .filter(|field| THOUGHT_FIELDS.contains(field));
        if let (Some(field), None) = (field, &details) {
            answer[field] = thoughts.join("\n").into();
        }
    }
    let calls: Vec<Value> = message
        .tool_calls()
        .map(|call| {
            let function = json!({ "name": call.name, "arguments": call.arguments.to_string() });
            json!({ "id": call.id, "type": "function", "function": function })
        })
        .collect();
    let is_empty = calls.is_empty() && matches!(&answer["content"], Value::Null | Value::String(_)) && texts.is_empty();
    if !calls.is_empty() {
        answer["tool_calls"] = calls.into();
    }
    if let Some(details) = details {
        answer["reasoning_details"] = details;
    }
    if dialect.needs_thoughts_back && model.can_think() && answer["reasoning_content"].is_null() {
        answer["reasoning_content"] = "".into();
    }
    (!is_empty).then_some(answer)
}

/// An id that OpenAI takes. Those of its newer protocol are two ids, joined and up to 450 letters long.
fn call_id(id: &str, model: &Model) -> String {
    const MOST: usize = 40;
    let Some((call, item)) = id.split_once('|') else {
        return if model.provider() == "openai" { id.chars().take(MOST).collect() } else { id.to_owned() };
    };
    let plain = |id: &str| -> String {
        id.chars()
            .map(|letter| if letter.is_ascii_alphanumeric() || "_-".contains(letter) { letter } else { '_' })
            .collect()
    };
    let (call, item) = (plain(call), plain(item));
    let whole = if item.is_empty() { call.clone() } else { format!("{call}_{item}") };
    if whole.len() <= MOST {
        return whole;
    }
    let hash: String = short_hash(id).chars().take(8).collect();
    let start: String = call.chars().take(MOST - hash.len() - 1).collect();
    format!("{start}_{hash}")
}

/// Marks what Anthropic's models should keep: the instructions, the tools and the conversation so far.
fn mark_cache(body: &mut Value) {
    let mark = json!({ "type": "ephemeral" });
    let mark_text = |message: &mut Value| -> bool {
        if let Some(text) = message["content"].as_str().filter(|text| !text.is_empty()) {
            message["content"] = json!([{ "type": "text", "text": text, "cache_control": mark }]);
            return true;
        }
        let texts = message["content"].as_array_mut().into_iter().flatten().filter(|part| part["type"] == "text");
        texts.last().map(|part| part["cache_control"] = mark.clone()).is_some()
    };
    if let Some(messages) = body["messages"].as_array_mut() {
        let is_instruction = |message: &Value| matches!(message["role"].as_str(), Some("system" | "developer"));
        if let Some(instructions) = messages.iter_mut().find(|message| is_instruction(message)) {
            mark_text(instructions);
        }
        messages.iter_mut().rev().filter(|message| !is_instruction(message)).any(mark_text);
    }
    if let Some(tool) = body.get_mut("tools").and_then(Value::as_array_mut).and_then(|tools| tools.last_mut()) {
        tool["cache_control"] = mark;
    }
}

const THOUGHT_FIELDS: [&str; 3] = ["reasoning_content", "reasoning", "reasoning_text"];

/// Whether this is a piece of the reasoning that OpenRouter wants back as it was.
fn is_reasoning_detail(detail: &Value) -> bool {
    let is_text = |field: &str| detail[field].is_string();
    let may_be = |field: &str, fits: fn(&Value) -> bool| detail.get(field).is_none_or(fits);
    may_be("id", |id| id.is_null() || id.is_string())
        && may_be("format", Value::is_string)
        && may_be("index", Value::is_number)
        && match detail["type"].as_str() {
            Some("reasoning.summary") => is_text("summary"),
            Some("reasoning.encrypted") => is_text("data"),
            Some("reasoning.text") => is_text("text") && may_be("signature", |text| text.is_null() || text.is_string()),
            _ => false,
        }
}

fn reasoning_details(signature: &Value) -> Option<Value> {
    let details: Value = serde_json::from_str(signature.as_str()?).ok()?;
    let is_right =
        details.as_array().is_some_and(|details| !details.is_empty() && details.iter().all(is_reasoning_detail));
    is_right.then_some(details)
}

fn encrypted_detail(signature: &Value) -> Option<Value> {
    let detail: Value = serde_json::from_str(signature.as_str()?).ok()?;
    let is_filled = |field: &str| detail[field].as_str().is_some_and(|text| !text.is_empty());
    let is_right =
        is_reasoning_detail(&detail) && detail["type"] == "reasoning.encrypted" && is_filled("id") && is_filled("data");
    is_right.then_some(detail)
}

struct Reader {
    model: Model,
    /// Some servers never say why they stopped.
    must_say_why: bool,
    text: Option<usize>,
    thinking: Option<usize>,
    /// OpenRouter's record of the model's reasoning, put together from its pieces.
    reasoning: Vec<Value>,
    calls: Vec<Call>,
    is_over: bool,
    has_reason: bool,
}

/// A tool call that is still arriving. Servers name it by its number, by its id, or by both in turn.
struct Call {
    at: usize,
    index: Option<i64>,
    ids: Vec<String>,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String> {
        if self.is_over || event.data.starts_with("[DONE]") {
            self.is_over = true;
            return Ok(());
        }
        let chunk = data(event)?;
        if is_there(&chunk["error"]) {
            return Err(with_details(said(&chunk["error"]).unwrap_or_default(), &chunk["error"]));
        }
        self.chunk(answer, &chunk);
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        self.sign_thinking(answer);
        for at in 0..answer.message().get("content").as_array().map_or(0, Vec::len) {
            answer.end(at);
        }
        let calls_tool = answer.message().tool_calls().next().is_some();
        if !self.has_reason && !self.must_say_why {
            let reason = if calls_tool { StopReason::ToolUse } else { StopReason::Stop };
            answer.message_mut().set("stopReason", json!(reason));
        }
        match answer.stop_reason() {
            StopReason::Error => {
                Err(answer.message().error().unwrap_or("Provider returned an error stop reason").to_owned())
            }
            StopReason::Pending => Err("Stream ended without finish_reason".to_owned()),
            _ => Ok(()),
        }
    }

    fn give_up(&mut self, answer: &mut Answer) {
        self.sign_thinking(answer);
    }

    fn refusal(&self, status: u16, body: &str) -> String {
        let whole: Value = serde_json::from_str(body).unwrap_or_default();
        let error = &whole["error"];
        let text = if whole.is_null() { body } else { "" };
        let said = refusal(status, error, text);
        let all = error.to_string();
        let is_object = error.as_object().is_some_and(|fields| !fields.is_empty());
        let said = if is_object && !said.contains(&all) { format!("{status}: {}", cut(&all)) } else { said };
        with_details(said, error)
    }
}

/// OpenRouter puts the words of the provider behind it into a field of its own.
fn with_details(said: String, error: &Value) -> String {
    match &error["metadata"]["raw"] {
        Value::String(raw) if !raw.is_empty() && !said.contains(raw.as_str()) => format!("{said}\n{}", cut(raw)),
        _ => said,
    }
}

impl Reader {
    fn chunk(&mut self, answer: &mut Answer, chunk: &Value) {
        let message = answer.message_mut();
        if let Some(id) = chunk["id"].as_str().filter(|id| !id.is_empty() && message.get("responseId").is_null()) {
            message.set("responseId", id);
        }
        let model = chunk["model"].as_str().filter(|model| !model.is_empty() && *model != self.model.id());
        if let Some(model) = model.filter(|_| message.get("responseModel").is_null()) {
            message.set("responseModel", model);
        }
        let choice = &chunk["choices"][0];
        // Moonshot puts the usage into the choice.
        if let Some(usage) = [&chunk["usage"], &choice["usage"]].into_iter().find(|usage| usage.is_object()) {
            answer.spend(&self.model, usage_of(usage));
        }
        if let Some(word) = choice["finish_reason"].as_str().filter(|word| !word.is_empty()) {
            self.has_reason = true;
            answer.stop(
                word,
                match word {
                    "stop" | "end" => StopReason::Stop,
                    "length" => StopReason::Length,
                    "function_call" | "tool_calls" => StopReason::ToolUse,
                    _ => StopReason::Error,
                },
            );
            if answer.stop_reason() == StopReason::Error {
                answer.message_mut().set("errorMessage", format!("Provider finish_reason: {word}"));
            }
        }
        self.delta(answer, &choice["delta"]);
    }

    fn delta(&mut self, answer: &mut Answer, delta: &Value) {
        let filled = |field: &str| delta[field].as_str().filter(|text| !text.is_empty());
        if let Some(text) = filled("content") {
            let at = *self.text.get_or_insert_with(|| answer.start_text());
            answer.text(at, text);
        }
        // Some servers send the same thoughts in two fields.
        if let Some((field, thoughts)) = THOUGHT_FIELDS.iter().find_map(|field| Some((*field, filled(field)?))) {
            let field = if self.model.provider() == "opencode-go" && field == "reasoning" {
                "reasoning_content"
            } else {
                field
            };
            let at = *self.thinking.get_or_insert_with(|| answer.start_thinking(field));
            answer.thinking(at, thoughts);
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            self.tool_call(answer, call);
        }
        let details = delta["reasoning_details"].as_array().into_iter().flatten();
        for detail in details.filter(|detail| is_reasoning_detail(detail)) {
            self.thinking.get_or_insert_with(|| answer.start_thinking(""));
            self.add_reasoning(detail);
        }
    }

    fn tool_call(&mut self, answer: &mut Answer, call: &Value) {
        let index = call["index"].as_i64();
        let id = call["id"].as_str().filter(|id| !id.is_empty());
        let function = &call["function"];
        let name = function["name"].as_str().filter(|name| !name.is_empty());
        let by_index = || self.calls.iter().position(|call| index.is_some() && call.index == index);
        let by_id = || self.calls.iter().position(|call| id.is_some_and(|id| call.ids.iter().any(|known| known == id)));
        let found = by_index().or_else(by_id).unwrap_or_else(|| {
            let at = answer.start_tool_call(id.unwrap_or_default(), name.unwrap_or_default());
            self.calls.push(Call { at, index, ids: Vec::new() });
            self.calls.len() - 1
        });
        let known = &mut self.calls[found];
        known.index = known.index.or(index);
        if let Some(id) = id.filter(|id| !known.ids.iter().any(|known| known == id)) {
            known.ids.push(id.to_owned());
        }
        let at = known.at;
        let is_missing = |field: &str| answer.message().get("content")[at][field] == "";
        let (needs_id, needs_name) = (is_missing("id"), is_missing("name"));
        if let Some(id) = id.filter(|_| needs_id) {
            answer.set(at, "id", id);
        }
        if let Some(name) = name.filter(|_| needs_name) {
            answer.set(at, "name", name);
        }
        answer.tool_call(at, function["arguments"].as_str().unwrap_or_default());
    }

    /// Joins texts that follow each other; what is encrypted stays as it came.
    fn add_reasoning(&mut self, detail: &Value) {
        let kind = &detail["type"];
        let field = match kind.as_str() {
            Some("reasoning.text") => "text",
            Some("reasoning.summary") => "summary",
            _ => "",
        };
        let Some(last) = self.reasoning.last_mut().filter(|last| !field.is_empty() && last["type"] == *kind) else {
            self.reasoning.push(detail.clone());
            return;
        };
        let joined = [&last[field], &detail[field]].map(|text| text.as_str().unwrap_or_default()).concat();
        last[field] = joined.into();
        let mut fill = |name: &str, is_missing: fn(&Value) -> bool| {
            if let Some(value) = detail.get(name).filter(|_| last.get(name).is_none_or(is_missing)) {
                last[name] = value.clone();
            }
        };
        if field == "text" {
            fill("signature", |value| !is_there(value));
        }
        fill("id", Value::is_null);
        fill("format", |value| !is_there(value));
        fill("index", Value::is_null);
    }

    fn sign_thinking(&self, answer: &mut Answer) {
        if let Some(at) = self.thinking.filter(|_| !self.reasoning.is_empty()) {
            answer.set(at, "thinkingSignature", Value::from(self.reasoning.clone()).to_string());
        }
    }
}

fn usage_of(usage: &Value) -> Usage {
    let count = |value: &Value| value.as_u64().unwrap_or_default();
    let details = &usage["prompt_tokens_details"];
    let read = [&details["cached_tokens"], &usage["prompt_cache_hit_tokens"], &usage["cached_tokens"]];
    let cache_read = read.into_iter().find(|value| !value.is_null()).map_or(0, count);
    let cache_write = count(&details["cache_write_tokens"]);
    Usage {
        input: count(&usage["prompt_tokens"]).saturating_sub(cache_read + cache_write),
        output: count(&usage["completion_tokens"]),
        cache_read,
        cache_write,
        reasoning: Some(count(&usage["completion_tokens_details"]["reasoning_tokens"])),
        ..Usage::default()
    }
}

/// The name of a thinking level for this provider, or nothing when the model has no such level.
fn effort(model: &Model, level: ThinkingLevel) -> Option<Value> {
    match model.mapped_level(level) {
        Some(Value::String(name)) => Some(name.as_str().into()),
        Some(_) => None,
        None => Some(level.name().into()),
    }
}
