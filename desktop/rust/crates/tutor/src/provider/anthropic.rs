//! `anthropic-messages`: Claude, and the providers that offer their models in the same way.

use std::borrow::Cow;

use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::{Result, told};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};

use super::{Protocol, Read, Request, data, headers, history, refusal, sign, url};
use crate::{answer::Answer, ask::Ask, json, size, sse};

/// Lets the arguments of a tool arrive piece by piece where a tool cannot ask for it itself.
const STREAMED_TOOLS: &str = "fine-grained-tool-streaming-2025-05-14";
/// Lets a model think again between two tools.
const THINKING_BETWEEN_TOOLS: &str = "interleaved-thinking-2025-05-14";
const FALLBACK_MODELS: &str = "server-side-fallback-2026-07-01";

pub struct Messages;

const VERSION: (&str, &str) = ("anthropic-version", "2023-06-01");

impl Protocol for Messages {
    fn sign(&self, headers: &mut HeaderMap, key: Option<&str>) -> Result<()> {
        // Claude's own apps get such tokens, and only they may use them.
        if key.is_some_and(|key| key.contains("sk-ant-oat")) {
            return Err(told(
                "Authentication error: Keating cannot use a Claude subscription. Add an API key from \
                 console.anthropic.com in Settings, or choose another model.",
            ));
        }
        headers.insert(VERSION.0, HeaderValue::from_static(VERSION.1));
        sign(headers, HeaderName::from_static("x-api-key"), "", key)
    }

    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let model = ask.model;
        let own = model.get("compat");
        let extras = [
            (!ask.tools.is_empty() && own["supportsEagerToolInputStreaming"] == false, STREAMED_TOOLS),
            (own["forceAdaptiveThinking"] != true, THINKING_BETWEEN_TOOLS),
            (!fallbacks(model).is_empty(), FALLBACK_MODELS),
        ];
        let extras: Vec<_> = extras.into_iter().filter_map(|(is_needed, name)| is_needed.then_some(name)).collect();
        let extras = extras.join(",");
        let mut fields: Vec<(&str, &str)> = Vec::new();
        if !extras.is_empty() {
            fields.push(("anthropic-beta", &extras));
        }
        if own["sendSessionAffinityHeaders"] == true && !ask.session.is_empty() {
            fields.push(("x-session-affinity", ask.session));
        }
        let mut headers = headers(model, &fields);
        self.sign(&mut headers, key)?;
        Ok(Request { url: url(model, "v1/messages"), headers, body: body(ask) })
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        let (asked, prices) = (ask.model.clone(), ask.model.clone());
        Box::new(Reader {
            asked,
            prices,
            usage: Usage::default(),
            open: Vec::new(),
            has_begun: false,
            has_ended: false,
        })
    }
}

/// Models that answer in place of one that refuses.
fn fallbacks(model: &Model) -> &[Value] {
    model.get("compat")["allowedFallbackModels"].as_array().map_or(&[], Vec::as_slice)
}

