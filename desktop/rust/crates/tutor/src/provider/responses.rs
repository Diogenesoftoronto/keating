//! `openai-responses`: OpenAI's newer protocol. The history is a list of items,
//! and the model's own reasoning goes back to it encrypted.

use std::borrow::Cow;

use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::Result;
use serde_json::{Value, json};

use super::{Protocol, Read, Request, data, headers, history, is_there, openai_refusal, plain_id, said, url};
use crate::{answer::Answer, ask::Ask, hash::short_hash, size, sse};

/// Below this OpenAI refuses the request.
const LEAST_OUTPUT: u64 = 16;
/// Their items have ids of their own beside those of the calls.
const WITH_ITEM_IDS: [&str; 3] = ["openai", "openai-codex", "opencode"];

pub struct Responses;

impl Protocol for Responses {
    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let model = ask.model;
        let guess = if model.provider() == "openrouter" || model.base_url().contains("openrouter.ai") {
            "openrouter"
        } else {
            "openai"
        };
        let affinity: &[_] = match model.get("compat")["sessionAffinityFormat"].as_str().unwrap_or(guess) {
            _ if ask.session.is_empty() => &[],
            "openrouter" => &[("x-session-id", ask.session)],
            "openai" => &[("session_id", ask.session), ("x-client-request-id", ask.session)],
            _ => &[("x-client-request-id", ask.session)],
        };
        let mut headers = headers(model, affinity);
        self.sign(&mut headers, key)?;
        Ok(Request { url: url(model, "responses"), headers, body: body(ask) })
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        Box::new(Reader {
            model: ask.model.clone(),
            open: Vec::new(),
            reasoning: Vec::new(),
            is_over: false,
            has_ended: false,
        })
    }
}

fn body(ask: &Ask) -> Value {
    let model = ask.model;
    let own = model.get("compat");
    let mut body = json!({ "model": model.id(), "input": input(ask), "stream": true });
    if !ask.session.is_empty() {
        body["prompt_cache_key"] = ask.session.chars().take(64).collect::<String>().into();
    }
    body["store"] = false.into();
    let room = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    if room > 0 {
        body["max_output_tokens"] = room.max(LEAST_OUTPUT).into();
    }
    if let Some(temperature) = ask.temperature {
        body["temperature"] = temperature.into();
    }
    if !ask.tools.is_empty() {
        let tools = ask.tools.iter().map(|tool| {
            let mut entry = json!({
                "type": "function", "name": tool.name, "description": tool.description, "parameters": tool.parameters,
            });
            if own["supportsStrictMode"] == true {
                entry["strict"] = false.into();
            }
            entry
        });
        body["tools"] = tools.collect();
    }
    if model.can_think() {
        let level = Some(ask.thinking).filter(|level| *level != ThinkingLevel::Off);
        let level = level.map(|level| model.nearest_thinking_level(level)).filter(|level| *level != ThinkingLevel::Off);
        let named = |level: ThinkingLevel| model.mapped_level(level).filter(|name| !name.is_null()).cloned();
        if let Some(level) = level {
            let effort = named(level).unwrap_or_else(|| level.name().into());
            body["reasoning"] = json!({ "effort": effort, "summary": "auto" });
            body["include"] = json!(["reasoning.encrypted_content"]);
        } else if model.mapped_level(ThinkingLevel::Off).is_none_or(|off| !off.is_null()) {
            body["reasoning"] = json!({ "effort": named(ThinkingLevel::Off).unwrap_or_else(|| "none".into()) });
        }
        if model.provider() == "xai" {
            body["include"] = json!(["reasoning.encrypted_content"]);
        }
    }
    for (name, value) in model.get("samplingParams").as_object().into_iter().flatten() {
        body[name] = value.clone();
    }
    body
}

/// An id without the letters and the length that OpenAI refuses.
fn id_part(id: &str) -> String {
    plain_id(id, 64).trim_end_matches('_').to_owned()
}

