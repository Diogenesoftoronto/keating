//! `bedrock-converse-stream`: the models of many makers at Amazon Bedrock.

use std::borrow::Cow;

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
    text::is_blank,
};
use keating_core::failure::{Result, told};
use serde_json::{Map, Value, json};

use super::{Protocol, Read, Request, anthropic, data, headers, history, in_path, plain_id, refusal, stopped, url};
use crate::{
    answer::Answer,
    ask::Ask,
    frames, size,
    sse::{Decode, Event},
};

pub struct Converse;

impl Protocol for Converse {
    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let mut headers = headers(ask.model, &[("accept", "application/vnd.amazon.eventstream")]);
        self.sign(&mut headers, key)?;
        let path = format!("model/{}/converse-stream", in_path(ask.model.id()));
        Ok(Request { url: url(ask.model, &path), headers, body: body(ask)? })
    }

    fn decoder(&self) -> Box<dyn Decode> {
        Box::new(frames::Decoder::default())
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        Box::new(Reader { model: ask.model.clone(), open: Vec::new() })
    }
}

/// Only Claude thinks when it is told to, signs its thoughts, and wants to hear what to keep for the next question.
fn is_claude(model: &Model) -> bool {
    model.id().contains("anthropic.claude")
}

/// These decide themselves how much they think, and take only a word for it.
const NEW_CLAUDES: [&str; 7] = ["opus-4-6", "opus-4-7", "opus-4-8", "opus-5", "sonnet-4-6", "sonnet-5", "fable-5"];

fn body(ask: &Ask) -> Result<Value> {
    let model = ask.model;
    let mut limit = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    let mut body = json!({ "messages": messages(ask)? });
    if is_claude(model) && model.can_think() && ask.thinking != ThinkingLevel::Off {
        body["additionalModelRequestFields"] = if NEW_CLAUDES.iter().any(|name| model.id().contains(name)) {
            let effort = anthropic::effort(model, ask.thinking);
            json!({ "thinking": { "type": "adaptive", "display": "summarized" }, "output_config": { "effort": effort } })
        } else {
            let budget;
            (limit, budget) = anthropic::with_thoughts(ask, limit);
            json!({
                "thinking": { "type": "enabled", "budget_tokens": budget, "display": "summarized" },
                "anthropic_beta": [anthropic::THINKING_BETWEEN_TOOLS],
            })
        };
    }
    body["inferenceConfig"] = json!({ "maxTokens": limit });
    if let Some(temperature) = ask.temperature {
        body["inferenceConfig"]["temperature"] = temperature.into();
    }
    if !ask.system.is_empty() {
        let mut system = vec![json!({ "text": ask.system })];
        system.extend(is_claude(model).then(keep));
        body["system"] = system.into();
    }
    if !ask.tools.is_empty() {
        let tools = ask.tools.iter().map(|tool| {
            let schema = json!({ "json": tool.parameters });
            json!({ "toolSpec": { "name": tool.name, "description": tool.description, "inputSchema": schema } })
        });
        body["toolConfig"] = json!({ "tools": tools.collect::<Vec<_>>() });
    }
    Ok(body)
}

/// Everything before this mark can be kept for the next question, which then costs less.
fn keep() -> Value {
    json!({ "cachePoint": { "type": "default" } })
}

fn messages(ask: &Ask) -> Result<Vec<Value>> {
    let is_claude = is_claude(ask.model);
    let history = history::for_provider(ask.messages, ask.model, |id, _| plain_id(id, 64));
    let mut history = history.iter().map(Cow::as_ref).peekable();
    let mut messages = Vec::new();
    while let Some(message) = history.next() {
        let (role, content) = match message.role() {
            Role::User => ("user", shown(message)?),
            Role::Assistant => ("assistant", answer(message, is_claude)),
            Role::ToolResult => {
                // The results of all tools that were asked for together belong into one message.
                let mut results = vec![tool_result(message)?];
                while let Some(next) = history.next_if(|message| message.role() == Role::ToolResult) {
                    results.push(tool_result(next)?);
                }
                ("user", results)
            }
            Role::Other => continue,
        };
        if !content.is_empty() {
            messages.push(json!({ "role": role, "content": content }));
        }
    }
    if let Some(last) = messages.last_mut().filter(|last| is_claude && last["role"] == "user") {
        last["content"].as_array_mut().into_iter().for_each(|content| content.push(keep()));
    }
    Ok(messages)
}

