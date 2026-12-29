//! `google-generative-ai`: Gemini and Gemma at Google.

use std::borrow::Cow;

use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::{Result, told};
use reqwest::header::{HeaderMap, HeaderName};
use serde_json::{Map, Value, json};

use super::{Protocol, Read, Request, cut, data, headers, history, is_there, plain_id, said, sign, url};
use crate::{answer::Answer, ask::Ask, size, sse};

pub struct Gemini;

impl Protocol for Gemini {
    fn sign(&self, headers: &mut HeaderMap, key: Option<&str>) -> Result<()> {
        sign(headers, HeaderName::from_static("x-goog-api-key"), "", key)
    }

    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request> {
        let mut headers = headers(ask.model, &[]);
        self.sign(&mut headers, key)?;
        let path = format!("models/{}:streamGenerateContent?alt=sse", ask.model.id());
        Ok(Request { url: url(ask.model, &path), headers, body: body(ask)? })
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read> {
        Box::new(Reader { model: ask.model.clone(), open: None, calls: 0 })
    }
}

/// The families differ in what they accept.
#[derive(Clone, Copy, PartialEq)]
enum Family {
    /// Gemini 3 Pro cannot stop thinking.
    ThreePro,
    ThreeFlash,
    Gemma,
    Other,
}

fn family(model: &Model) -> Family {
    let id = model.id().to_lowercase();
    let is_three = |kind: &str| {
        id.split("gemini-3").skip(1).any(|rest| {
            let digits =
                rest.strip_prefix('.').map(|rest| rest.trim_start_matches(|digit: char| digit.is_ascii_digit()));
            rest.starts_with(kind) || digits.is_some_and(|rest| rest.starts_with(kind))
        })
    };
    if is_three("-pro") {
        Family::ThreePro
    } else if is_three("-flash") || id == "gemini-flash-latest" || id == "gemini-flash-lite-latest" {
        Family::ThreeFlash
    } else if id.contains("gemma-4") || id.contains("gemma4") {
        Family::Gemma
    } else {
        Family::Other
    }
}

/// The generation of a Gemini, nothing for other models.
fn generation(model: &Model) -> Option<u32> {
    let id = model.id().to_lowercase();
    let rest = id.strip_prefix("gemini-live-").or(id.strip_prefix("gemini-"))?;
    rest.chars().take_while(char::is_ascii_digit).collect::<String>().parse().ok()
}

fn wants_ids(model: &Model) -> bool {
    model.id().starts_with("claude-")
        || model.id().starts_with("gpt-oss-")
        || generation(model).is_some_and(|generation| generation >= 3)
}

fn body(ask: &Ask) -> Result<Value> {
    let model = ask.model;
    let mut body = json!({ "contents": contents(ask) });
    if !ask.system.is_empty() {
        body["systemInstruction"] = json!({ "parts": [{ "text": ask.system }], "role": "user" });
    }
    if !ask.tools.is_empty() {
        let tools: Vec<_> = ask
            .tools
            .iter()
            .map(|tool| {
                json!({ "name": tool.name, "description": tool.description, "parametersJsonSchema": tool.parameters })
            })
            .collect();
        body["tools"] = json!([{ "functionDeclarations": tools }]);
    }
    let mut settings = Map::new();
    if let Some(temperature) = ask.temperature {
        settings.insert("temperature".to_owned(), temperature.into());
    }
    let room = size::room_for_answer(ask, ask.max_tokens.unwrap_or(model.max_tokens()));
    settings.insert("maxOutputTokens".to_owned(), room.into());
    if model.can_think() {
        settings.insert("thinkingConfig".to_owned(), thinking(model, ask.thinking)?);
    }
    body["generationConfig"] = settings.into();
    Ok(body)
}

fn thinking(model: &Model, wanted: ThinkingLevel) -> Result<Value> {
    use ThinkingLevel::*;
    let family = family(model);
    if wanted == Off {
        // Gemini 3 thinks at least a little. Without a wish to see it, that stays hidden.
        return Ok(match family {
            Family::ThreePro => json!({ "thinkingLevel": "LOW" }),
            Family::ThreeFlash | Family::Gemma => json!({ "thinkingLevel": "MINIMAL" }),
            Family::Other => json!({ "thinkingBudget": 0 }),
        });
    }
    let level = match model.nearest_thinking_level(wanted) {
        Off => High,
        level => match model.mapped_level(level).and_then(Value::as_str) {
            Some(name) => {
                ThinkingLevel::ALL.into_iter().find(|known| known.name() == name.to_lowercase()).unwrap_or(Max)
            }
            None => level,
        },
    };
    let place = match level {
        Minimal => 0,
        Low => 1,
        Medium => 2,
        High => 3,
        Off | Xhigh | Max => {
            return Err(told("This model has no such thinking level. Choose another one, or another model."));
        }
    };
    if family != Family::Other {
        let levels = match family {
            Family::ThreePro => ["LOW", "LOW", "HIGH", "HIGH"],
            Family::Gemma => ["MINIMAL", "MINIMAL", "HIGH", "HIGH"],
            _ => ["MINIMAL", "LOW", "MEDIUM", "HIGH"],
        };
        return Ok(json!({ "includeThoughts": true, "thinkingLevel": levels[place] }));
    }
    let id = model.id();
    let budget = if id.contains("2.5-pro") {
        [128, 2048, 8192, 32768][place]
    } else if id.contains("2.5-flash-lite") {
        [512, 2048, 8192, 24576][place]
    } else if id.contains("2.5-flash") {
        [128, 2048, 8192, 24576][place]
    } else {
        -1
    };
    Ok(json!({ "includeThoughts": true, "thinkingBudget": budget }))
}

fn is_blank(text: &str) -> bool {
    text.trim().is_empty()
}

fn media(mime_type: &str, data: &str) -> Value {
    json!({ "inlineData": { "mimeType": mime_type.split(';').next().unwrap_or_default().trim(), "data": data } })
}

fn contents(ask: &Ask) -> Vec<Value> {
    let model = ask.model;
    let wants_ids = wants_ids(model);
    let rename = |id: &str, _: &Message| if wants_ids { plain_id(id, 64) } else { id.to_owned() };
    let mut contents: Vec<Value> = Vec::new();
    let history = history::for_provider(ask.messages, model, rename);
    for message in history.iter().map(Cow::as_ref) {
        let (role, parts) = match message.role() {
            Role::User => {
                let part = |part: Part| match part {
                    Part::Text(text) => Some(json!({ "text": text })),
                    Part::Image(file) => Some(media(file.mime_type, file.data)),
                    Part::Audio(file) if file.is_for_model => Some(media(file.mime_type, file.data)),
                    _ => None,
                };
                ("user", message.parts().filter_map(part).collect())
            }
            Role::Assistant => ("model", answer(message, model, wants_ids)),
            Role::ToolResult => {
                tool_result(&mut contents, message, model, wants_ids);
                continue;
            }
            Role::Other => continue,
        };
        if !parts.is_empty() {
            contents.push(json!({ "role": role, "parts": parts }));
        }
    }
    contents
}

/// Google signs its thoughts, and wants each signature back where it was.
fn signed(mut part: Value, signature: &Value, is_same: bool) -> Value {
    let is_base64 = |text: &str| {
        let body = text.trim_end_matches('=');
        !body.is_empty()
            && text.len() - body.len() <= 2
            && text.len().is_multiple_of(4)
            && body.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+/".contains(&byte))
    };
    if let Some(signature) = signature.as_str().filter(|text| is_same && is_base64(text)) {
        part["thoughtSignature"] = signature.into();
    }
    part
}

fn answer(message: &Message, model: &Model, wants_ids: bool) -> Vec<Value> {
    let is_same = message.model() == (model.provider(), model.id());
    let old_text = message.get("content").as_str().map(|text| Value::from(Part::Text(text)));
    let parts = message.get("content").as_array().map_or(&[][..], Vec::as_slice);
    let convert = |part: &Value| match Part::read(part) {
        Part::Text(text) => {
            let part = signed(json!({ "text": text }), &part["textSignature"], is_same);
            // An empty text can carry the signature on which the next step depends.
            (!is_blank(text) || part.get("thoughtSignature").is_some()).then_some(part)
        }
        Part::Thinking(text) => {
            let part = signed(json!({ "thought": true, "text": text }), &part["thinkingSignature"], is_same);
            (!is_blank(text) || part.get("thoughtSignature").is_some()).then_some(part)
        }
        Part::ToolCall(call) => {
            let arguments = if call.arguments.is_null() { json!({}) } else { call.arguments.clone() };
            let mut function = json!({ "name": call.name, "args": arguments });
            if wants_ids {
                function["id"] = call.id.into();
            }
            Some(signed(json!({ "functionCall": function }), &part["thoughtSignature"], is_same))
        }
        _ => None,
    };
    old_text.iter().chain(parts).filter_map(convert).collect()
}

fn tool_result(contents: &mut Vec<Value>, message: &Message, model: &Model, wants_ids: bool) {
    let (id, name) = message.answered_call();
    let text = message.texts().collect::<Vec<_>>().join("\n");
    let pictures: Vec<_> = message
        .parts()
        .filter_map(|part| match part {
            Part::Image(image) if model.takes("image") => Some(media(image.mime_type, image.data)),
            _ => None,
        })
        .collect();
    let text = if text.is_empty() && !pictures.is_empty() { "(see attached image)" } else { &text };
    let outcome = if message.is_tool_error() { "error" } else { "output" };
    let mut response = json!({ "name": name, "response": { outcome: text } });
    // Older generations take the pictures of a tool only from the user.
    let takes_pictures = generation(model).is_none_or(|generation| generation >= 3);
    if !pictures.is_empty() && takes_pictures {
        response["parts"] = pictures.clone().into();
    }
    if wants_ids {
        response["id"] = id.into();
    }
    let part = json!({ "functionResponse": response });
    let is_results = |content: &Value| {
        content["role"] == "user"
            && content["parts"]
                .as_array()
                .is_some_and(|parts| parts.iter().any(|part| part["functionResponse"].is_object()))
    };
    // The results of all tools that were asked for together belong into one turn.
    match contents.last_mut().filter(|last| is_results(last)).and_then(|last| last["parts"].as_array_mut()) {
        Some(parts) => parts.push(part),
        None => contents.push(json!({ "role": "user", "parts": [part] })),
    }
    if !pictures.is_empty() && !takes_pictures {
        let parts: Vec<_> = std::iter::once(json!({ "text": "Tool result image:" })).chain(pictures).collect();
        contents.push(json!({ "role": "user", "parts": parts }));
    }
}

struct Reader {
    model: Model,
    /// The text or thought that is arriving, and whether it is a thought.
    open: Option<(usize, bool)>,
    /// How many calls got an id from this reader.
    calls: usize,
}

impl Read for Reader {
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String> {
        let chunk = data(event)?;
        if is_there(&chunk["error"]) {
            return Err(self.refusal(chunk["error"]["code"].as_u64().unwrap_or(500) as u16, &chunk.to_string()));
        }
        if answer.message().get("responseId").is_null() && is_there(&chunk["responseId"]) {
            answer.message_mut().set("responseId", chunk["responseId"].clone());
        }
        let candidate = &chunk["candidates"][0];
        for part in candidate["content"]["parts"].as_array().into_iter().flatten() {
            if let Some(text) = part["text"].as_str() {
                self.text(answer, part, text);
            }
            if part["functionCall"].is_object() {
                self.call(answer, part);
            }
        }
        if let Some(word) = candidate["finishReason"].as_str().filter(|word| !word.is_empty()) {
            let calls_tool = answer.message().tool_calls().next().is_some();
            let reason = match word {
                "STOP" if calls_tool => StopReason::ToolUse,
                "STOP" => StopReason::Stop,
                "MAX_TOKENS" => StopReason::Length,
                _ => StopReason::Error,
            };
            answer.stop(word, reason);
        }
        if chunk["usageMetadata"].is_object() {
            let count = |field: &str| chunk["usageMetadata"][field].as_u64().unwrap_or_default();
            let (cache_read, thoughts) = (count("cachedContentTokenCount"), count("thoughtsTokenCount"));
            let usage = Usage {
                input: count("promptTokenCount").saturating_sub(cache_read),
                output: count("candidatesTokenCount") + thoughts,
                cache_read,
                reasoning: Some(thoughts),
                ..Usage::default()
            };
            answer.spend(&self.model, usage, 1.0);
        }
        Ok(())
    }

