//! A learner takes everything along, asks for help, and looks closer at a lesson.

use std::{collections::VecDeque, path::PathBuf};

use gpui::{Window, px, size, test::TestQueryExt as _};
use keating_frame::{
    ActiveKeating as _, Place, Screen, Shell,
    files::Chosen,
    stage::{Script, Theatre},
};
use keating_kit::{Choices, Scheme, TextScale, studio::Stage};
use keating_screen_settings::SCREEN;
use serde_json::{Value, json};

static SCREENS: [Screen; 2] = [keating_screen_lesson::SCREEN, SCREEN];

fn has(window: &Window, label: &str) -> bool {
    !window.find_all_by_label(label).is_empty()
}

fn starts(window: &Window, start: &str) -> bool {
    window.elements().into_iter().any(|element| element.label().is_some_and(|label| label.starts_with(start)))
}

fn open(address: &str, width: f32, height: f32) -> (Theatre, Stage<Shell>) {
    let mut theatre = Theatre::new(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("settings", address.to_owned()), size(px(width), px(height)));
    (theatre, stage)
}

/// What the learner chooses in the system's window for files.
fn choose(theatre: &mut Theatre, stage: &Stage<Shell>, file: Option<PathBuf>) {
    theatre.studio.act(stage, |_, cx| cx.set_global(Chosen(VecDeque::from([file]))));
}

