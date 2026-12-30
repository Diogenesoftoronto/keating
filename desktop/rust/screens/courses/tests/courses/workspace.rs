//! Working in a course: lessons, sources, quizzes, notes, work to hand in, and Keating beside it.

use gpui::test::TestEventExt as _;
use keating_kit::{Choices, Scheme, TextScale};

use super::*;

/// The course about tides, with something of everything.
fn rich() -> New {
    let mut new = tides();
    let quiz = json!({
        "topic": "Two high waters", "slug": "two-high-waters", "generatedAt": "2026-08-20T10:00:00.000Z", "totalPoints": 2,
        "questions": [
            { "id": "q1", "type": "multiple_choice", "level": "comprehension", "question": "How many bulges are there?",
                "options": ["One", "Two"], "correctAnswer": "Two", "explanation": "One on each side." },
            { "id": "q2", "type": "short_answer", "level": "application", "question": "Why is there one on the far side?",
                "correctAnswer": "The far side is pulled less.", "explanation": "The pull falls with the distance." },
        ],
    });
    new.artifacts = serde_json::from_value(json!([
        { "id": "artifact_quiz", "kind": "quiz", "format": "quiz", "title": "Two high waters: a quiz", "lessonId": "lesson_two",
            "description": "Two questions after the reading.", "content": quiz.to_string() },
        { "id": "artifact_map", "kind": "lesson-map", "format": "mermaid", "title": "What pulls what",
            "content": "graph TD\n  Moon --> Water\n  Sun --> Water\n  Water --> Tide" },
        { "id": "artifact_page", "kind": "document", "format": "text", "title": "A saying", "content": "Time and tide wait." },
    ]))
    .expect("they are artifacts");
    new
}

/// Puts a small picture and a text of the learner into the first lesson.
fn with_files(theatre: &mut Theatre, view: &View) {
    let courses = store(theatre).courses().clone();
    let picture = theatre.folder().join("shore.png");
    image::RgbImage::from_fn(320, 160, |x, y| image::Rgb([90, (y / 2 + 90) as u8, (x / 3 + 100) as u8]))
        .save(&picture)
        .unwrap();
    let text = theatre.folder().join("log.md");
    std::fs::write(&text, "# Log\n\nHigh water at **07:12**.").unwrap();
    let (id, lesson) = (view.course.id.clone(), Some("lesson_two".to_owned()));
    let view = theatre.run(courses.add_file(&id, view.course.revision, &picture, lesson.clone())).expect("a picture");
    theatre.run(courses.add_file(&id, view.course.revision, &text, lesson)).expect("a text");
}

#[test]
fn a_lesson_is_read_answered_and_done() {
    let mut theatre = theatre();
    let view = make(&mut theatre, rich());
    with_files(&mut theatre, &view);
    let id = view.course.id.clone();
    let stage = theatre.open(Place::new("courses", id.clone()), wide());
    // Nobody named a lesson, so the first one that is not done is there.
    sees(&mut theatre, &stage, "Module 1 · Lesson 1 of 3");
    sees(&mut theatre, &stage, "A week of tides");
    sees(&mut theatre, &stage, "Quiz progress");
    theatre.studio.photograph_both(&stage, "courses-10-lesson");

    // The document opens beside the lesson.
    let log = label_on(&mut theatre, &stage, "log.md, ");
    click(&mut theatre, &stage, &log);
    sees(&mut theatre, &stage, "Save a copy");
    theatre.studio.photograph_both(&stage, "courses-11-source");
    click(&mut theatre, &stage, "Close");

    // The learner writes an answer, and goes away before saving it. It is still there.
    click(&mut theatre, &stage, "Exercise answer");
    theatre.studio.write(&stage, "The far side is pulled less.");
    click(&mut theatre, &stage, "Next lesson");
    sees(&mut theatre, &stage, "Module 1 · Lesson 2 of 3");
    sees(&mut theatre, &stage, "Recall · 1 card");
    theatre.studio.press(&stage, "alt-up");
    sees(&mut theatre, &stage, "Module 1 · Lesson 1 of 3");
    assert!(has_value(&mut theatre, &stage, "The far side is pulled less."));
    assert_eq!(saved(&theatre, &id)["submissions"], json!([]));

    click(&mut theatre, &stage, "Save work");
    theatre.until(&stage, "the answer is saved", |window, _| starts(window, "What a good answer has"));
    assert_eq!(saved(&theatre, &id)["submissions"][0]["answer"], "The far side is pulled less.");
    click(&mut theatre, &stage, "Mark complete");
    sees(&mut theatre, &stage, "Lesson complete");
    sees(&mut theatre, &stage, "1 of 3 lessons complete");
    let course = saved(&theatre, &id);
    assert_eq!(course["members"][0]["progress"]["completedLessonIds"], json!(["lesson_two"]));
}

