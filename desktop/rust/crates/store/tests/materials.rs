//! What a lesson left for the learner, as the list beside the chat shows it.

use std::{collections::BTreeMap, sync::Arc};

use keating_cases::{gives, hold};
use keating_contracts::{
    activity::{Deed, Work},
    document::Document,
    learning::materials::{Content, Group, Material, Standing},
    message::Message,
    model::{Model, ThinkingLevel},
    session::Session,
    text::compare_names,
    time,
};
use keating_store::fake::Memory;
use serde_json::{Value, json};

const NOW: i64 = 1_787_616_000_000;

fn session(id: &str, messages: Vec<Message>) -> Session {
    let model = Model::new(Default::default());
    let mut session = Session::new(id, &time::format(NOW).unwrap(), &model, ThinkingLevel::default());
    session.update(messages, &model, ThinkingLevel::default(), &time::format(NOW).unwrap());
    session
}

/// The list of a lesson that the Electron app left.
async fn materials(lesson: &Value, now: i64) -> Vec<Material> {
    let folder = tempfile::tempdir().unwrap();
    let memory = Arc::new(Memory::default());
    memory.set_time(now);
    let put = |store: &str, records: &Value| {
        for record in records.as_array().into_iter().flatten() {
            memory.set(&format!("keating-db/{store}"), record["id"].as_str().unwrap(), record.clone());
        }
    };
    put("openui-presentations", &lesson["shown"]);
    lesson["saved"].as_object().unwrap().iter().for_each(|(store, records)| put(store, records));
    for (name, value) in lesson["tasks"].as_object().unwrap() {
        memory.set("keating-submissions/tasks", name, json!({ "id": name, "value": value, "changedAt": 1 }));
    }
    let store = memory.store(folder.path());
    store.ready().await.unwrap();
    let id = lesson["session"].as_str().unwrap();
    let messages: Vec<_> = serde_json::from_value(lesson["messages"].clone()).unwrap();
    if !messages.is_empty() {
        store.sessions().save(session(id, messages)).await.unwrap();
    }
    let texts: BTreeMap<String, String> = serde_json::from_value(lesson["texts"].clone()).unwrap();
    store.activities().set_all(texts).await.unwrap();
    store.materials(id, |wall| wall).await.unwrap()
}

/// `Fri 4 Sept`
fn day(at: i64) -> String {
    let date = time::format(at).unwrap();
    let day = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][(at / 86_400_000 % 7) as usize];
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
    format!("{day} {} {}", date[8..10].trim_start_matches('0'), months[date[5..7].parse::<usize>().unwrap() - 1])
}

/// As the web app gives it.
fn shown(material: &Material) -> Value {
    let status = material.standing.as_ref().map(|standing| match standing {
        Standing::Overdue => "Overdue".to_owned(),
        Standing::Due(at) => format!("Due {}", day(*at)),
        Standing::Said(words) => words.clone(),
    });
    let mut shown = json!({
        "key": material.key,
        "group": format!("{:?}", material.group).to_lowercase(),
        "label": material.label,
        "title": material.title,
        "at": material.at,
        "status": status,
    });
    match &material.content {
        Content::Missing => {}
        Content::Saved(saved) => {
            shown["saved"] = json!([material.key.split(':').nth(1), saved.record]);
        }
        Content::Part { work, node } => {
            let nodes = work.document.json()["nodes"].as_array().unwrap();
            shown["document"] = work.document.id.as_str().into();
            shown["node"] = nodes.iter().find(|known| known["id"] == node.as_str()).unwrap().clone();
            if !matches!(material.group, Group::Plan | Group::Maps) {
                shown["deeds"] = work.receipts().iter().filter(|deed| deed.action.node_id == *node).count().into();
            }
        }
    }
    shown
}

#[test]
fn the_list_of_a_lesson_is_that_of_the_web_app() {
    let runtime = tokio::runtime::Runtime::new().unwrap();
    hold("materials", |call, args, _| match call {
        "materials" => {
            gives(runtime.block_on(materials(&args.get(0), args.get(1))).iter().map(shown).collect::<Vec<_>>())
        }
        "inOrder" => {
            let mut names: Vec<String> = args.get(0);
            names.sort_by(|left, right| compare_names(left, right));
            gives(names)
        }
        _ => panic!("{call} is not written in Rust"),
    });
}

#[tokio::test]
async fn what_a_learner_saves_is_there_at_once_and_can_be_kept_as_a_file() {
    let folder = tempfile::tempdir().unwrap();
    let store = keating_store::fake::open(folder.path());
    store.ready().await.unwrap();
    let at = time::format(NOW).unwrap();
    let document = Arc::new(Document::read(json!({
        "schemaVersion": 1, "id": "home", "revision": 0, "lifecycle": "ready", "supportedSurfaces": ["desktop"],
        "title": "Tides", "createdAt": at, "updatedAt": at, "nodes": [
            { "type": "artifact", "id": "moon", "resource": { "id": "r", "title": "The moon & the sea", "format": "markdown", "content": "It pulls." } },
            { "type": "notes", "id": "mine", "title": "My notes", "value": "" },
        ],
    }))
    .unwrap());
    let changes = store.learning().changes();
    store.learning().present(&document, "s1").await.unwrap();
    assert!(changes.has_changed().unwrap());

    // The text itself is not listed until it is saved.
    let titles = |all: &[Material]| all.iter().map(|material| material.title.clone()).collect::<Vec<_>>();
    assert_eq!(titles(&store.materials("s1", |wall| wall).await.unwrap()), ["My notes"]);
    let work = Work::new(document.clone()).after("moon", &Deed::SaveArtifact, &at, None).unwrap();
    store.learning().take(&document, &work.receipts()[0], Some(&work), Some("s1")).await.unwrap();
    let all = store.materials("s1", |wall| wall).await.unwrap();
    assert_eq!(titles(&all), ["My notes", "Tides"]);
    let Content::Saved(saved) = &all[1].content else { panic!("{:?}", all[1]) };
    assert_eq!(saved.text(), "# Tides\n\n## The moon & the sea\n\nIt pulls.\n\n## My notes\n\n");
    let file = saved.file();
    assert_eq!((&*file.name, file.content.as_str()), ("keating-plan-tides.md", saved.text()));
    assert!(store.materials("s2", |wall| wall).await.unwrap().is_empty());
}