fn body(ask: &Ask) -> Value {
    let model = ask.model;
    let own = model.get("compat");
    let thinks = ask.thinking != ThinkingLevel::Off;
    let is_adaptive = own["forceAdaptiveThinking"] == true;
    let mut limit = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    let mut budget = 0;
    if thinks && !is_adaptive {
        // Thinking counts as a part of the answer, so the limit grows by it.
        let wanted = budget_for(ask.thinking);
        let whole = model.max_tokens().min(limit + wanted);
        budget = if whole <= wanted { wanted.min(whole.saturating_sub(ROOM_FOR_ANSWER)) } else { wanted };
        limit = size::room_for_answer(ask, whole);
        budget = budget.min(limit.saturating_sub(ROOM_FOR_ANSWER));
    }
    let kept = json!({ "type": "ephemeral" });
    let mut body = json!({
        "model": model.id(),
        "messages": messages(ask, &kept),
        "max_tokens": limit,
        "stream": true,
    });
    if !ask.system.is_empty() {
        body["system"] = json!([{ "type": "text", "text": ask.system, "cache_control": kept }]);
    }
    if let Some(temperature) = ask.temperature.filter(|_| !thinks && own["supportsTemperature"] != false) {
        body["temperature"] = temperature.into();
    }
    if !ask.tools.is_empty() {
        let mut tools: Vec<Value> = ask
            .tools
            .iter()
            .map(|tool| {
                let part = |field: &str, empty: Value| tool.parameters.get(field).cloned().unwrap_or(empty);
                let schema = json!({
                    "type": "object",
                    "properties": part("properties", json!({})),
                    "required": part("required", json!([])),
                });
                let mut entry = json!({ "name": tool.name, "description": tool.description });
                if own["supportsEagerToolInputStreaming"] != false {
                    entry["eager_input_streaming"] = true.into();
                }
                entry["input_schema"] = schema;
                entry
            })
            .collect();
        if let Some(last) = tools.last_mut().filter(|_| own["supportsCacheControlOnTools"] != false) {
            last["cache_control"] = kept;
        }
        body["tools"] = tools.into();
    }
    if model.can_think() {
        if thinks && is_adaptive {
            body["thinking"] = json!({ "type": "adaptive", "display": "summarized" });
            body["output_config"] = json!({ "effort": effort(model, ask.thinking) });
        } else if thinks {
            let budget = if budget == 0 { ROOM_FOR_ANSWER } else { budget };
            body["thinking"] = json!({ "type": "enabled", "budget_tokens": budget, "display": "summarized" });
        } else if model.mapped_level(ThinkingLevel::Off).is_none_or(|off| !off.is_null()) {
            body["thinking"] = json!({ "type": "disabled" });
        }
    }
    let fallbacks: Vec<_> = fallbacks(model).iter().map(|fallback| json!({ "model": fallback["model"] })).collect();
    if !fallbacks.is_empty() {
        body["fallbacks"] = fallbacks.into();
    }
    body
}

const ROOM_FOR_ANSWER: u64 = 1024;

fn budget_for(level: ThinkingLevel) -> u64 {
    super::completions::budget(level, u64::MAX)
}

fn effort(model: &Model, level: ThinkingLevel) -> &str {
    let named = model.mapped_level(level).and_then(Value::as_str);
    named.unwrap_or(match level {
        ThinkingLevel::Minimal | ThinkingLevel::Low => "low",
        ThinkingLevel::Medium => "medium",
        _ => "high",
    })
}

fn is_filled(text: &str) -> bool {
    !text.trim().is_empty()
}

fn messages(ask: &Ask, kept: &Value) -> Vec<Value> {
    let takes_unsigned = ask.model.get("compat")["allowEmptySignature"] == true;
    let mut messages = Vec::new();
    let history = history::for_provider(ask.messages, ask.model, call_id);
    let mut history = history.iter().map(Cow::as_ref).peekable();
    while let Some(message) = history.next() {
        match message.role() {
            Role::User => {
                if let Some(text) = message.get("content").as_str() {
                    messages.extend(is_filled(text).then(|| json!({ "role": "user", "content": text })));
                    continue;
                }
                let content = message.parts().filter_map(|part| match part {
                    Part::Text(text) => is_filled(text).then(|| json!({ "type": "text", "text": text })),
                    Part::Image(image) => Some(picture(image.mime_type, image.data)),
                    _ => None,
                });
                let content: Vec<_> = content.collect();
                messages.extend((!content.is_empty()).then(|| json!({ "role": "user", "content": content })));
            }
            Role::Assistant => {
                let parts = message.get("content").as_array().map_or(&[][..], Vec::as_slice);
                let content: Vec<_> = match message.get("content").as_str() {
                    Some(text) => {
                        is_filled(text).then(|| json!({ "type": "text", "text": text })).into_iter().collect()
                    }
                    None => parts.iter().filter_map(|part| answer_part(part, takes_unsigned)).collect(),
                };
                messages.extend((!content.is_empty()).then(|| json!({ "role": "assistant", "content": content })));
            }
            Role::ToolResult => {
                // The results of all tools that were asked for together belong into one message.
                let mut content = vec![tool_result(message)];
                while let Some(next) = history.next_if(|message| message.role() == Role::ToolResult) {
                    content.push(tool_result(next));
                }
                messages.push(json!({ "role": "user", "content": content }));
            }
            Role::Other => {}
        }
    }
    if let Some(last) = messages.last_mut().filter(|last| last["role"] == "user") {
        match &mut last["content"] {
            Value::Array(parts) => parts.last_mut().map(|part| part["cache_control"] = kept.clone()),
            Value::String(text) => {
                let text = std::mem::take(text);
                last["content"] = json!([{ "type": "text", "text": text, "cache_control": kept }]);
                None
            }
            _ => None,
        };
    }
    messages
}