fn call_id(id: &str, model: &Model, source: &Message) -> String {
    let mut parts = id.split('|');
    let (Some(call), Some(item)) = (parts.next(), parts.next()) else { return id_part(id) };
    if !WITH_ITEM_IDS.contains(&model.provider()) {
        return id_part(id);
    }
    let is_foreign = source.model().0 != model.provider() || source.get("api") != model.api();
    let item = if is_foreign { format!("fc_{}", short_hash(item)) } else { id_part(item) };
    let item = if item.starts_with("fc_") { item } else { id_part(&format!("fc_{item}")) };
    format!("{}|{item}", id_part(call))
}

fn picture(mime_type: &str, data: &str) -> Value {
    json!({ "type": "input_image", "detail": "auto", "image_url": format!("data:{mime_type};base64,{data}") })
}

fn input(ask: &Ask) -> Vec<Value> {
    let model = ask.model;
    let mut items = Vec::new();
    if !ask.system.is_empty() {
        let knows_developer = model.get("compat")["supportsDeveloperRole"] != false;
        let role = if model.can_think() && knows_developer { "developer" } else { "system" };
        items.push(json!({ "role": role, "content": ask.system }));
    }
    // Counts the messages, for texts that came without an id.
    let mut number = 0;
    let history = history::for_provider(ask.messages, model, |id, source| call_id(id, model, source));
    for message in history.iter().map(Cow::as_ref) {
        let before = items.len();
        match message.role() {
            Role::User => {
                let content: Vec<_> = message
                    .parts()
                    .filter_map(|part| match part {
                        Part::Text(text) => Some(json!({ "type": "input_text", "text": text })),
                        Part::Image(image) => Some(picture(image.mime_type, image.data)),
                        _ => None,
                    })
                    .collect();
                if !content.is_empty() {
                    items.push(json!({ "role": "user", "content": content }));
                }
            }
            Role::Assistant => items.extend(answer(message, model, number)),
            Role::ToolResult => items.push(tool_result(message, model)),
            Role::Other => {}
        }
        number += usize::from(items.len() > before);
    }
    items
}

fn answer(message: &Message, model: &Model, number: usize) -> Vec<Value> {
    let is_same_route = message.model().0 == model.provider() && message.get("api") == model.api();
    let is_sibling = is_same_route && message.model().1 != model.id();
    let mut texts = 0;
    let old_text = message.get("content").as_str().map(|text| Value::from(Part::Text(text)));
    let parts = message.get("content").as_array().map_or(&[][..], Vec::as_slice);
    let item = |part: &Value| match Part::read(part) {
        // The reasoning as the provider sent it, encrypted.
        Part::Thinking(_) => serde_json::from_str(part["thinkingSignature"].as_str()?).ok(),
        Part::Text(text) => {
            let (id, phase) = signature(part["textSignature"].as_str().unwrap_or_default());
            let id = match id {
                id if id.is_empty() && texts == 0 => format!("msg_pi_{number}"),
                id if id.is_empty() => format!("msg_pi_{number}_{texts}"),
                id if id.len() > 64 => format!("msg_{}", short_hash(&id)),
                id => id,
            };
            texts += 1;
            let content = json!([{ "type": "output_text", "text": text, "annotations": [] }]);
            let mut item =
                json!({ "type": "message", "role": "assistant", "content": content, "status": "completed", "id": id });
            if let Some(phase) = phase {
                item["phase"] = phase.into();
            }
            Some(item)
        }
        Part::ToolCall(call) => {
            let mut ids = call.id.split('|');
            let call_id = ids.next().unwrap_or_default();
            let mut item = json!({ "type": "function_call" });
            // OpenAI remembers which call followed which reasoning, and refuses a pair with a part missing.
            if let Some(id) = ids.next().filter(|id| id.starts_with("fc_") && !is_sibling) {
                item["id"] = id.into();
            }
            item["call_id"] = call_id.into();
            item["name"] = call.name.into();
            item["arguments"] = call.arguments.to_string().into();
            Some(item)
        }
        _ => None,
    };
    old_text.iter().chain(parts).filter_map(item).collect()
}