fn text(text: &str) -> Option<Value> {
    (!is_blank(text)).then(|| json!({ "text": text }))
}

/// Words and pictures. Amazon refuses a message without any.
fn shown(message: &Message) -> Result<Vec<Value>> {
    let content = message.parts().filter_map(|part| match part {
        Part::Text(words) => text(words).map(Ok),
        Part::Image(image) => Some(picture(image.mime_type, image.data)),
        _ => None,
    });
    let content = content.collect::<Result<Vec<_>>>()?;
    Ok(if content.is_empty() { vec![json!({ "text": "<empty>" })] } else { content })
}

fn picture(mime_type: &str, data: &str) -> Result<Value> {
    let format = match mime_type {
        "image/jpeg" | "image/jpg" => "jpeg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => {
            return Err(told(
                "Amazon Bedrock takes only JPEG, PNG, GIF and WebP pictures, and there is another one in this lesson. \
                 Choose a model of another provider.",
            ));
        }
    };
    Ok(json!({ "image": { "format": format, "source": { "bytes": data } } }))
}

fn tool_result(message: &Message) -> Result<Value> {
    let (id, _) = message.answered_call();
    let status = if message.is_tool_error() { "error" } else { "success" };
    Ok(json!({ "toolResult": { "toolUseId": id, "content": shown(message)?, "status": status } }))
}

fn answer(message: &Message, is_claude: bool) -> Vec<Value> {
    let Some(parts) = message.get("content").as_array() else { return message.texts().filter_map(text).collect() };
    let thought = |thought: Value| json!({ "reasoningContent": thought });
    let part = |part: &Value| {
        let signature = part["thinkingSignature"].as_str().unwrap_or_default();
        match Part::read(part) {
            Part::Text(words) => text(words),
            Part::Thinking(_) if part["redacted"] == true => {
                let is_from_amazon = !signature.is_empty() && BASE64.decode(signature).is_ok();
                is_from_amazon.then(|| thought(json!({ "redactedContent": signature })))
            }
            Part::Thinking(words) if is_blank(words) => None,
            Part::Thinking(words) if !is_claude => Some(thought(json!({ "reasoningText": { "text": words } }))),
            Part::Thinking(words) if is_blank(signature) => text(words),
            Part::Thinking(words) => {
                Some(thought(json!({ "reasoningText": { "text": words, "signature": signature } })))
            }
            Part::ToolCall(call) => {
                let input = if call.arguments.is_object() { named(call.arguments) } else { json!({}) };
                Some(json!({ "toolUse": { "toolUseId": call.id, "name": call.name, "input": input } }))
            }
            _ => None,
        }
    };
    parts.iter().filter_map(part).collect()
}

/// Amazon refuses fields that have no name.
fn named(value: &Value) -> Value {
    match value {
        Value::Array(items) => items.iter().map(named).collect(),
        Value::Object(fields) => {
            let fields = fields.iter().filter(|(name, _)| !name.is_empty());
            fields.map(|(name, value)| (name.clone(), named(value))).collect::<Map<_, _>>().into()
        }
        other => other.clone(),
    }
}

struct Reader {
    model: Model,
    open: Vec<Piece>,
}

