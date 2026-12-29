//! Messages and models as the web app has saved them over the years.

use keating_cases::{gives, hold};
use keating_contracts::{
    message::{Message, Part, Role, StopReason, Usage},
    model::Model,
};
use serde_json::{Value, json};

/// One of every shape found in the web app, its tests and Pi's types, with oddities that must survive.
const SAVED: &[&str] = &[
    r#"{"role":"user","content":"Explain limits","timestamp":1790000000000}"#,
    r#"{"role":"user","content":[{"type":"text","text":"Hi ☕ \ud83c\udf0a"}],"keatingTextOnlyComposer":true,"timestamp":1}"#,
    r#"{"role":"user","content":[{"type":"text","text":"See","keatingAttachmentPreview":{"width":3}},{"type":"image","mimeType":"image/png","data":"aW1n"},{"type":"image","data":"aW1n","mimeType":"image/png"},{"type":"audio","mimeType":"audio/webm","data":"YXVkaW8=","filename":"take.webm","sendToModel":false}],"timestamp":2}"#,
    r#"{"role":"user-with-attachments","timestamp":42,"content":"Explain these","attachments":[{"type":"image","content":"aW1hZ2U=","mimeType":"image/png","fileName":"diagram.png"},{"type":"document","content":"","mimeType":"text/plain","fileName":"notes.txt","extractedText":"My notes"},{"type":"document","content":"","mimeType":"application/pdf","fileName":"empty.pdf"}]}"#,
    r#"{"role":"assistant","content":[{"type":"thinking","thinking":"Hm.","thinkingSignature":"c2ln"},{"type":"thinking","thinking":"","thinkingSignature":"b3BhcXVl","redacted":true},{"type":"text","text":"A limit…","textSignature":"{\"v\":1,\"id\":\"msg_1\",\"phase\":\"final_answer\"}"},{"type":"toolCall","id":"call_1|fc_2","name":"quiz","arguments":{"b":[1,2.50,-0.0,1e21,12345678901234567890],"a":null},"thoughtSignature":"dA==","namespace":"n"}],"api":"openai-responses","provider":"openai","model":"gpt","usage":{"input":10,"output":4,"cacheRead":3,"cacheWrite":2,"cacheWrite1h":1,"reasoning":0,"totalTokens":19,"cost":{"input":0.000012345678901234567,"output":0.1,"cacheRead":0,"cacheWrite":0,"total":0.10001234567890123}},"stopReason":"toolUse","timestamp":3,"responseId":"resp_1","responseModel":"gpt-1","rawStopReason":"tool_calls","endTurn":false,"diagnostics":[{"type":"x","timestamp":4}]}"#,
    r#"{"role":"assistant","content":"The oldest sessions hold a text here","timestamp":5}"#,
    r#"{"role":"assistant","content":[],"api":"a","provider":"p","model":"m","timestamp":6,"stopReason":"error","errorMessage":"429 rate limited","usage":null,"__keatingRetryAttempts":3,"__keatingRetryExhausted":true,"__keatingUndeliveredTurn":true}"#,
    r#"{"role":"toolResult","toolCallId":"call_1","toolName":"quiz","content":[{"type":"text","text":"ok"}],"details":{"kind":"quiz","z":1,"a":2},"addedToolNames":["due"],"isError":false,"timestamp":7}"#,
    r#"{"role":"artifact","action":"create","filename":"notes.md","content":"x","timestamp":"2026-01-01T00:00:00.000Z"}"#,
    r#"{"role":"custom","customType":"session-context","content":"Learner context loaded"}"#,
    r#"{"content":[null,3,{"type":"hologram","data":1},{"type":"text"}],"role":7,"timestamp":null}"#,
    r#"{}"#,
];

fn read(text: &str) -> Message {
    serde_json::from_str(text).unwrap_or_else(|error| panic!("{text}: {error}"))
}

#[test]
fn writes_back_exactly_what_it_read() {
    for saved in SAVED {
        // Only the spelling of a number and of an escaped letter may change, as in the web app.
        let plain = serde_json::from_str::<Value>(saved).unwrap().to_string();
        assert_eq!(serde_json::to_string(&read(saved)).unwrap(), plain);
    }
    let model = r#"{"id":"m","name":"M","api":"x","provider":"p","baseUrl":"","reasoning":true,"thinkingLevelMap":{"off":null},"input":["text"],"cost":{"input":0.1,"tiers":[]},"contextWindow":1,"maxTokens":2,"compat":{"z":1,"a":null},"new":[]}"#;
    assert_eq!(serde_json::to_string(&serde_json::from_str::<Model>(model).unwrap()).unwrap(), model);
}