/// The id of a text and its place in the answer, as they were saved with it.
fn signature(text: &str) -> (String, Option<String>) {
    let parsed: Value = serde_json::from_str(text).unwrap_or_default();
    match parsed["id"].as_str().filter(|_| parsed["v"] == 1) {
        Some(id) => {
            let phase = parsed["phase"].as_str().filter(|phase| ["commentary", "final_answer"].contains(phase));
            (id.to_owned(), phase.map(str::to_owned))
        }
        None => (text.to_owned(), None),
    }
}

fn tool_result(message: &Message, model: &Model) -> Value {
    let text = message.texts().collect::<Vec<_>>().join("\n");
    let pictures: Vec<_> = message
        .parts()
        .filter_map(
            |part| if let Part::Image(image) = part { Some(picture(image.mime_type, image.data)) } else { None },
        )
        .collect();
    let output = if pictures.is_empty() || !model.takes("image") {
        Value::from(match text.as_str() {
            "" if !pictures.is_empty() => "(see attached image)",
            "" => "(no tool output)",
            text => text,
        })
    } else {
        let text = (!text.is_empty()).then(|| json!({ "type": "input_text", "text": text }));
        text.into_iter().chain(pictures).collect()
    };
    let (id, _) = message.answered_call();
    json!({ "type": "function_call_output", "call_id": id.split('|').next(), "output": output })
}

pub struct Reader {
    model: Model,
    /// Items that still arrive: the provider's number and the place in the message.
    open: Vec<(i64, usize)>,
    /// The reasoning that has arrived, by the provider's ids.
    reasoning: Vec<(String, usize)>,
    is_over: bool,
    has_ended: bool,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String> {
        if self.is_over || event.data.starts_with("[DONE]") {
            self.is_over = true;
            return Ok(());
        }
        let event = data(event)?;
        if is_there(&event["error"]) {
            return Err(said(&event["error"]).unwrap_or_default());
        }
        let delta = event["delta"].as_str().unwrap_or_default();
        match event["type"].as_str().unwrap_or_default() {
            "response.created" => answer.message_mut().set("responseId", event["response"]["id"].clone()),
            "response.output_item.added" => {
                self.open_item(answer, &event);
            }
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                if let Some(at) = self.find(answer, &event, "thinking") {
                    answer.thinking(at, delta);
                }
            }
            "response.reasoning_summary_part.done" => {
                if let Some(at) = self.find(answer, &event, "thinking") {
                    answer.thinking(at, "\n\n");
                }
            }
            "response.output_text.delta" | "response.refusal.delta" => {
                if let Some(at) = self.find(answer, &event, "text") {
                    answer.text(at, delta);
                }
            }
            "response.function_call_arguments.delta" => {
                if let Some(at) = self.find(answer, &event, "toolCall") {
                    answer.tool_call(at, delta);
                }
            }
            "response.function_call_arguments.done" => {
                if let Some(at) = self.find(answer, &event, "toolCall") {
                    answer.whole_arguments(at, event["arguments"].as_str().unwrap_or_default());
                }
            }
            "response.output_item.done" => self.close_item(answer, &event),
            "response.completed" | "response.incomplete" => self.finish(answer, &event["response"])?,
            "error" => return Err(format!("Error Code {}: {}", plain(&event["code"]), plain(&event["message"]))),
            "response.failed" => {
                let response = &event["response"];
                self.has_ended = true;
                if let Some(status) = response["status"].as_str() {
                    answer.stop(status, StopReason::Error);
                }
                let error = &response["error"];
                let or = |value: &Value, instead: &str| if is_there(value) { plain(value) } else { instead.to_owned() };
                let reason = &response["incomplete_details"]["reason"];
                return Err(if is_there(error) {
                    format!("{}: {}", or(&error["code"], "unknown"), or(&error["message"], "no message"))
                } else if is_there(reason) {
                    format!("incomplete: {}", plain(reason))
                } else {
                    "Unknown error (no error details in response)".to_owned()
                });
            }
            _ => {}
        }
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        if !self.has_ended {
            return Err("OpenAI Responses stream ended before a terminal response event".to_owned());
        }
        match answer.stop_reason() {
            StopReason::Pending => Err("OpenAI Responses stream ended without a stop reason".to_owned()),
            StopReason::Error => Err(answer.message().error().unwrap_or("An unknown error occurred").to_owned()),
            _ => Ok(()),
        }
    }

    fn refusal(&self, status: u16, body: &str) -> String {
        openai_refusal(status, body, "OpenAI API error").0
    }
}

