//! A tutor's answer in the protocols that the fake server speaks.

use serde_json::{Value, json};

#[derive(Debug, Clone, Default)]
pub struct Answer {
    pub thoughts: Vec<String>,
    pub words: Vec<String>,
    /// The names of tools and their arguments.
    pub calls: Vec<(String, Value)>,
}

impl Answer {
    pub fn in_completions(&self) -> Vec<Vec<u8>> {
        let chunk = |delta: Value, reason: Value| {
            let choice = json!({ "index": 0, "delta": delta, "finish_reason": reason });
            json!({ "id": "chatcmpl-fake", "model": "fake", "choices": [choice] })
        };
        let thoughts = self.thoughts.iter().map(|word| json!({ "reasoning_content": word }));
        let words = self.words.iter().map(|word| json!({ "content": word }));
        let calls = self.calls.iter().enumerate().map(|(index, (name, arguments))| {
            let function = json!({ "name": name, "arguments": arguments.to_string() });
            json!({ "tool_calls": [{ "index": index, "id": format!("call_{index}"), "function": function }] })
        });
        let reason = if self.calls.is_empty() { "stop" } else { "tool_calls" };
        let usage = json!({ "prompt_tokens": 1200, "completion_tokens": 80 });
        let deltas = thoughts.chain(words).chain(calls);
        deltas
            .map(|delta| chunk(delta, Value::Null))
            .chain([chunk(json!({}), reason.into()), json!({ "id": "chatcmpl-fake", "choices": [], "usage": usage })])
            .map(|event| format!("data: {event}\n\n"))
            .chain(["data: [DONE]\n\n".to_owned()])
            .map(String::into_bytes)
            .collect()
    }

    pub fn in_responses(&self) -> Vec<Vec<u8>> {
        // Each item is sent empty, then what is added to it, and then as a whole.
        let mut items = Vec::new();
        if !self.thoughts.is_empty() {
            let item = |summary: Value| json!({ "type": "reasoning", "id": "rs_fake", "summary": summary });
            let whole = item(json!([{ "type": "summary_text", "text": self.thoughts.concat() }]));
            items.push((item(json!([])), "response.reasoning_summary_text.delta", self.thoughts.clone(), whole));
        }
        if !self.words.is_empty() {
            let item = |content: Value| json!({ "type": "message", "id": "msg_fake", "role": "assistant", "content": content });
            let whole = item(json!([{ "type": "output_text", "text": self.words.concat() }]));
            items.push((item(json!([])), "response.output_text.delta", self.words.clone(), whole));
        }
        for (index, (name, arguments)) in self.calls.iter().enumerate() {
            let (id, call) = (format!("fc_{index}"), format!("call_{index}"));
            let item = |arguments: &str| json!({ "type": "function_call", "id": id, "call_id": call, "name": name, "arguments": arguments });
            let arguments = arguments.to_string();
            let whole = item(&arguments);
            items.push((item(""), "response.function_call_arguments.delta", vec![arguments], whole));
        }
        let mut events = vec![json!({ "type": "response.created", "response": { "id": "resp_fake" } })];
        for (index, (empty, kind, words, whole)) in items.into_iter().enumerate() {
            events.push(json!({ "type": "response.output_item.added", "output_index": index, "item": empty }));
            events.extend(words.iter().map(|word| json!({ "type": kind, "output_index": index, "delta": word })));
            events.push(json!({ "type": "response.output_item.done", "output_index": index, "item": whole }));
        }
        let usage = json!({ "input_tokens": 1200, "output_tokens": 80, "total_tokens": 1280 });
        let response = json!({ "id": "resp_fake", "status": "completed", "usage": usage });
        events.push(json!({ "type": "response.completed", "response": response }));
        events.iter().map(|event| format!("data: {event}\n\n").into_bytes()).collect()
    }
}
