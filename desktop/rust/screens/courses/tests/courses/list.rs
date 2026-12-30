//! All courses, and a new one by hand or with Keating.

use keating_frame::{files::Chosen, stage::Line};
use keating_kit::{Choices, Scheme, TextScale};

use super::*;

#[test]
fn a_learner_without_courses_puts_one_together() {
    let mut theatre = theatre();
    theatre.memory.set(
        "keating-db/lesson-plans",
        "plan-1",
        json!({ "id": "plan-1", "topic": "Tides", "sessionId": "s", "createdAt": NOW, "updatedAt": NOW,
            "content": "# Tides\n\n## The Moon\nIt pulls.\n\n## The Sun\nIt pulls too.\n\n## Coasts\nThey shape it." }),
    );
    theatre.memory.set(
        "keating-db/decks",
        "sea",
        json!({ "id": "sea", "topic": "Sea", "slug": "sea", "title": "Sea words", "createdAt": NOW, "updatedAt": NOW,
            "cards": [{ "id": "ebb", "front": "Ebb", "back": "Water going out", "createdAt": NOW, "updatedAt": NOW,
                "srs": { "ease": 2.5, "intervalDays": 0, "reps": 0, "lapses": 0, "dueAt": NOW, "lastReviewedAt": 0,
                    "lastRating": null } }] }),
    );
    let stage = theatre.open(Place::at("courses"), wide());
    sees(&mut theatre, &stage, "Bring your first big question.");
    theatre.studio.photograph_both(&stage, "courses-01-empty");
    theatre.studio.click(&stage, "Or assemble manually");
    sees(&mut theatre, &stage, "Tides");
    sees(&mut theatre, &stage, "Blank start");
    // The field for the title has the keyboard, and what stands there goes when they type.
    theatre.studio.write(&stage, "Tides for sailors");
    theatre.studio.click(&stage, "Tides");
    sees(&mut theatre, &stage, "Assembled start. 3 plan sections, 0 artifacts, and 0 cards selected.");
    theatre.studio.click(&stage, "The Sun");
    theatre.studio.click(&stage, "Sea words");
    sees(&mut theatre, &stage, "Assembled start. 2 plan sections, 0 artifacts, and 1 card selected.");

    // A file from Anki, or one with a card in each line.
    let file = theatre.folder().join("coast.tsv");
    std::fs::write(&file, "Neap\tThe small range\nSpring\tThe large range\n").unwrap();
    theatre.studio.act(&stage, |_, cx| cx.set_global(Chosen([Some(file)].into())));
    theatre.studio.click(&stage, "Import Anki file");
    sees(&mut theatre, &stage, "2 cards ready from coast.tsv.");
    theatre.studio.photograph_both(&stage, "courses-02-assembler");

    // What was chosen is still there after a look at another screen.
    theatre.studio.act(&stage, |window, cx| keating_frame::go(Place::at("review"), window, cx));
    sees(&mut theatre, &stage, "Coming up");
    theatre.studio.act(&stage, |window, cx| keating_frame::go(Place::at("courses"), window, cx));
    sees(&mut theatre, &stage, "Assembled start. 2 plan sections, 0 artifacts, and 3 cards selected.");
    assert!(has_value(&mut theatre, &stage, "Tides for sailors"));
    theatre.studio.click(&stage, "Create assembled course");
    let folder = theatre.folder().join("nitro/courses/course");
    theatre.until(&stage, "the course on the disk", |_, _| only_file(&folder).is_some());
    let id = only_file(&folder).unwrap();
    let course = saved(&theatre, &id);
    assert_eq!(course["title"], "Tides for sailors");
    let titles = |list: &Value| -> Vec<String> {
        list.as_array().unwrap().iter().map(|entry| entry["title"].as_str().unwrap().to_owned()).collect()
    };
    assert_eq!(titles(&course["modules"]), ["The Moon", "Coasts"]);
    assert_eq!(course["cards"].as_array().unwrap().len(), 3);
    // The cards of the file come back in the rounds of cards too, with the name of their deck as a tag.
    let kept =
        theatre.memory.changes().into_iter().filter(|change| change.starts_with("put keating-db/decks ")).count();
    assert_eq!(kept, 1);
}

fn only_file(folder: &std::path::Path) -> Option<String> {
    std::fs::read_dir(folder).ok()?.next()?.ok()?.file_name().into_string().ok()
}