fn picture(mime_type: &str, data: &str) -> Value {
    json!({ "type": "image", "source": { "type": "base64", "media_type": mime_type, "data": data } })
}

fn answer_part(part: &Value, takes_unsigned: bool) -> Option<Value> {
    let signature = part["thinkingSignature"].as_str().unwrap_or_default();
    match Part::read(part) {
        Part::Text(text) => is_filled(text).then(|| json!({ "type": "text", "text": text })),
        Part::Thinking(_) if part["redacted"] == true => {
            Some(json!({ "type": "redacted_thinking", "data": part["thinkingSignature"] }))
        }
        Part::Thinking(text) if is_filled(signature) => {
            Some(json!({ "type": "thinking", "thinking": text, "signature": signature }))
        }
        Part::Thinking(text) if !is_filled(text) => None,
        Part::Thinking(text) if takes_unsigned => {
            Some(json!({ "type": "thinking", "thinking": text, "signature": "" }))
        }
        Part::Thinking(text) => Some(json!({ "type": "text", "text": text })),
        Part::ToolCall(call) => {
            let input = if call.arguments.is_null() { json!({}) } else { call.arguments.clone() };
            Some(json!({ "type": "tool_use", "id": call.id, "name": call.name, "input": input }))
        }
        _ => None,
    }
}

fn tool_result(message: &Message) -> Value {
    let has_picture = message.parts().any(|part| matches!(part, Part::Image(_)));
    let content = if has_picture {
        let mut content: Vec<_> = message
            .parts()
            .filter_map(|part| match part {
                Part::Text(text) => Some(json!({ "type": "text", "text": text })),
                Part::Image(image) => Some(picture(image.mime_type, image.data)),
                _ => None,
            })
            .collect();
        if message.texts().next().is_none() {
            content.insert(0, json!({ "type": "text", "text": "(see attached image)" }));
        }
        content.into()
    } else {
        Value::from(message.texts().collect::<Vec<_>>().join("\n"))
    };
    let (id, _) = message.answered_call();
    json!({ "type": "tool_result", "tool_use_id": id, "content": content, "is_error": message.is_tool_error() })
}

/// Anthropic takes only plain letters in an id, and at most 64 of them.
fn call_id(id: &str) -> String {
    let plain = |letter: char| if letter.is_ascii_alphanumeric() || "_-".contains(letter) { letter } else { '_' };
    id.chars().map(plain).take(64).collect()
}

struct Reader {
    asked: Model,
    /// The model that answers, when it is another one, has its own prices.
    prices: Model,
    usage: Usage,
    /// Pieces that still arrive: the provider's number and the place in the message.
    open: Vec<(i64, usize)>,
    has_begun: bool,
    has_ended: bool,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String> {
        match event.name.as_str() {
            "error" => return Err(event.data.clone()),
            "message_start" | "message_delta" | "message_stop" => {}
            "content_block_start" | "content_block_delta" | "content_block_stop" => {}
            _ => return Ok(()),
        }
        let value = json::parse_repaired(&event.data).or_else(|_| data(event))?;
        match value["type"].as_str().unwrap_or_default() {
            "message_start" => self.begin(answer, &value["message"]),
            "content_block_start" => self.open_part(answer, &value),
            "content_block_delta" => self.delta(answer, &value),
            "content_block_stop" => {
                if let Some(found) = self.open.iter().position(|(number, _)| value["index"] == *number) {
                    let (_, at) = self.open.remove(found);
                    answer.end(at);
                }
            }
            "message_delta" => self.change(answer, &value)?,
            "message_stop" => self.has_ended = true,
            _ => {}
        }
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        if self.has_begun && !self.has_ended {
            return Err("Anthropic stream ended before message_stop".to_owned());
        }
        match answer.stop_reason() {
            StopReason::Pending => Err("Anthropic stream ended without a stop reason".to_owned()),
            StopReason::Error => Err(answer.message().error().unwrap_or("An unknown error occurred").to_owned()),
            _ => Ok(()),
        }
    }

    fn refusal(&self, status: u16, body: &str) -> String {
        let error: Value = serde_json::from_str(body).unwrap_or_default();
        refusal(status, &error, body)
    }
}