#[test]
fn what_was_not_saved_is_there_on_the_next_day() {
    let mut theatre = theatre();
    let id = make(&mut theatre, tides()).course.id;
    let stage = theatre.open(Place::new("courses", format!("{id}/read/lesson_day")), wide());
    sees(&mut theatre, &stage, "Module 1 · Lesson 2 of 3");
    click(&mut theatre, &stage, "Notes on this lesson");
    theatre.studio.write(&stage, "Ask the harbour master");
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    theatre.memory.set_time(NOW + DAY);
    // The learner comes back to the lesson where they were, with what they wrote.
    let stage = theatre.open(Place::new("courses", id.clone()), wide());
    sees(&mut theatre, &stage, "Module 1 · Lesson 2 of 3");
    theatre.until(&stage, "the notes", |window, _| {
        window.elements().iter().any(|element| element.value().is_some_and(|value| value.contains("harbour master")))
    });
    click(&mut theatre, &stage, "Save notes");
    let folder = theatre.folder().join("nitro/courses/course").join(&id);
    theatre.until(&stage, "the notes in the course", |_, _| {
        std::fs::read_to_string(&folder).is_ok_and(|course| course.contains("harbour master"))
    });
    let note = &saved(&theatre, &id)["sharedNotes"][0];
    assert_eq!((&note["title"], &note["version"]), (&json!("Why the day is late notes"), &json!(1)));
}

#[test]
fn a_quiz_in_a_course_keeps_what_the_learner_did() {
    let mut theatre = theatre();
    let id = make(&mut theatre, rich()).course.id;
    let stage = theatre.open(Place::new("courses", id.clone()), wide());
    sees(&mut theatre, &stage, "Quiz progress");
    click(&mut theatre, &stage, "Two");
    click(&mut theatre, &stage, "Check");
    sees(&mut theatre, &stage, "Correct.");
    theatre.studio.photograph_both(&stage, "courses-12-quiz");
    click(&mut theatre, &stage, "Next");
    click(&mut theatre, &stage, "Skip");
    click(&mut theatre, &stage, "Submit quiz");
    sees(&mut theatre, &stage, "1 of 2 scored");
    // It is still there when the learner comes back.
    let mut theatre = theatre.restart(Script(Vec::new()), &SCREENS);
    let stage = theatre.open(Place::new("courses", id), wide());
    sees(&mut theatre, &stage, "1 of 2 scored");
}

#[test]
fn work_is_handed_in_and_the_shelf_opens() {
    let mut theatre = theatre();
    let id = make(&mut theatre, rich()).course.id;
    let stage = theatre.open(Place::new("courses", id.clone()), wide());
    sees(&mut theatre, &stage, "To hand in");
    click(&mut theatre, &stage, "A week of tides");
    sees(&mut theatre, &stage, "Course assignment");
    click(&mut theatre, &stage, "Your work for A week of tides");
    theatre.studio.write(&stage, "Monday: 07:12 and 19:40");
    click(&mut theatre, &stage, "Save draft");
    sees(&mut theatre, &stage, "Course assignment · draft");
    click(&mut theatre, &stage, "Submit");
    sees(&mut theatre, &stage, "Course assignment · submitted");
    let work = saved(&theatre, &id)["assignmentSubmissions"][0].clone();
    assert_eq!((&work["status"], &work["version"]), (&json!("submitted"), &json!(2)));
    assert!(!starts_on(&mut theatre, &stage, "To hand in"));
    click(&mut theatre, &stage, "Course artifact shelf · 2");
    sees(&mut theatre, &stage, "What pulls what");
    sees(&mut theatre, &stage, "Time and tide wait.");
    theatre.studio.photograph_both(&stage, "courses-13-shelf");
}