/// A piece that still arrives.
struct Piece {
    /// Amazon's number for it.
    number: Value,
    kind: Kind,
    /// Its place in the message.
    at: usize,
    /// Thoughts that nobody may read. The model wants them back.
    hidden: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Text,
    Thought,
    Call,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &Event) -> Result<(), String> {
        if event.name == "error" {
            return Err(event.data.clone());
        }
        let value = data(event)?;
        let number = &value["contentBlockIndex"];
        match event.name.as_str() {
            "contentBlockStart" if value["start"]["toolUse"].is_object() => {
                let call = |field: &str| value["start"]["toolUse"][field].as_str().unwrap_or_default();
                let at = answer.start_tool_call(call("toolUseId"), call("name"));
                self.open.push(Piece { number: number.clone(), kind: Kind::Call, at, hidden: Vec::new() });
            }
            "contentBlockDelta" => self.more(answer, number, &value["delta"]),
            "contentBlockStop" => {
                if let Some(found) = self.open.iter().position(|piece| piece.number == *number) {
                    answer.end(self.open.remove(found).at);
                }
            }
            "messageStop" => {
                let word = value["stopReason"].as_str().unwrap_or_default();
                let reason = match word {
                    "end_turn" | "stop_sequence" => StopReason::Stop,
                    "max_tokens" | "model_context_window_exceeded" => StopReason::Length,
                    "tool_use" => StopReason::ToolUse,
                    _ => StopReason::Error,
                };
                answer.stop(word, reason);
            }
            "metadata" if value["usage"].is_object() => {
                let count = |field: &str| value["usage"][field].as_u64().unwrap_or_default();
                let usage = Usage {
                    input: count("inputTokens"),
                    output: count("outputTokens"),
                    cache_read: count("cacheReadInputTokens"),
                    cache_write: count("cacheWriteInputTokens"),
                    ..Usage::default()
                };
                answer.spend(&self.model, usage, 1.0);
            }
            name if name.ends_with("Exception") => {
                return Err(match (what_went_wrong(name), value["message"].as_str()) {
                    (Some(kind), Some(message)) => format!("{kind}: {message}"),
                    _ => event.data.clone(),
                });
            }
            _ => {}
        }
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        match answer.stop_reason() {
            StopReason::Pending => Err("Bedrock stream ended without a stop reason".to_owned()),
            StopReason::Error => Err(stopped(answer)),
            _ => {
                self.open.drain(..).for_each(|piece| answer.end(piece.at));
                Ok(())
            }
        }
    }

    fn refusal(&self, status: u16, body: &str) -> String {
        let error: Value = serde_json::from_str(body).unwrap_or_default();
        let message = error["message"].as_str().or_else(|| error["Message"].as_str());
        // Each kind has its own number.
        let kind = match status {
            400 => "Validation error",
            403 => "AccessDeniedException",
            404 => "ResourceNotFoundException",
            408 => "ModelTimeoutException",
            424 => "ModelErrorException",
            429 => "Throttling error",
            500 => "Internal server error",
            503 => "Service unavailable",
            _ => "",
        };
        match message {
            Some(message) if !kind.is_empty() => format!("{kind}: {message}"),
            _ => refusal(status, &error, body),
        }
    }
}

/// What an exception in the middle of an answer means.
fn what_went_wrong(exception: &str) -> Option<&'static str> {
    Some(match exception {
        "internalServerException" => "Internal server error",
        "modelStreamErrorException" => "Model stream error",
        "validationException" => "Validation error",
        "throttlingException" => "Throttling error",
        "serviceUnavailableException" => "Service unavailable",
        _ => return None,
    })
}

impl Reader {
    /// The open piece with this number, when it is of this kind. A text or a thought begins with its first words.
    fn piece(&mut self, answer: &mut Answer, number: &Value, kind: Kind) -> Option<&mut Piece> {
        let found = self.open.iter().position(|piece| piece.number == *number);
        let found = found.or_else(|| {
            let at = match kind {
                Kind::Text => answer.start_text(),
                Kind::Thought => answer.start_thinking(),
                Kind::Call => return None,
            };
            if kind == Kind::Thought {
                answer.set(at, "thinkingSignature", "");
            }
            self.open.push(Piece { number: number.clone(), kind, at, hidden: Vec::new() });
            Some(self.open.len() - 1)
        })?;
        self.open.get_mut(found).filter(|piece| piece.kind == kind)
    }

    fn more(&mut self, answer: &mut Answer, number: &Value, delta: &Value) {
        if let Some(words) = delta["text"].as_str() {
            if let Some(piece) = self.piece(answer, number, Kind::Text) {
                answer.text(piece.at, words);
            }
        } else if delta["toolUse"].is_object() {
            if let Some(piece) = self.piece(answer, number, Kind::Call) {
                answer.tool_call(piece.at, delta["toolUse"]["input"].as_str().unwrap_or_default());
            }
        } else if delta["reasoningContent"].is_object()
            && let Some(piece) = self.piece(answer, number, Kind::Thought)
        {
            let part = |field: &str| delta["reasoningContent"][field].as_str().filter(|part| !part.is_empty());
            if let Some(words) = part("text") {
                answer.thinking(piece.at, words);
            }
            if let Some(signature) = part("signature").filter(|_| piece.hidden.is_empty()) {
                answer.extend(piece.at, "thinkingSignature", signature);
            }
            if let Some(hidden) = part("redactedContent").and_then(|hidden| BASE64.decode(hidden).ok()) {
                if piece.hidden.is_empty() {
                    answer.set(piece.at, "redacted", true);
                    answer.thinking(piece.at, "[Reasoning redacted]");
                }
                piece.hidden.extend(hidden);
                answer.set(piece.at, "thinkingSignature", BASE64.encode(&piece.hidden));
            }
        }
    }
}
