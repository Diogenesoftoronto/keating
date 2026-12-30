//! Holds each protocol to what Pi, the library behind the web app, sends to
//! providers and makes of their responses: `desktop/contract/exchanges`.

use keating_cases::{contract, expand, list, matches, text};
use keating_contracts::{
    message::{Message, StopReason},
    model::Model,
};
use keating_tutor::{
    answer::Change,
    ask::{Ask, ToolText},
    provider::{self, Incoming},
    trouble::{Kind, Trouble},
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

/// The parts of a question, which an [`Ask`] borrows.
struct Asked {
    model: Model,
    system: String,
    messages: Vec<Message>,
    tools: Vec<ToolText>,
    options: Value,
}

fn read<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"))
}

impl Asked {
    /// A case names only what differs from the file's own question.
    fn new(file: &Value, item: &Value) -> Self {
        let part = |name: &str| expand(item.get(name).unwrap_or(&file["ask"][name]));
        let mut model: Map<String, Value> = read(&file["ask"]["model"]);
        model.extend(item["model"].as_object().cloned().unwrap_or_default());
        Self {
            model: Model::new(model),
            system: part("system").as_str().unwrap_or_default().to_owned(),
            messages: read(&part("messages")),
            tools: list(&part("tools")).iter().map(read).collect(),
            options: part("options"),
        }
    }

    fn ask(&self) -> Ask<'_> {
        Ask {
            system: &self.system,
            tools: &self.tools,
            thinking: self.options.get("reasoning").map(read).unwrap_or_default(),
            max_tokens: self.options["maxTokens"].as_u64(),
            temperature: self.options["temperature"].as_f64(),
            session: self.options["sessionId"].as_str().unwrap_or_default(),
            ..Ask::new(&self.model, &self.messages)
        }
    }
}

fn as_recorded(change: &Change) -> Option<Value> {
    Some(match change {
        Change::TextStarted(at) => json!(["text_start", at]),
        Change::Text(at, more) => json!(["text_delta", at, more]),
        Change::TextEnded(at) => json!(["text_end", at]),
        Change::ThinkingStarted(at) => json!(["thinking_start", at]),
        Change::Thinking(at, more) => json!(["thinking_delta", at, more]),
        Change::ThinkingEnded(at) => json!(["thinking_end", at]),
        Change::ToolCallStarted(at, ..) => json!(["toolcall_start", at]),
        Change::ToolCall(at, more) => json!(["toolcall_delta", at, more]),
        Change::ToolCallEnded(at, _) => json!(["toolcall_end", at]),
        // Pi does not announce it, but puts it into the message.
        Change::Spent(_) => return None,
    })
}

/// Reads a reply that comes in these pieces.
fn understand<'a>(asked: &Asked, now: i64, reply: &Value, pieces: impl Iterator<Item = &'a [u8]>) -> (Value, Value) {
    let mut incoming = Incoming::new(&asked.ask(), now).unwrap();
    let mut changes = Vec::new();
    let status = reply["status"].as_u64().unwrap_or(200) as u16;
    let mut problem = (status != 200).then(|| incoming.refusal(status, text(&reply["body"])));
    if problem.is_none() {
        for piece in pieces {
            problem = incoming.feed(piece).err();
            changes.extend(incoming.take_changes());
            if problem.is_some() {
                break;
            }
        }
        problem = problem.or_else(|| incoming.end().err());
        changes.extend(incoming.take_changes());
    }
    let message = match problem {
        Some(problem) => incoming.fail(StopReason::Error, &problem),
        None => incoming.message(),
    };
    (changes.iter().filter_map(as_recorded).collect(), json!(message))
}

/// What differs, short enough to read.
fn difference(what: &str, found: &Value, recorded: &Value) -> Option<String> {
    let short = |value: &Value| value.to_string().chars().take(1200).collect::<String>();
    (!matches(found, recorded, true))
        .then(|| format!("{what}:\n  found    {}\n  recorded {}", short(found), short(recorded)))
}

