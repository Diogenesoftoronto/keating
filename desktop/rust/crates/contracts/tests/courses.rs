//! Holds courses to what the web app's server makes of the same changes.

use keating_cases::{gives, hold, tries};
use keating_contracts::{
    course::{
        Card, Course,
        assemble::{self, Choice, PlanSource},
        change::Operation,
        gather, search,
    },
    learning::cards::Deck,
};
use serde_json::{Map, Value, json};

fn operation(course: &str, revision: u64, id: &str, given: Value) -> Operation {
    let mut fields = Map::from_iter([
        ("id".to_owned(), id.into()),
        ("courseId".to_owned(), course.into()),
        ("baseRevision".to_owned(), revision.into()),
    ]);
    fields.extend(given.as_object().unwrap().clone());
    serde_json::from_value(Value::Object(fields)).unwrap()
}

#[test]
fn changes_to_a_course() {
    hold("courses", |call, args, _| match call {
        "change" => {
            let before = args.get::<Course>(0);
            let account = args.get::<String>(1);
            let operations = args.get::<Vec<Value>>(2).into_iter().enumerate();
            let after = operations.into_iter().try_fold(before.clone(), |course, (index, given)| {
                let change = operation(&course.id, course.revision, &format!("op_{}", index + 1), given).checked()?;
                course.changed(&account, change, &args.get::<String>(3))
            });
            let before = json!(before);
            tries(after.map(|after| {
                let after = json!(after).as_object().unwrap().clone();
                Value::Object(after.into_iter().filter(|(field, value)| before.get(field) != Some(value)).collect())
            }))
        }
        "fits" => {
            // What the web app refuses by its form does not even read here.
            let is_whole = |given: Value| {
                let mut fields = json!({ "id": "op_1", "courseId": "course_1", "baseRevision": 0 });
                fields.as_object_mut().unwrap().extend(given.as_object().unwrap().clone());
                serde_json::from_value::<Operation>(fields).is_ok_and(|operation| operation.checked().is_ok())
            };
            gives(is_whole(args.get(0)))
        }
        "view" => tries(args.get::<Course>(0).view(&args.get::<String>(1))),
        "assemble" => tries(assemble::assemble(&args.get::<Choice>(0))),
        "plan" => gives(assemble::from_plan(&args.get::<PlanSource>(0))),
        "savedPlan" => gives(gather::saved_plan(&args.get(0))),
        "savedWork" => {
            let saved = args.get::<Map<String, Value>>(0);
            let store = |name: &str| match name {
                "plans" => "lesson-plans",
                "maps" => "lesson-maps",
                "promptEvolutions" => "prompt-evolutions",
                name => gather::KINDS.into_iter().find(|kind| *kind == name).unwrap(),
            };
            let work = saved.iter().flat_map(|(name, records)| {
                let records = records.as_array().unwrap().iter();
                records.map(move |record| gather::saved_work(store(name), record).unwrap())
            });
            let mut work: Vec<_> = work.collect();
            work.sort_by_key(|entry| std::cmp::Reverse(entry.created_at));
            gives(work)
        }
        "safeId" => {
            let parts: Vec<_> = args
                .get::<Vec<Value>>(1)
                .iter()
                .map(|part| match part {
                    Value::String(text) => text.clone(),
                    part => part.to_string(),
                })
                .collect();
            let parts: Vec<_> = parts.iter().map(String::as_str).collect();
            gives(assemble::safe_id(&args.get::<String>(0), &parts))
        }
        "deckTag" => gives(assemble::deck_tag(&args.get::<String>(0))),
        "withDeckTags" => gives(assemble::with_deck_tags(args.get::<Vec<Deck>>(0))),
        "cards" => {
            let existing = args.get::<Vec<Value>>(1).into_iter().map(|card| Card {
                id: card["id"].as_str().unwrap_or_default().to_owned(),
                front: card["front"].as_str().unwrap().to_owned(),
                back: card["back"].as_str().unwrap().to_owned(),
                ..Card::empty()
            });
            let decks = args.get::<Vec<Deck>>(0);
            let lesson = args.get::<Option<String>>(2);
            let chosen = assemble::cards_from_decks(&decks, &existing.collect::<Vec<_>>(), lesson.as_deref());
            let mut answer = json!(chosen);
            answer["summary"] = chosen.summary(decks.len()).into();
            gives(answer)
        }
        "search" => gives(search::search(&args.get::<Course>(0), &args.get::<String>(1), &[], 25)),
        _ => panic!("{call} is not written in Rust"),
    });
}

#[test]
fn keeps_what_another_version_wrote() {
    let course = json!({
        "schemaVersion": 1, "id": "course_1", "title": "Tides", "ownerAccountId": "me", "createdAt": "2026-08-20T08:00:00.000Z",
        "updatedAt": "2026-08-20T08:00:00.000Z", "revision": 0, "settings": { "colour": "blue" }, "season": "spring",
        "modules": [{ "id": "m1", "title": "One", "lessons": [{ "id": "l1", "title": "First", "mood": 3 }] }],
        "members": [{ "accountId": "me", "displayName": "Me", "role": "owner", "joinedAt": "", "progress": { "lastActiveAt": "" } }],
    });
    let read: Course = serde_json::from_value(course).unwrap();
    let done = json!({ "type": "lesson.complete", "lessonId": "l1", "completed": true });
    let after = json!(read.changed("me", operation("course_1", 0, "op_1", done), "2026-08-21T08:00:00.000Z").unwrap());
    assert_eq!(after["season"], "spring");
    assert_eq!(after["settings"]["colour"], "blue");
    assert_eq!(after["modules"][0]["lessons"][0]["mood"], 3);
}