#[test]
fn finding_a_course_and_going_on() {
    let mut theatre = theatre();
    make(&mut theatre, tides());
    let blank = |title: &str| New { title: title.to_owned(), ..New::default() };
    theatre.memory.set_time(NOW + DAY);
    make(&mut theatre, blank("Bread"));
    let stage = theatre.open(Place::at("courses"), wide());
    sees(&mut theatre, &stage, "How tides work. Owner. 1 person.");
    let label = label_on(&mut theatre, &stage, "How tides work");
    assert!(
        label.contains("0 of 3 lessons") && label.ends_with("Continue · Lesson 1 · Two high waters a day"),
        "{label}"
    );
    theatre.studio.photograph_both(&stage, "courses-03-list");

    theatre.studio.click(&stage, "Learning");
    sees(&mut theatre, &stage, "No courses match this filter.");
    theatre.studio.click(&stage, "All");
    theatre.studio.click(&stage, "Find a course");
    theatre.studio.write(&stage, "MOON");
    theatre.until(&stage, "only the course about tides", |window, _| !starts(window, "Bread"));
    assert!(starts_on(&mut theatre, &stage, "How tides work"));

    // Narrow, dark, and with larger letters.
    let small = theatre.open(Place::at("courses"), narrow());
    sees(&mut theatre, &small, "How tides work");
    theatre.studio.photograph(&small, "courses-04-list-narrow");
    theatre.studio.choose(&small, Choices { text_scale: TextScale::Large, scheme: Scheme::Dark, ..Choices::default() });
    theatre.studio.photograph(&small, "courses-05-list-large");
    theatre.studio.choose(&small, Choices::default());

    // What was typed is still there, and the keyboard is enough to go on.
    assert!(has_value(&mut theatre, &small, "MOON"));
    tab_to(&mut theatre, &small, "How tides work");
    theatre.studio.press(&small, "enter");
    sees(&mut theatre, &small, "Module 1 · Lesson 1 of 3");
}

#[test]
fn planning_a_course_with_keating() {
    let mut theatre = Theatre::new(
        Play(vec![
            Line::Say("Who is it for, and how much time do they have?"),
            Line::Then(|step| {
                assert!(step.system.contains("## Course collaboration"), "{}", step.system);
                let tools: Vec<_> = step.tools.iter().map(|tool| tool.name.as_str()).collect();
                for name in ["course_list", "course_inspect", "course_create", "course_update", "course_sources"] {
                    assert!(tools.contains(&name), "{tools:?}");
                }
                Line::Use(
                    "course_create",
                    json!({ "title": "Bread at home", "description": "For beginners.", "outcomes": ["Bake a loaf"],
                        "modules": [{ "title": "Dough", "lessons": [{ "title": "Flour and water", "estimated_minutes": 20,
                            "exercise_prompt": "Why does dough rest?", "exercise_rubric": ["Names gluten"] }] }] }),
                )
            }),
            Line::Say("It is there. Shall we fill the first lesson?"),
        ]),
        &SCREENS,
    );
    theatre.memory.set_time(NOW);
    theatre.connect();
    let stage = theatre.open(Place::at("courses"), wide());
    sees(&mut theatre, &stage, "Bring your first big question.");
    theatre.studio.click(&stage, "Plan with Keating");
    sees(&mut theatre, &stage, "What would you love to understand?");
    theatre.studio.photograph_both(&stage, "courses-06-planning");
    let starter = label_on(&mut theatre, &stage, "Plan: Help me design a course.");
    theatre.studio.click(&stage, &starter);
    theatre.until(&stage, "the first question", |_, cx| {
        keating_frame::stage::last_answer(cx).starts_with("Who is it for")
    });
    theatre.studio.click(&stage, "Message Keating");
    theatre.studio.write(&stage, "Friends of mine. One evening a week.");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "“Bread at home” is among your courses now.");
    theatre.until(&stage, "the last answer", |_, cx| keating_frame::stage::last_answer(cx).starts_with("It is there"));
    theatre.studio.photograph_both(&stage, "courses-07-planned");
    let id = only_file(&theatre.folder().join("nitro/courses/course")).unwrap();
    let course = saved(&theatre, &id);
    let lesson = &course["modules"][0]["lessons"][0];
    assert_eq!((&lesson["title"], &lesson["estimatedMinutes"]), (&json!("Flour and water"), &json!(20)));
    assert_eq!(lesson["exercise"]["rubric"], json!(["Names gluten"]));
}