fn question(file: &Value, item: &Value) -> Option<String> {
    let asked = Asked::new(file, item);
    let request = provider::request(&asked.ask(), file["key"].as_str()).unwrap();
    assert!(!format!("{request:?}").contains(text(&file["key"])), "the key shows in a debug output");
    let own = request.headers.iter().filter(|(name, _)| !["accept", "user-agent"].contains(&name.as_str()));
    let headers: Map<_, _> =
        own.map(|(name, value)| (name.to_string(), String::from_utf8_lossy(value.as_bytes()).into())).collect();
    let address = reqwest::Url::parse(&request.url).unwrap();
    let recorded = &item["request"];
    difference("address", &json!(address.as_str()), &recorded["url"])
        .or_else(|| difference("body", &request.body, &recorded["body"]))
        .or_else(|| difference("headers", &headers.into(), &recorded["headers"]))
}

/// The bytes of a reply: a text, or the messages of Amazon's event stream.
fn bytes(body: &Value) -> Vec<u8> {
    let Some(messages) = body.as_array() else { return text(body).into() };
    let message = |message: &Value| {
        let (kind, name) = (text(&message[0]), text(&message[1]));
        let (headers, content) = match kind {
            "error" => (vec![(":error-code".to_owned(), name), (":error-message".to_owned(), text(&message[2]))], None),
            _ => (vec![(format!(":{kind}-type"), name)], Some(message[2].to_string())),
        };
        let mut head = Vec::new();
        for (name, value) in std::iter::once((":message-type".to_owned(), kind)).chain(headers) {
            head.extend(
                [&[name.len() as u8], name.as_bytes(), &[7], &(value.len() as u16).to_be_bytes(), value.as_bytes()]
                    .concat(),
            );
        }
        let content = content.unwrap_or_default();
        let lengths = [head.len() + content.len() + 16, head.len()].map(|length| (length as u32).to_be_bytes());
        [&lengths.concat(), &[0; 4][..], &head, content.as_bytes(), &[0; 4]].concat()
    };
    messages.iter().flat_map(message).collect()
}

/// The reply must be understood in one piece, byte by byte, and cut in two anywhere.
fn answer(file: &Value, item: &Value) -> Option<String> {
    let asked = Asked::new(file, item);
    let body = bytes(&item["reply"]["body"]);
    let body = body.as_slice();
    let whole = (String::from("in one piece"), vec![body]);
    let bytes = (String::from("byte by byte"), body.chunks(1).collect());
    let halves = (1..body.len()).map(|at| (format!("cut at {at}"), vec![&body[..at], &body[at..]]));
    [whole, bytes].into_iter().chain(halves).find_map(|(how, pieces)| {
        let (changes, message) = understand(&asked, file["now"].as_i64().unwrap(), &item["reply"], pieces.into_iter());
        difference(&format!("message {how}"), &message, &item["message"])
            .or_else(|| difference(&format!("changes {how}"), &changes, &item["changes"]))
    })
}

fn hold(name: &str) {
    let file = contract(&format!("exchanges/{name}.json"));
    let check = |cases: &str, check: fn(&Value, &Value) -> Option<String>| -> Vec<String> {
        let found =
            list(&file[cases]).iter().filter_map(|item| Some(format!("{}, {}", item["name"], check(&file, item)?)));
        found.collect()
    };
    let problems = [check("questions", question), check("answers", answer)].concat();
    assert!(problems.is_empty(), "{} cases went wrong:\n{}", problems.len(), problems.join("\n"));
}