#[test]
fn reads_what_every_app_needs() {
    let messages: Vec<Message> = SAVED.iter().map(|saved| read(saved)).collect();
    let roles: Vec<Role> = messages.iter().map(Message::role).collect();
    use Role::*;
    assert_eq!(
        roles,
        [User, User, User, User, Assistant, Assistant, Assistant, ToolResult, Other, Other, Other, Other]
    );

    let files = &messages[2];
    let media: Vec<bool> = files
        .parts()
        .filter_map(|part| match part {
            Part::Image(media) | Part::Audio(media) => Some(media.is_for_model),
            _ => None,
        })
        .collect();
    assert_eq!(media, [true, true, false]);
    assert!(files.attachments().next().is_none());

    let older: Vec<_> = messages[3].attachments().map(|file| (file.file_name, file.extracted_text)).collect();
    assert_eq!(older, [("diagram.png", None), ("notes.txt", Some("My notes")), ("empty.pdf", None)]);

    let answer = &messages[4];
    assert_eq!(answer.texts().collect::<Vec<_>>(), ["A limit…"]);
    assert_eq!(answer.stop_reason(), Some(StopReason::ToolUse));
    assert_eq!(answer.model(), ("openai", "gpt"));
    let call = answer.tool_calls().next().unwrap();
    assert_eq!((call.id, call.name, &call.arguments["b"][0]), ("call_1|fc_2", "quiz", &json!(1)));
    let usage = answer.usage().unwrap();
    assert_eq!((usage.input, usage.cache_write_1h, usage.reasoning, usage.total_tokens), (10, Some(1), Some(0), 19));
    assert_eq!(serde_json::to_string(&usage).unwrap(), answer.get("usage").to_string());

    assert_eq!(messages[5].texts().collect::<Vec<_>>(), ["The oldest sessions hold a text here"]);
    assert_eq!((messages[5].stop_reason(), messages[5].usage(), messages[5].error()), (None, None, None));
    assert_eq!((messages[6].error(), messages[6].usage()), (Some("429 rate limited"), None));
    assert_eq!(messages[7].answered_call(), ("call_1", "quiz"));
    assert!(messages[10].parts().all(|part| matches!(part, Part::Other(_))));
    assert_eq!(messages.iter().map(Message::timestamp).filter(Option::is_none).count(), 4);
}

#[test]
fn makes_messages_as_the_web_app_makes_them() {
    let model: Model = serde_json::from_value(json!({ "id": "m", "provider": "p", "api": "a" })).unwrap();
    for (message, expected) in [
        (
            Message::typed("Hi", 5),
            r#"{"role":"user","content":[{"type":"text","text":"Hi"}],"keatingTextOnlyComposer":true,"timestamp":5}"#,
        ),
        (
            Message::answer(&model, 5),
            r#"{"role":"assistant","content":[],"api":"a","provider":"p","model":"m","usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"pending","timestamp":5}"#,
        ),
    ] {
        assert_eq!(serde_json::to_string(&message).unwrap(), expected);
    }
    for saved in &SAVED[..4] {
        let message = read(saved);
        let copy = Message::sent(message.parts(), 1);
        assert!(copy.parts().eq(message.parts()), "{saved}");
    }

    let mut old = read(r#"{"role":"assistant","content":"One text"}"#);
    old.content_mut().push(Part::Text("and another").into());
    assert_eq!(old.texts().collect::<Vec<_>>(), ["One text", "and another"]);
}

#[test]
fn rules_of_models() {
    let level = |name: Value| serde_json::from_value(name).unwrap();
    hold("models", |call, args, _| match call {
        "calculateCost" => gives(args.get::<Model>(0).cost_of(&Usage::from(&args.get::<Value>(1)))),
        "getSupportedThinkingLevels" => gives(args.get::<Model>(0).thinking_levels()),
        "clampThinkingLevel" => gives(args.get::<Model>(0).nearest_thinking_level(level(args.get(1)))),
        _ => panic!("{call} is not written in Rust"),
    });
}