#[test]
fn finding_something_and_asking_keating_beside_the_course() {
    let mut theatre = Theatre::new(
        Play(vec![
            keating_frame::stage::Line::Use(
                "course_update",
                json!({
                    "action": "upsert_lesson", "module_id": "module_table", "title": "Reading a tide table",
                }),
            ),
            keating_frame::stage::Line::Say("There is a third module lesson now."),
        ]),
        &SCREENS,
    );
    theatre.memory.set_time(NOW);
    theatre.connect();
    let id = make(&mut theatre, tides()).course.id;
    let stage = theatre.open(Place::new("courses", id.clone()), wide());
    sees(&mut theatre, &stage, "Module 1 · Lesson 1 of 3");
    theatre.studio.press(&stage, "ctrl-k");
    sees(&mut theatre, &stage, "Jump to a lesson");
    theatre.studio.write(&stage, "neaps");
    sees(&mut theatre, &stage, "1 result");
    sees(&mut theatre, &stage, "Springs and neaps, Lesson");
    theatre.studio.photograph_both(&stage, "courses-14-palette");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Module 2 · Lesson 3 of 3");

    click(&mut theatre, &stage, "Work on this course with Keating");
    sees(&mut theatre, &stage, "Message Keating");
    click(&mut theatre, &stage, "Message Keating");
    theatre.studio.write(&stage, "Add a lesson about tables");
    theatre.studio.press(&stage, "enter");
    sees(&mut theatre, &stage, "Lesson 4: Reading a tide table");
    theatre.until(&stage, "the answer", |_, cx| {
        keating_frame::stage::last_answer(cx) == "There is a third module lesson now."
    });
    theatre.studio.photograph_both(&stage, "courses-15-keating");
    // What Keating did can be taken back.
    sees(&mut theatre, &stage, "Undo: ");
    let undo = label_on(&mut theatre, &stage, "Undo: ");
    click(&mut theatre, &stage, &undo);
    theatre.until(&stage, "the lesson is gone", |window, _| !starts(window, "Lesson 4:"));
}

#[test]
fn a_course_fits_into_a_narrow_window_and_large_text() {
    let mut theatre = theatre();
    let view = make(&mut theatre, rich());
    with_files(&mut theatre, &view);
    let stage = theatre.open(Place::new("courses", view.course.id.clone()), narrow());
    sees(&mut theatre, &stage, "Quiz progress");
    theatre.studio.photograph(&stage, "courses-16-narrow");
    click(&mut theatre, &stage, "Progress");
    sees(&mut theatre, &stage, "Recent activity");
    theatre.studio.photograph(&stage, "courses-17-narrow-progress");
    theatre.studio.press(&stage, "escape");
    click(&mut theatre, &stage, "Work on this course with Keating");
    sees(&mut theatre, &stage, "Back to the lesson");
    theatre.studio.photograph(&stage, "courses-18-narrow-keating");
    click(&mut theatre, &stage, "Back to the lesson");
    sees(&mut theatre, &stage, "Quiz progress");
    let choices = Choices { text_scale: TextScale::Large, scheme: Scheme::Light, ..Choices::default() };
    theatre.studio.choose(&stage, choices);
    theatre.studio.photograph(&stage, "courses-19-large-text");
}

#[test]
fn a_course_that_is_not_here_says_so() {
    let mut theatre = theatre();
    let stage = theatre.open(Place::new("courses", "course_that_is_gone"), wide());
    sees(&mut theatre, &stage, "This course is not on this computer.");
    theatre.studio.act(&stage, |window, cx| {
        let place = window.find_all_by_label("Back to courses").last().expect("a way back").bounds().center();
        window.pointer_move(place, None, cx);
        window.pointer_down(place, gpui::MouseButton::Left, cx);
        window.pointer_up(place, gpui::MouseButton::Left, cx);
    });
    sees(&mut theatre, &stage, "Bring your first big question.");
}

#[test]
fn an_editor_link_explains_why_the_course_opens_for_reading() {
    let mut theatre = theatre();
    let id = make(&mut theatre, tides()).course.id;
    let stage = theatre.open(Place::new("courses", format!("{id}/build/documents")), wide());
    sees(&mut theatre, &stage, "This app opens course editor links in the reading view.");
    sees(&mut theatre, &stage, "Module 1 · Lesson 1 of 3");
    click(&mut theatre, &stage, "Next lesson");
    sees(&mut theatre, &stage, "Module 1 · Lesson 2 of 3");
    assert!(!starts_on(&mut theatre, &stage, "This app opens course editor links in the reading view."));
}