/// A value as JavaScript puts it into a sentence.
fn plain(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

impl Reader {
    /// The place of the piece that an event is about, when it is of the right kind.
    fn find(&self, answer: &Answer, event: &Value, kind: &str) -> Option<usize> {
        let (_, at) = self.open.iter().find(|(number, _)| event["output_index"] == *number)?;
        (answer.message().get("content")[at]["type"] == kind).then_some(*at)
    }

    fn open_item(&mut self, answer: &mut Answer, event: &Value) -> Option<usize> {
        let item = &event["item"];
        let at = match item["type"].as_str()? {
            "reasoning" => answer.start_thinking(),
            "message" => answer.start_text(),
            "function_call" => {
                let id = format!("{}|{}", plain(&item["call_id"]), plain(&item["id"]));
                let at = answer.start_tool_call(&id, item["name"].as_str().unwrap_or_default());
                answer.begin_arguments(at, item["arguments"].as_str().unwrap_or_default());
                at
            }
            _ => return None,
        };
        self.mark_final(answer, item);
        let number = event["output_index"].as_i64().unwrap_or_default();
        self.open.retain(|(other, _)| *other != number);
        self.open.push((number, at));
        Some(at)
    }

    /// The last words of an answer say so before the answer is over.
    fn mark_final(&self, answer: &mut Answer, item: &Value) {
        if item["type"] == "message" && item["phase"] == "final_answer" {
            answer.message_mut().set("stopReason", json!(StopReason::Stop));
        }
    }

    /// The provider sends each item once more as a whole. That is what counts.
    fn close_item(&mut self, answer: &mut Answer, event: &Value) {
        let item = &event["item"];
        self.mark_final(answer, item);
        let known = self.open.iter().find(|(number, _)| event["output_index"] == *number).map(|(_, at)| *at);
        let Some(at) = known.or_else(|| self.open_item(answer, event)) else { return };
        let kind = answer.message().get("content")[at]["type"].as_str().unwrap_or_default().to_owned();
        let join = |parts: &Value, separator: &str| {
            let texts = parts
                .as_array()
                .into_iter()
                .flatten()
                .map(|part| part["text"].as_str().or(part["refusal"].as_str()).unwrap_or_default());
            texts.collect::<Vec<_>>().join(separator)
        };
        match (item["type"].as_str().unwrap_or_default(), kind.as_str()) {
            ("reasoning", "thinking") => {
                let whole = [join(&item["summary"], "\n\n"), join(&item["content"], "\n\n")];
                if let Some(whole) = whole.into_iter().find(|text| !text.is_empty()) {
                    answer.set(at, "thinking", whole);
                }
                answer.set(at, "thinkingSignature", item.to_string());
                self.reasoning.push((plain(&item["id"]), at));
            }
            ("message", "text") => {
                answer.set(at, "text", join(&item["content"], ""));
                let mut signature = json!({ "v": 1, "id": item["id"] });
                if is_there(&item["phase"]) {
                    signature["phase"] = item["phase"].clone();
                }
                answer.set(at, "textSignature", signature.to_string());
            }
            ("function_call", "toolCall") => {
                if let Some(whole) = item["arguments"].as_str().filter(|whole| !whole.is_empty()) {
                    answer.begin_arguments(at, whole);
                }
            }
            _ => return,
        }
        answer.end(at);
        self.open.retain(|(number, _)| event["output_index"] != *number);
    }

    fn finish(&mut self, answer: &mut Answer, response: &Value) -> Result<(), String> {
        self.has_ended = true;
        for item in response["output"].as_array().into_iter().flatten() {
            self.complete_reasoning(answer, item);
        }
        if is_there(&response["id"]) {
            answer.message_mut().set("responseId", response["id"].clone());
        }
        let count = |value: &Value| value.as_u64().unwrap_or_default();
        if let Some(usage) = Some(&response["usage"]).filter(|usage| usage.is_object()) {
            let details = &usage["input_tokens_details"];
            let (cache_read, cache_write) = (count(&details["cached_tokens"]), count(&details["cache_write_tokens"]));
            let usage = Usage {
                input: count(&usage["input_tokens"]).saturating_sub(cache_read + cache_write),
                output: count(&usage["output_tokens"]),
                cache_read,
                cache_write,
                reasoning: Some(count(&usage["output_tokens_details"]["reasoning_tokens"])),
                ..Usage::default()
            };
            let factor = match response["service_tier"].as_str() {
                Some("flex") => 0.5,
                Some("priority") if self.model.id() == "gpt-5.5" => 2.5,
                Some("priority") => 2.0,
                _ => 1.0,
            };
            answer.spend(&self.model, usage, factor);
        }
        let status = response["status"].as_str();
        let detail = response["incomplete_details"]["reason"].as_str();
        let (reason, error) = match (status, detail) {
            (None | Some("completed" | "in_progress" | "queued"), _) => (StopReason::Stop, None),
            (Some("incomplete"), Some("max_output_tokens")) => (StopReason::Length, None),
            (Some("incomplete"), Some(detail)) => (StopReason::Error, Some(format!("Response incomplete: {detail}"))),
            (Some("incomplete"), None) => {
                (StopReason::Error, Some("Response incomplete without a provider reason".to_owned()))
            }
            (Some("failed" | "cancelled"), _) => (StopReason::Error, None),
            (Some(status), _) => {
                answer.stop(status, StopReason::Error);
                return Err(format!("Unhandled stop reason: {status}"));
            }
        };
        let calls_tool = answer.message().tool_calls().next().is_some();
        let reason = if reason == StopReason::Stop && calls_tool { StopReason::ToolUse } else { reason };
        match (status, detail) {
            (Some(status), Some(detail)) => answer.stop(&format!("{status}.{detail}"), reason),
            (Some(status), None) => answer.stop(status, reason),
            _ => answer.message_mut().set("stopReason", json!(reason)),
        }
        if let Some(error) = error {
            answer.message_mut().set("errorMessage", error);
        }
        Ok(())
    }

    /// Azure sends the encrypted reasoning only at the very end.
    fn complete_reasoning(&self, answer: &mut Answer, item: &Value) {
        let known = self.reasoning.iter().find(|(id, _)| item["type"] == "reasoning" && item["id"] == **id);
        let Some((_, at)) = known.filter(|_| is_there(&item["encrypted_content"])) else { return };
        let saved = answer.message().get("content")[at]["thinkingSignature"].as_str().unwrap_or_default();
        let mut saved: Value = serde_json::from_str(saved).unwrap_or_default();
        if saved.is_object() && !is_there(&saved["encrypted_content"]) {
            saved["encrypted_content"] = item["encrypted_content"].clone();
            answer.set(*at, "thinkingSignature", saved.to_string());
        }
    }
}