/// The web app adds recordings to Pi's request itself, so no exchange holds one.
#[test]
fn a_recording_goes_only_to_a_model_that_hears() {
    let mut model: Model = read(&json!({ "id": "m", "api": "openai-completions", "provider": "p", "baseUrl": "x" }));
    let recording = |kind: &str| json!({ "type": "audio", "mimeType": kind, "data": "YQ==", "filename": "a" });
    let mut kept = recording("audio/webm");
    kept["sendToModel"] = false.into();
    let ask = |model: &Model, kind: &str| {
        let content = json!([{ "type": "text", "text": "Listen" }, recording(kind), kept]);
        let messages: Vec<Message> = read(&json!([{ "role": "user", "content": content }]));
        provider::request(&Ask::new(model, &messages), Some("key")).map(|request| request.body["messages"][0].clone())
    };
    assert_eq!(
        ask(&model, "audio/WAV; codecs=1").unwrap()["content"],
        json!([{ "type": "text", "text": "Listen" }, { "type": "input_audio", "input_audio": { "data": "YQ==", "format": "wav" } }])
    );
    assert_eq!(ask(&model, "audio/mpeg").unwrap()["content"][1]["input_audio"]["format"], "mp3");
    assert!(ask(&model, "audio/webm").unwrap_err().to_string().contains("cannot listen"));
    model.set("api", "anthropic-messages");
    assert!(ask(&model, "audio/wav").is_err());
}

#[test]
fn asks_nobody_without_a_key_and_never_with_a_claude_subscription() {
    for (api, provider) in [("openai-completions", "openai"), ("anthropic-messages", "anthropic")] {
        let mut model: Model = read(&json!({ "id": "m", "api": api, "provider": provider, "baseUrl": "https://x" }));
        for key in [None, Some(""), Some("  ")] {
            let problem = provider::request(&Ask::new(&model, &[]), key).unwrap_err().to_string();
            assert!(problem.starts_with("Authentication error"), "{problem}");
        }
        assert!(provider::request(&Ask::new(&model, &[]), Some("line\nbreak")).is_err());
        // A gateway can be told in the model's own headers who asks.
        model.set("headers", json!({ "cf-aig-authorization": "Bearer x" }));
        assert!(provider::request(&Ask::new(&model, &[]), None).is_ok());
    }
    let claude: Model = read(&json!({ "id": "m", "api": "anthropic-messages", "provider": "anthropic" }));
    let problem = provider::request(&Ask::new(&claude, &[]), Some("sk-ant-oat01-x")).unwrap_err().to_string();
    assert!(problem.contains("API key") && !problem.contains("oat01"), "{problem}");
}

#[test]
fn a_refusal_without_words_names_its_number() {
    for api in [
        "openai-completions",
        "anthropic-messages",
        "openai-responses",
        "google-generative-ai",
        "bedrock-converse-stream",
    ] {
        let model: Model = read(&json!({ "id": "m", "api": api, "provider": "p" }));
        let said = Incoming::new(&Ask::new(&model, &[]), 0).unwrap().refusal(503, " ");
        assert!(said.contains("503 status code (no body)"), "{api}: {said}");
    }
}

/// Pi calls such an event invalid, and nobody learns what happened.
#[test]
fn mistral_says_why_it_breaks_off() {
    let model: Model = read(&json!({ "id": "m", "api": "mistral-conversations", "provider": "mistral" }));
    let mut incoming = Incoming::new(&Ask::new(&model, &[]), 0).unwrap();
    let error = json!({ "object": "error", "message": "Service tier capacity exceeded", "code": "3505" });
    let said = incoming.feed(format!("data: {error}\n\n").as_bytes()).unwrap_err();
    assert_eq!(said, "Mistral API error: Service tier capacity exceeded");
}