impl Reader {
    fn begin(&mut self, answer: &mut Answer, message: &Value) {
        self.has_begun = true;
        for (field, value) in [("responseId", &message["id"]), ("model", &message["model"])] {
            if value.is_string() {
                answer.message_mut().set(field, value.clone());
            }
        }
        if message["model"] != self.asked.id() {
            let fallback = fallbacks(&self.asked)
                .iter()
                .find(|other| other["model"] == message["model"] && other["provider"] == self.asked.provider());
            if let Some(cost) = fallback.map(|fallback| fallback["cost"].clone()) {
                self.prices.set("cost", cost);
            }
        }
        let count = |field: &str| message["usage"][field].as_u64().unwrap_or_default();
        self.usage = Usage {
            input: count("input_tokens"),
            output: count("output_tokens"),
            cache_read: count("cache_read_input_tokens"),
            cache_write: count("cache_creation_input_tokens"),
            cache_write_1h: Some(
                message["usage"]["cache_creation"]["ephemeral_1h_input_tokens"].as_u64().unwrap_or_default(),
            ),
            ..Usage::default()
        };
        answer.spend(&self.prices, self.usage);
    }

    fn open_part(&mut self, answer: &mut Answer, value: &Value) {
        let part = &value["content_block"];
        let text = |field: &str| part[field].as_str().unwrap_or_default();
        let at = match text("type") {
            "text" => {
                let at = answer.start_text();
                answer.extend(at, "text", text("text"));
                at
            }
            "thinking" => {
                let at = answer.start_thinking(text("signature"));
                answer.extend(at, "thinking", text("thinking"));
                at
            }
            "redacted_thinking" => {
                let at = answer.start_thinking(text("data"));
                answer.extend(at, "thinking", "[Reasoning redacted]");
                answer.set(at, "redacted", true);
                at
            }
            "tool_use" => {
                let at = answer.start_tool_call(text("id"), text("name"));
                if part["input"].is_object() {
                    answer.set(at, "arguments", part["input"].clone());
                }
                at
            }
            _ => return,
        };
        self.open.push((value["index"].as_i64().unwrap_or_default(), at));
    }

    fn delta(&self, answer: &mut Answer, value: &Value) {
        let Some((_, at)) = self.open.iter().find(|(number, _)| value["index"] == *number) else { return };
        let delta = &value["delta"];
        let text = |field: &str| delta[field].as_str().unwrap_or_default();
        let kind = answer.message().get("content")[at]["type"].as_str().unwrap_or_default().to_owned();
        match (text("type"), kind.as_str()) {
            ("text_delta", "text") => answer.text(*at, text("text")),
            ("thinking_delta", "thinking") => answer.thinking(*at, text("thinking")),
            ("input_json_delta", "toolCall") => answer.tool_call(*at, text("partial_json")),
            ("signature_delta", "thinking") => answer.extend(*at, "thinkingSignature", text("signature")),
            _ => {}
        }
    }

    fn change(&mut self, answer: &mut Answer, value: &Value) -> Result<(), String> {
        let delta = &value["delta"];
        if let Some(word) = delta["stop_reason"].as_str().filter(|word| !word.is_empty()) {
            let (reason, sentence) = match word {
                "end_turn" | "pause_turn" | "stop_sequence" => (StopReason::Stop, None),
                "max_tokens" => (StopReason::Length, None),
                "tool_use" => (StopReason::ToolUse, None),
                "refusal" => {
                    let explanation = delta["stop_details"]["explanation"].as_str().filter(|text| !text.is_empty());
                    (StopReason::Error, Some(explanation.unwrap_or("The model refused to complete the request")))
                }
                "sensitive" => (StopReason::Error, Some("Provider stopped with: sensitive")),
                _ => {
                    answer.stop(word, StopReason::Error);
                    return Err(format!("Unhandled stop reason: {word}"));
                }
            };
            answer.stop(word, reason);
            if let Some(sentence) = sentence {
                answer.message_mut().set("errorMessage", sentence);
            }
        }
        // A field that is missing here keeps what the beginning said.
        let usage = &value["usage"];
        let update = |field: &str, count: &mut u64| *count = usage[field].as_u64().unwrap_or(*count);
        update("input_tokens", &mut self.usage.input);
        update("output_tokens", &mut self.usage.output);
        update("cache_read_input_tokens", &mut self.usage.cache_read);
        update("cache_creation_input_tokens", &mut self.usage.cache_write);
        let thought = &usage["output_tokens_details"]["thinking_tokens"];
        self.usage.reasoning = thought.as_u64().or(self.usage.reasoning);
        answer.spend(&self.prices, self.usage);
        Ok(())
    }
}