/// A file as the web app writes it, with a lesson in which the tutor thought and used a tool.
fn of_the_web_app() -> Value {
    let answer = |content: Value, reason: &str| {
        json!({
            "role": "assistant", "content": content, "api": "anthropic-messages", "provider": "anthropic",
            "model": "claude-sonnet-4-5", "stopReason": reason, "timestamp": 1_790_000_000_000_i64,
            "usage": { "input": 1, "output": 1, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 2,
                "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 } },
        })
    };
    let messages = json!([
        { "role": "user", "content": "Why do tides come twice a day?", "timestamp": 1_790_000_000_000_i64 },
        answer(json!([
            { "type": "thinking", "thinking": "They may think of one bulge only." },
            { "type": "toolCall", "id": "call-1", "name": "web_search", "arguments": { "query": "tidal bulge" } },
        ]), "toolUse"),
        { "role": "toolResult", "toolCallId": "call-1", "toolName": "web_search", "isError": false,
          "content": [{ "type": "text", "text": "Two bulges, on opposite sides." }],
          "timestamp": 1_790_000_000_000_i64 },
        answer(json!([{ "type": "text", "text": "There are two bulges." }]), "stop"),
    ]);
    let at = "2026-12-01T10:00:00.000Z";
    json!({
        "schemaVersion": 1, "kind": "keating-portable-data", "generatedAt": at,
        "sessions": [{
            "data": {
                "id": "tides", "title": "Tides", "model": null, "thinkingLevel": "medium", "messages": messages,
                "createdAt": at, "lastModified": at,
            },
            "metadata": { "id": "tides", "title": "Tides", "createdAt": at, "lastModified": at },
        }],
        "storage": { "goals": [], "learnerState": { "profileBeliefs": [{
            "id": "b", "category": "interest", "value": "Sailing", "source": "explicit", "confidence": 1,
            "evidence": "I sail", "createdAt": 1, "updatedAt": 1,
        }] } },
    })
}

#[test]
fn a_file_goes_from_one_app_to_the_other() {
    let files = tempfile::tempdir().unwrap();
    let web = files.path().join("from-the-web.json");
    std::fs::write(&web, of_the_web_app().to_string()).unwrap();
    let (mut theatre, stage) = open("data.your-data", 1200.0, 900.0);

    // Nothing happens when the learner thinks better of it.
    choose(&mut theatre, &stage, None);
    theatre.studio.click(&stage, "Import");
    choose(&mut theatre, &stage, Some(web));
    theatre.studio.click(&stage, "Import");
    theatre.until(&stage, "the import", |window, _| has(window, "Added 1 conversation and 1 record of your work."));
    theatre.studio.photograph_both(&stage, "settings-data");

    let here = files.path().join("from-here.json");
    choose(&mut theatre, &stage, Some(here.clone()));
    theatre.studio.click(&stage, "Export");
    theatre.until(&stage, "the export", |window, _| starts(window, "Saved 1 conversation"));
    let written: Value = serde_json::from_str(&std::fs::read_to_string(&here).unwrap()).unwrap();
    assert_eq!(written["sessions"][0]["data"]["messages"].as_array().unwrap().len(), 4);

    // Another computer takes it, and once is enough.
    let (mut other, there) = open("data.your-data", 1200.0, 900.0);
    for told in ["Added 1 conversation and 1 record of your work.", "Everything in this file was here already."] {
        choose(&mut other, &there, Some(here.clone()));
        other.studio.click(&there, "Import");
        other.until(&there, told, |window, _| has(window, told));
    }
    let other_file = files.path().join("something.json");
    std::fs::write(&other_file, "{}").unwrap();
    choose(&mut other, &there, Some(other_file));
    other.studio.click(&there, "Import");
    other.until(&there, "a refusal", |window, _| starts(window, "Keating cannot read this file."));
}

#[test]
fn a_learner_looks_closer_at_a_lesson() {
    let files = tempfile::tempdir().unwrap();
    let web = files.path().join("lesson.json");
    std::fs::write(&web, of_the_web_app().to_string()).unwrap();
    let (mut theatre, settings) = open("data.developer", 1200.0, 700.0);
    let store = theatre.studio.act(&settings, |_, cx| cx.keating().store.clone());
    theatre.run(store.bring_in(&web, &[])).unwrap();
    let place = Place::new(keating_screen_lesson::SCREEN.path, "tides");
    let lesson = theatre.open(place, size(px(900.0), px(800.0)));
    theatre.until(&lesson, "the lesson", |window, _| has(window, "What Keating considered"));
    assert!(!theatre.studio.has(&lesson, "Asked"));

    // Each switch counts at once, in the window beside it.
    theatre.studio.click(&settings, "Show tool details");
    theatre.studio.click(&settings, "Auto-open reasoning");
    theatre.studio.photograph(&settings, "settings-developer");
    theatre.studio.photograph(&lesson, "settings-lesson-in-detail");
    assert!(theatre.studio.has(&lesson, "Two bulges, on opposite sides."));
    theatre.studio.click(&settings, "Show reasoning");
    assert!(!theatre.studio.has(&lesson, "What Keating considered"));
    assert!(!theatre.studio.has(&settings, "Auto-open reasoning"));
}

#[test]
fn a_report_tells_what_went_wrong_and_no_secret() {
    keating_core::note!("the server refused, api_key=very-secret and Bearer abcdefgh");
    let (mut theatre, stage) = open("data.health", 1200.0, 1100.0);
    theatre.until(&stage, "who is connected", |window, _| has(window, "Connect a provider"));
    theatre.studio.click(&stage, "Copy report");
    let copied = theatre.studio.act(&stage, |_, cx| cx.read_from_clipboard().unwrap().text().unwrap());
    let report: Value = serde_json::from_str(&copied).unwrap();
    assert_eq!(report["runtime"]["appVersion"], keating_core::about::version());
    let told = "the server refused, api_key=[redacted] and Bearer [redacted]";
    assert!(report["entries"].as_array().unwrap().iter().any(|entry| entry["message"] == told), "{copied}");
    assert!(!copied.contains("secret"));
    theatre.studio.photograph_both(&stage, "settings-health");

    theatre.studio.click(&stage, "Write to Keating");
    assert!(theatre.visited.borrow()[0].starts_with("mailto:support@keating.help?"));
    let file = theatre.folder().join("report.json");
    choose(&mut theatre, &stage, Some(file.clone()));
    theatre.studio.click(&stage, "Save report");
    theatre.until(&stage, "the file", |window, _| has(window, "The report is saved. Nothing was sent."));
    assert!(std::fs::read_to_string(file).unwrap().contains("[redacted]"));
}

#[test]
fn a_learner_reads_what_leaves_the_computer() {
    let (mut theatre, stage) = open("data", 1200.0, 1000.0);
    theatre.studio.photograph_both(&stage, "settings-privacy");
    theatre.studio.click(&stage, "Privacy policy");
    assert_eq!(*theatre.visited.borrow(), ["https://keating.help/privacy"]);

    let mut narrow = |address: &str, name: &str| {
        let stage = theatre.open(Place::new("settings", address.to_owned()), size(px(760.0), px(1200.0)));
        theatre.studio.photograph(&stage, &format!("settings-{name}-narrow"));
        let choices = Choices { scheme: Scheme::Dark, text_scale: TextScale::Larger, ..Choices::default() };
        theatre.studio.choose(&stage, choices);
        theatre.studio.photograph(&stage, &format!("settings-{name}-larger"));
        theatre.studio.choose(&stage, Choices::default());
    };
    narrow("data.privacy", "privacy");
    narrow("data.health", "health");
}