#[test]
fn what_amazon_says_is_understood() {
    let model: Model = read(&json!({ "id": "m", "api": "bedrock-converse-stream", "provider": "amazon-bedrock" }));
    let refusal = |status, body: &str| Incoming::new(&Ask::new(&model, &[]), 0).unwrap().refusal(status, body);
    for (status, sentence, kind) in [
        (400, "Input is too long for requested model.", Kind::ContextLength),
        (400, "The provided model identifier is invalid.", Kind::InvalidRequest),
        (403, "Authentication failed: Please make sure your API Key is valid.", Kind::Auth),
        (403, "The security token included in the request is invalid.", Kind::Auth),
        (403, "You don't have access to the model with the specified model ID.", Kind::Permission),
        (404, "This model version has reached the end of its life.", Kind::ModelUnavailable),
        (408, "Processing time exceeded the model timeout length.", Kind::Timeout),
        (424, "The request failed due to an error while processing the model.", Kind::Server),
        (429, "Too many tokens, please wait before trying again.", Kind::RateLimit),
        (500, "The system encountered an unexpected error during processing.", Kind::Server),
        (503, "Bedrock is unable to process your request.", Kind::Server),
        (529, "Overloaded", Kind::Server),
    ] {
        for field in ["message", "Message"] {
            let said = refusal(status, &json!({ field: sentence }).to_string());
            assert!(said.contains(sentence), "{said}");
            assert_eq!(Trouble::of(&said).kind, kind, "{said}");
        }
    }
    assert_eq!(refusal(502, "<html>Bad Gateway</html>"), "502 <html>Bad Gateway</html>");
    for word in ["content_filtered", "guardrail_intervened"] {
        assert_eq!(Trouble::of(&format!("Provider stopped with: {word}")).kind, Kind::Safety);
    }
}

/// Pi leaves them open, and whoever watches the changes would wait for the arguments of the tool.
#[test]
fn pieces_that_amazon_does_not_end_are_ended() {
    let model: Model = read(&json!({ "id": "m", "api": "bedrock-converse-stream", "provider": "amazon-bedrock" }));
    let mut incoming = Incoming::new(&Ask::new(&model, &[]), 0).unwrap();
    let call = json!({ "toolUse": { "toolUseId": "t", "name": "quiz" } });
    let stream = json!([
        ["event", "contentBlockStart", { "contentBlockIndex": 0, "start": call }],
        ["event", "contentBlockDelta", { "contentBlockIndex": 0, "delta": { "toolUse": { "input": "{\"topic\":\"tides\"}" } } }],
        ["event", "messageStop", { "stopReason": "tool_use" }],
    ]);
    incoming.feed(&bytes(&stream)).unwrap();
    incoming.end().unwrap();
    assert_eq!(incoming.take_changes().pop(), Some(Change::ToolCallEnded(0, json!({ "topic": "tides" }))));
}

#[test]
fn amazon_takes_only_some_kinds_of_pictures() {
    let model =
        json!({ "id": "m", "api": "bedrock-converse-stream", "provider": "amazon-bedrock", "input": ["image"] });
    let model: Model = read(&model);
    let picture = json!([{ "type": "image", "mimeType": "image/bmp", "data": "YQ==" }]);
    let messages: Vec<Message> = read(&json!([{ "role": "user", "content": picture }]));
    let problem = provider::request(&Ask::new(&model, &messages), Some("key")).unwrap_err().to_string();
    assert!(problem.contains("JPEG, PNG, GIF and WebP"), "{problem}");
}

/// Some servers send the arguments of a tool whole, at its beginning. Pi loses them.
#[test]
fn arguments_that_come_whole_are_kept() {
    let model: Model = read(&json!({ "id": "m", "api": "anthropic-messages", "provider": "p" }));
    let mut incoming = Incoming::new(&Ask::new(&model, &[]), 0).unwrap();
    let start = json!({ "type": "tool_use", "id": "t", "name": "quiz", "input": { "topic": "tides" } });
    for event in [
        json!({ "type": "content_block_start", "index": 0, "content_block": start }),
        json!({ "type": "content_block_stop", "index": 0 }),
        json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" } }),
    ] {
        incoming.feed(format!("event: {}\ndata: {event}\n\n", text(&event["type"])).as_bytes()).unwrap();
    }
    incoming.end().unwrap();
    assert_eq!(incoming.message().tool_calls().next().unwrap().arguments, &json!({ "topic": "tides" }));
}

#[test]
fn openai_completions() {
    hold("openai-completions");
}

#[test]
fn anthropic_messages() {
    hold("anthropic-messages");
}

#[test]
fn openai_responses() {
    hold("openai-responses");
}

#[test]
fn google_generative_ai() {
    hold("google-generative-ai");
}

#[test]
fn mistral_conversations() {
    hold("mistral-conversations");
}

#[test]
fn bedrock_converse_stream() {
    hold("bedrock-converse-stream");
}
