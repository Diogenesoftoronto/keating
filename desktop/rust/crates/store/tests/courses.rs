//! Courses in the files of the local server: what is made here has to be what the web app reads.

use std::{fs, path::Path, sync::Arc};

use keating_contracts::course::{
    assemble::New,
    change::{Change, Patch},
};
use keating_store::{Store, fake::Memory};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const NOW: i64 = 1_787_616_000_000;

fn store(folder: &Path) -> Store {
    let memory = Arc::new(Memory::default());
    memory.set_time(NOW);
    memory.store(folder)
}

fn new(title: &str) -> New {
    let module = json!([{ "id": "m1", "title": "The moon", "lessons": [
        { "id": "l1", "title": "Pull" }, { "id": "l2", "title": "Two bulges" },
    ] }]);
    New { title: title.to_owned(), modules: serde_json::from_value(module).unwrap(), ..New::default() }
}

fn sha(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn json_at(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

/// A course as the server of the web app wrote it.
fn plant(folder: &Path, id: &str, owner: &str, more: Value) {
    let member = json!({
        "accountId": owner, "displayName": "Ada", "role": "owner", "teacherAccess": "full",
        "joinedAt": "2026-08-01T00:00:00.000Z",
        "progress": { "completedLessonIds": [], "lastActiveAt": "2026-08-01T00:00:00.000Z" },
    });
    let mut course = json!({
        "schemaVersion": 1, "id": id, "title": "Bridges", "ownerAccountId": owner, "revision": 0,
        "createdAt": "2026-08-01T00:00:00.000Z", "updatedAt": "2026-08-01T00:00:00.000Z", "members": [member],
        "settings": {},
    });
    course.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let courses = folder.join("nitro/courses");
    for part in ["course", "account"] {
        fs::create_dir_all(courses.join(part)).unwrap();
    }
    fs::write(courses.join("course").join(id), json!({ "course": course, "appliedOperationIds": [] }).to_string())
        .unwrap();
    let index = courses.join("account").join(sha(owner));
    let mut ids = if index.exists() { json_at(&index) } else { json!([]) };
    ids.as_array_mut().unwrap().push(id.into());
    fs::write(index, ids.to_string()).unwrap();
}

#[tokio::test]
async fn makes_a_course_that_the_server_finds() {
    let folder = tempfile::tempdir().unwrap();
    let store = store(folder.path());
    let courses = store.courses();
    assert_eq!(courses.list().await.unwrap().courses, []);
    let view = courses.create(new(" Tides "), "").await.unwrap();
    let id = view.course.id.clone();
    assert_eq!((view.course.title.as_str(), view.viewer.display_name.as_str()), ("Tides", "You"));
    // The names that the server's storage gives its files, and the account that it makes of the secret.
    let secret = store.keys().get("cookie:keating_course_account").await.unwrap().unwrap();
    let account = format!("local_{}", sha(&secret));
    let root = folder.path().join("nitro/courses");
    assert_eq!(json_at(&root.join("account").join(sha(&account))), json!([id]));
    let record = json_at(&root.join("course").join(&id));
    assert_eq!(record["course"]["ownerAccountId"], account.as_str());
    assert_eq!(record["course"]["createdAt"], "2026-08-25T00:00:00.000Z");
    let item = &courses.list().await.unwrap().courses[0];
    assert_eq!((item.lesson_count, item.next_lesson.as_ref().unwrap().title.as_str()), (2, "Pull"));
    // After a restart it is the same learner.
    let store = self::store(folder.path());
    let again = store.courses().create(new("Second"), "Ada").await.unwrap();
    assert_eq!(again.course.owner_account_id, account);
    assert_eq!(store.courses().list().await.unwrap().courses.len(), 2);
}

#[tokio::test]
async fn finds_the_courses_of_whoever_signed_in() {
    let folder = tempfile::tempdir().unwrap();
    plant(folder.path(), "course_a", "did:plc:ada", json!({}));
    let store = store(folder.path());
    let courses = store.courses();
    assert_eq!(courses.list().await.unwrap().courses[0].title, "Bridges");
    // A new one belongs to the same account, so that the web app shows both.
    let new = courses.create(new("Tides"), "Ada").await.unwrap();
    assert_eq!(new.course.owner_account_id, "did:plc:ada");
    assert_eq!(store.keys().get("cookie:keating_course_account").await.unwrap(), None);
    // A course of someone without a list here is not shown.
    let theirs = folder.path().join("nitro/courses/course/course_b");
    let text = fs::read_to_string(folder.path().join("nitro/courses/course/course_a")).unwrap();
    fs::write(&theirs, text.replace("did:plc:ada", "did:plc:bo").replace("course_a", "course_b")).unwrap();
    assert_eq!(courses.list().await.unwrap().courses.len(), 2);
    assert!(courses.open("course_b").await.is_err());
    assert_eq!(courses.open("course_c").await.unwrap(), None);
    assert_eq!(courses.open("../course_a").await.unwrap(), None);
}

#[tokio::test]
async fn never_touches_a_course_that_it_cannot_read() {
    let folder = tempfile::tempdir().unwrap();
    plant(folder.path(), "course_a", "did:plc:ada", json!({ "schemaVersion": 2 }));
    plant(folder.path(), "course_b", "did:plc:ada", json!({ "modules": 5 }));
    let file = folder.path().join("nitro/courses/course/course_a");
    let before = fs::read(&file).unwrap();
    let store = store(folder.path());
    let shelf = store.courses().list().await.unwrap();
    assert_eq!((shelf.courses.len(), shelf.unreadable), (0, 2));
    assert!(store.courses().open("course_a").await.unwrap_err().to_string().starts_with("This course cannot be read."));
    let done = Change::Complete { lesson_id: "l1".into(), completed: true };
    assert!(store.courses().change("course_a", 0, done).await.is_err());
    assert_eq!(fs::read(&file).unwrap(), before);
}

#[tokio::test]
async fn takes_steps_back_and_forth() {
    let folder = tempfile::tempdir().unwrap();
    let store = store(folder.path());
    let courses = store.courses();
    let view = courses.create(new("Tides"), "").await.unwrap();
    let id = view.course.id.as_str();
    let done = Change::Complete { lesson_id: "l1".into(), completed: true };
    let view = courses.change(id, 0, done).await.unwrap();
    let named = Change::Course { patch: Patch { title: Some("The tides".into()), ..Patch::default() } };
    let view = courses.change(id, view.course.revision, named.clone()).await.unwrap();
    let gone = Change::RemoveLesson { module_id: "m1".into(), lesson_id: "l1".into() };
    let view = courses.change(id, view.course.revision, gone.clone()).await.unwrap();
    assert_eq!((view.progress(), view.course.revision), ((0, 1), 3));
    assert_eq!(courses.way(id).back.as_deref(), Some("Removed a course lesson"));
    // The lesson comes back, and that it was done.
    let view = courses.undo(id).await.unwrap();
    assert_eq!((view.progress(), view.course.revision), ((1, 2), 4));
    assert_eq!(courses.way(id).forth.as_deref(), Some("Removed a course lesson"));
    let view = courses.undo(id).await.unwrap();
    assert_eq!((view.course.title.as_str(), courses.way(id).back.as_deref()), ("Tides", Some("Completed a lesson")));
    let view = courses.redo(id).await.unwrap();
    assert_eq!(view.course.title, "The tides");
    let view = courses.redo(id).await.unwrap();
    assert_eq!((view.progress(), courses.way(id).forth), ((0, 1), None));
    // A new change ends what could be done again.
    courses.undo(id).await.unwrap();
    let revision = courses.open(id).await.unwrap().unwrap().course.revision;
    courses.change(id, revision, named.clone()).await.unwrap();
    assert_eq!(courses.way(id).forth, None);
    // What was made for another state of the course changes nothing.
    let failure = courses.change(id, 0, gone).await.unwrap_err();
    assert_eq!(failure.to_string(), "The course changed while you were editing. Refresh and try again.");
    // When something else wrote to the file meanwhile, its work is not thrown away.
    let file = folder.path().join("nitro/courses/course").join(id);
    let mut record = json_at(&file);
    record["course"]["revision"] = 99.into();
    fs::write(&file, record.to_string()).unwrap();
    assert!(courses.undo(id).await.is_err());
    assert_eq!(json_at(&file), record);
}

#[tokio::test]
async fn keeps_documents_beside_the_course() {
    let folder = tempfile::tempdir().unwrap();
    let store = store(folder.path());
    let courses = store.courses();
    let view = courses.create(new("Tides"), "").await.unwrap();
    let id = view.course.id.as_str();
    let chart = folder.path().join("Chart of the bay.png");
    fs::write(&chart, b"a picture").unwrap();
    let view = courses.add_file(id, 0, &chart, Some("l1".into())).await.unwrap();
    let material = &view.course.materials[0];
    assert_eq!((material.kind.as_str(), material.title.as_str()), ("image", "Chart of the bay.png"));
    assert_eq!((material.size_bytes, material.storage_key.as_deref()), (Some(9), None));
    let place = folder.path().join("nitro/course-materials/course").join(id).join("material").join(&material.id);
    assert_eq!(courses.file(id, &material.id).as_deref(), Some(place.canonicalize().unwrap().as_path()));
    let copy = folder.path().join("copy.png");
    courses.save_file(id, &material.id, &copy).await.unwrap();
    assert_eq!(fs::read(copy).unwrap(), b"a picture");
    assert_eq!(courses.file(id, "../../x"), None);
    // The file stays for as long as the learner can change their mind.
    let gone = Change::RemoveMaterial { material_id: material.id.clone() };
    courses.change(id, 1, gone).await.unwrap();
    courses.open(id).await.unwrap();
    assert!(place.is_file());
    let store = self::store(folder.path());
    store.courses().open(id).await.unwrap();
    assert!(!place.exists());
    // What cannot be added leaves nothing behind.
    fs::write(&chart, b"").unwrap();
    assert!(store.courses().add_file(id, 2, &chart, None).await.is_err());
    fs::write(&chart, b"again").unwrap();
    assert!(store.courses().add_file(id, 0, &chart, None).await.is_err());
    assert_eq!(fs::read_dir(place.parent().unwrap()).unwrap().count(), 0);
}