    fn end(&mut self, answer: &mut Answer) -> Result<(), String> {
        self.close(answer);
        match answer.stop_reason() {
            StopReason::Pending => Err("Google stream ended without a finish reason".to_owned()),
            StopReason::Error => {
                Err(format!("Provider stopped with: {}", answer.message().get("rawStopReason").as_str().unwrap_or("?")))
            }
            _ => Ok(()),
        }
    }

    /// Google's library puts the whole error into its message.
    fn refusal(&self, status: u16, body: &str) -> String {
        match serde_json::from_str::<Value>(body) {
            Ok(whole) if whole["error"].is_object() => cut(&whole.to_string()),
            Ok(whole) if is_there(&whole) => format!("{status} {}", said(&whole).unwrap_or_default()),
            _ if body.trim().is_empty() => format!("{status} status code (no body)"),
            _ => cut(&json!({ "error": { "message": body, "code": status, "status": "" } }).to_string()),
        }
    }
}

impl Reader {
    fn close(&mut self, answer: &mut Answer) {
        if let Some((at, _)) = self.open.take() {
            answer.end(at);
        }
    }

    fn text(&mut self, answer: &mut Answer, part: &Value, text: &str) {
        let is_thought = part["thought"] == true;
        if self.open.is_none_or(|(_, thinks)| thinks != is_thought) {
            self.close(answer);
            let at = if is_thought { answer.start_thinking() } else { answer.start_text() };
            self.open = Some((at, is_thought));
        }
        let Some((at, _)) = self.open else { return };
        if is_thought {
            answer.thinking(at, text);
        } else {
            answer.text(at, text);
        }
        if is_there(&part["thoughtSignature"]) {
            let field = if is_thought { "thinkingSignature" } else { "textSignature" };
            answer.set(at, field, part["thoughtSignature"].clone());
        }
    }

    /// Calls come whole. Google does not always give them an id.
    fn call(&mut self, answer: &mut Answer, part: &Value) {
        self.close(answer);
        let function = &part["functionCall"];
        let name = function["name"].as_str().unwrap_or_default();
        let given = function["id"].as_str().filter(|id| !id.is_empty());
        let is_new = |id: &&str| answer.message().tool_calls().all(|call| call.id != *id);
        let id = given.filter(is_new).map(str::to_owned).unwrap_or_else(|| {
            self.calls += 1;
            format!("{name}_{}_{}", answer.message().timestamp().unwrap_or_default(), self.calls)
        });
        let at = answer.start_tool_call(&id, name);
        if is_there(&part["thoughtSignature"]) {
            answer.set(at, "thoughtSignature", part["thoughtSignature"].clone());
        }
        let arguments = if function["args"].is_null() { json!({}) } else { function["args"].clone() };
        answer.tool_call(at, &arguments.to_string());
        answer.end(at);
    }
}
