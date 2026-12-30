//! The learner's courses. They lie where the local server of the Electron app keeps them, in the folder `nitro` beside
//! the store, one file for each course and one for each document in it. So a learner finds their courses in both apps,
//! and needs neither the server nor a network for them.
//!
//! The server knows a learner by an account: the one they are signed in with, or a name made from a secret that the
//! app keeps. It writes down which courses each account has. Every account that has a list here is this learner, since
//! nobody else can reach that server.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use keating_contracts::{
    course::{
        Course, ListItem, Material, Member, Rest, View,
        assemble::New,
        change::{Change, Operation},
        is_id,
    },
    json, text, time,
};
use keating_core::{
    failure::{Failure, Result, told},
    folders::DataFolder,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::{sync::watch, task::spawn_blocking};

use crate::{Keys, import::cookie_id, learning::Clock, new_id};

const SECRET: &str = "keating_course_account";
/// How many changes the server remembers, so that it takes none of them twice.
const MAX_APPLIED: usize = 20_000;
/// How many steps a learner can go back.
const MAX_UNDO: usize = 50;
pub const MAX_FILE: u64 = 25 * 1024 * 1024;
const DAMAGED: &str = "This course cannot be read. Its file is damaged or was made by a newer version of Keating. \
                       Nothing in it was changed.";
const NOT_FOUND: &str = "This course is not on this computer.";
const TOO_LARGE: &str = "Course files must be 25 MB or smaller.";
const WENT_ON: &str = "The course has changed since, so this step cannot be undone.";

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Courses(Arc<Inner>);

struct Inner {
    courses: PathBuf,
    materials: PathBuf,
    keys: Arc<Keys>,
    clock: Clock,
    /// One change at a time.
    taking: tokio::sync::Mutex<()>,
    steps: Mutex<HashMap<String, Steps>>,
    changes: watch::Sender<u64>,
}

/// What can be taken back in one course, and what can be done again. For as long as the app runs.
#[derive(Default)]
struct Steps {
    back: Vec<Past>,
    forth: Vec<Past>,
}

struct Past {
    what: String,
    course: Course,
    /// The course as it has to stand for this step.
    revision: u64,
}

/// The learner's courses, the one that changed last first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Shelf {
    pub courses: Vec<ListItem>,
    /// How many files are there that this version cannot read.
    pub unreadable: usize,
}

/// What the learner can take back or do again, in a few words such as `Removed a course lesson`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Way {
    pub back: Option<String>,
    pub forth: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    course: Course,
    #[serde(default)]
    applied_operation_ids: Vec<String>,
    #[serde(flatten)]
    rest: Rest,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sha(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

/// A name for a new course or for a new part of one.
pub fn part(prefix: &str) -> String {
    format!("{prefix}_{}", new_id().replace('-', ""))
}

/// A file or nothing when it is not there.
fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(Failure::file(&error)),
    }
}

/// Writes a whole file in the place of the old one, or leaves the old one.
fn write(path: &Path, content: &[u8]) -> Result<()> {
    let folder = path.parent().unwrap_or(Path::new("."));
    // Like everything of the learner, only they can open it.
    DataFolder::open(folder)?;
    let failed = |error: io::Error| Failure::file(&error);
    // The server leaves out files that end like this one.
    let mut file = tempfile::Builder::new().prefix(".keating-").suffix(".tmp").tempfile_in(folder).map_err(failed)?;
    io::Write::write_all(file.as_file_mut(), content).map_err(failed)?;
    file.as_file().sync_all().map_err(failed)?;
    file.persist(path).map_err(|error| failed(error.error))?;
    Ok(())
}

impl Inner {
    fn place(&self, course: &str) -> Result<PathBuf> {
        // A name can come from an address, and no such name leads out of the folder.
        if is_id(course) { Ok(self.courses.join("course").join(course)) } else { Err(told(NOT_FOUND)) }
    }

    fn index(&self, account: &str) -> PathBuf {
        self.courses.join("account").join(sha(account))
    }

    fn load(&self, course: &str) -> Result<Option<Record>> {
        let Some(content) = read(&self.place(course)?)? else { return Ok(None) };
        let record = String::from_utf8(content).ok().and_then(|content| json::parse(&content).ok());
        let record: Option<Record> = record.and_then(|record| serde_json::from_value(record).ok());
        let is_right = |record: &Record| record.course.schema_version == 1 && record.course.id == course;
        record.filter(is_right).map(Some).ok_or_else(|| told(DAMAGED))
    }

    fn save(&self, record: &Record) -> Result<()> {
        let content = serde_json::to_vec(record).map_err(Failure::hidden)?;
        write(&self.place(&record.course.id)?, &content)
    }

    fn all(&self) -> Result<(Vec<Course>, usize)> {
        let folder = match fs::read_dir(self.courses.join("course")) {
            Ok(folder) => folder,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Default::default()),
            Err(error) => return Err(Failure::file(&error)),
        };
        let names: BTreeSet<_> = folder.filter_map(|entry| entry.ok()?.file_name().into_string().ok()).collect();
        let (mut courses, mut unreadable) = (Vec::new(), 0);
        for name in names.iter().filter(|name| is_id(name)) {
            match self.load(name) {
                Ok(record) => courses.extend(record.map(|record| record.course)),
                Err(_) => unreadable += 1,
            }
        }
        Ok((courses, unreadable))
    }

    /// Which of its members the learner is.
    fn me<'a>(&self, course: &'a Course, local: Option<&str>) -> Option<&'a Member> {
        let is_me =
            |member: &&Member| Some(member.account_id.as_str()) == local || self.index(&member.account_id).is_file();
        let mine = course.members.iter().filter(is_me);
        // Whoever owns it can do everything that the others can.
        mine.min_by_key(|member| member.account_id != course.owner_account_id)
    }

    fn view(&self, course: &Course, local: Option<&str>) -> Result<View> {
        let me = self.me(course, local).ok_or_else(|| told(NOT_FOUND))?;
        course.view(&me.account_id).map_err(told)
    }

    fn enroll(&self, account: &str, course: &str) -> Result<()> {
        let place = self.index(account);
        let ids = read(&place)?.and_then(|content| serde_json::from_slice::<Vec<String>>(&content).ok());
        let mut ids = ids.unwrap_or_default();
        if !ids.iter().any(|id| id == course) {
            ids.push(course.to_owned());
        }
        write(&place, &serde_json::to_vec(&ids).map_err(Failure::hidden)?)
    }

    fn steps(&self) -> MutexGuard<'_, HashMap<String, Steps>> {
        self.steps.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn now(&self) -> String {
        time::format((self.clock)()).unwrap_or_default()
    }

    /// The change, on the disk when this is done.
    fn change(&self, id: &str, revision: u64, change: Change, local: Option<&str>) -> Result<View> {
        let mut record = self.load(id)?.ok_or_else(|| told(NOT_FOUND))?;
        let me = self.me(&record.course, local).ok_or_else(|| told(NOT_FOUND))?.account_id.clone();
        let operation = Operation { id: part("op"), course_id: id.to_owned(), base_revision: revision, change };
        let operation = operation.checked().map_err(told)?;
        let operation_id = operation.id.clone();
        let next = record.course.changed(&me, operation, &self.now()).map_err(told)?;
        next.fits().map_err(told)?;
        let before = std::mem::replace(&mut record.course, next);
        record.applied_operation_ids.push(operation_id);
        let more = record.applied_operation_ids.len().saturating_sub(MAX_APPLIED);
        record.applied_operation_ids.drain(..more);
        self.save(&record)?;
        let after = &record.course;
        // Course details have no line in the list of what happened.
        let is_new = |line: &&keating_contracts::course::Activity| {
            before.activity.first().is_none_or(|first| first.id != line.id)
        };
        let line = after.activity.first().filter(is_new);
        let what = line.map_or_else(|| "Changed the course details".to_owned(), |line| line.message.clone());
        let mut steps = self.steps();
        let steps = steps.entry(id.to_owned()).or_default();
        steps.forth.clear();
        steps.back.push(Past { what, revision: after.revision, course: before });
        let more = steps.back.len().saturating_sub(MAX_UNDO);
        steps.back.drain(..more);
        self.view(after, local)
    }

    /// Goes one step back or forth. The course gets a new number all the same, since something changed.
    fn step(&self, id: &str, is_back: bool, local: Option<&str>) -> Result<View> {
        let mut record = self.load(id)?.ok_or_else(|| told(NOT_FOUND))?;
        let mut all = self.steps();
        let steps = all.entry(id.to_owned()).or_default();
        let (from, to) =
            if is_back { (&mut steps.back, &mut steps.forth) } else { (&mut steps.forth, &mut steps.back) };
        let Some(past) = from.last() else { return self.view(&record.course, local) };
        if past.revision != record.course.revision {
            *steps = Steps::default();
            return Err(told(WENT_ON));
        }
        let mut course = past.course.clone();
        course.revision = record.course.revision + 1;
        course.updated_at = self.now();
        let revision = course.revision;
        let before = std::mem::replace(&mut record.course, course);
        self.save(&record)?;
        let what = from.pop().map(|past| past.what).unwrap_or_default();
        // The next step in the same direction was made for the course as it stood then.
        if let Some(next) = from.last_mut() {
            next.revision = revision;
        }
        to.push(Past { what, course: before, revision });
        drop(all);
        self.view(&record.course, local)
    }

    fn document(&self, course: &str, material: &str) -> PathBuf {
        self.materials.join("course").join(course).join("material").join(material)
    }

    /// Takes away the files of documents that are not in the course any more. Not while the learner could still take
    /// that back.
    fn sweep(&self, course: &Course) {
        if self.steps().contains_key(&course.id) {
            return;
        }
        let kept: HashSet<_> = course.materials.iter().map(|material| material.id.as_str()).collect();
        let Ok(folder) = fs::read_dir(self.materials.join("course").join(&course.id).join("material")) else { return };
        for file in folder.flatten() {
            let is_gone = file.file_name().to_str().is_some_and(|name| is_id(name) && !kept.contains(name));
            if is_gone && let Err(error) = fs::remove_file(file.path()) {
                keating_core::note!("the file of a removed document stays: {error}");
            }
        }
    }
}

impl Courses {
    pub(crate) fn new(data: &DataFolder, keys: Arc<Keys>, clock: Clock) -> Self {
        let folder = data.path().join("nitro");
        Self(Arc::new(Inner {
            courses: folder.join("courses"),
            materials: folder.join("course-materials"),
            keys,
            clock,
            taking: Default::default(),
            steps: Mutex::default(),
            changes: watch::Sender::default(),
        }))
    }

    /// Wakes up at every change.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.0.changes.subscribe()
    }

    /// The account that the app itself gave the learner, once there is one.
    async fn local(&self) -> Option<String> {
        let secret = self.0.keys.get(&cookie_id(SECRET)).await;
        let secret = secret.inspect_err(|cause| keating_core::note!("the name for courses is not known: {cause}"));
        let secret = secret.ok()??.to_ascii_lowercase();
        let is_right = secret.len() == 32 && secret.bytes().all(|letter| letter.is_ascii_hexdigit());
        is_right.then(|| format!("local_{}", sha(&secret)))
    }

    /// Does something with the files, away from the window.
    async fn at<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Inner, Option<&str>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let local = self.local().await;
        let inner = self.0.clone();
        spawn_blocking(move || work(&inner, local.as_deref())).await.map_err(Failure::hidden)?
    }

    async fn changing<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Inner, Option<&str>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let taking = self.0.taking.lock().await;
        let result = self.at(work).await;
        drop(taking);
        if result.is_ok() {
            self.0.changes.send_modify(|count| *count += 1);
        }
        result
    }

    pub async fn list(&self) -> Result<Shelf> {
        let list = self.at(|inner, local| {
            let (courses, unreadable) = inner.all()?;
            let item = |course: &Course| course.list_item(&inner.me(course, local)?.account_id).ok();
            let mut courses: Vec<_> = courses.iter().filter_map(item).collect();
            courses.sort_by(|left, right| text::compare(&right.updated_at, &left.updated_at));
            Ok(Shelf { courses, unreadable })
        });
        list.await
    }

    /// The course as the learner sees it. Nothing when it is not on this computer.
    pub async fn open(&self, id: &str) -> Result<Option<View>> {
        let id = id.to_owned();
        let open = self.at(move |inner, local| {
            if !is_id(&id) {
                return Ok(None);
            }
            let Some(Record { course, .. }) = inner.load(&id)? else { return Ok(None) };
            inner.sweep(&course);
            inner.view(&course, local).map(Some)
        });
        open.await
    }

    /// Makes a course that belongs to the learner.
    pub async fn create(&self, new: New, name_of_learner: &str) -> Result<View> {
        let known = self.at(|inner, local| {
            let (mut courses, _) = inner.all()?;
            courses.sort_by(|left, right| text::compare(&right.updated_at, &left.updated_at));
            // The account of the course that they were in last, and one that they signed in with before any other.
            let mine = courses.iter().filter_map(|course| inner.me(course, local)).map(|me| me.account_id.clone());
            Ok(mine.min_by_key(|account| !account.starts_with("did:")).or(local.map(ToOwned::to_owned)))
        });
        let account = match known.await? {
            Some(account) => account,
            None => {
                let mut secret = [0; 16];
                getrandom::fill(&mut secret).expect("the system gives random bytes");
                let secret = hex(&secret);
                self.0.keys.set(&cookie_id(SECRET), &secret).await?;
                format!("local_{}", sha(&secret))
            }
        };
        let learner = if name_of_learner.trim().is_empty() { "You" } else { name_of_learner.trim() }.to_owned();
        let learner = text::cut(&learner, 120).to_owned();
        let create = self.changing(move |inner, _| {
            let ids = (part("course"), part("activity"));
            let course = new.course(&account, &learner, ids, &inner.now()).map_err(told)?;
            let record = Record { course, applied_operation_ids: Vec::new(), rest: Rest::new() };
            inner.save(&record)?;
            inner.enroll(&account, &record.course.id)?;
            inner.view(&record.course, Some(&account))
        });
        create.await
    }

    /// Changes a course that the learner saw as it was at `revision`. The change is on the disk when this is done; when
    /// it cannot be made, nothing is different.
    pub async fn change(&self, id: &str, revision: u64, change: Change) -> Result<View> {
        let id = id.to_owned();
        self.changing(move |inner, local| inner.change(&id, revision, change, local)).await
    }

    pub async fn undo(&self, id: &str) -> Result<View> {
        let id = id.to_owned();
        self.changing(move |inner, local| inner.step(&id, true, local)).await
    }

    pub async fn redo(&self, id: &str) -> Result<View> {
        let id = id.to_owned();
        self.changing(move |inner, local| inner.step(&id, false, local)).await
    }

    pub fn way(&self, id: &str) -> Way {
        let steps = self.0.steps();
        let last = |list: fn(&Steps) -> &Vec<Past>| Some(list(steps.get(id)?).last()?.what.clone());
        Way { back: last(|steps| &steps.back), forth: last(|steps| &steps.forth) }
    }

    /// Copies a document or a picture into the course.
    pub async fn add_file(&self, id: &str, revision: u64, file: &Path, lesson: Option<String>) -> Result<View> {
        let (id, file) = (id.to_owned(), file.to_owned());
        let add = self.changing(move |inner, local| {
            let failed = |error: io::Error| Failure::file(&error);
            let details = fs::metadata(&file).map_err(failed)?;
            if details.is_dir() {
                return Err(failed(io::ErrorKind::IsADirectory.into()));
            }
            if !details.is_file() || details.len() > MAX_FILE {
                return Err(told(TOO_LARGE));
            }
            let content = fs::read(&file).map_err(failed)?;
            if content.is_empty() {
                return Err(told("This file is empty."));
            }
            if content.len() as u64 > MAX_FILE {
                return Err(told(TOO_LARGE));
            }
            let title = file.file_name().unwrap_or_default().to_string_lossy();
            let mime = mime_guess::from_path(&file).first_raw().unwrap_or("application/octet-stream");
            let is_picture = matches!(mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif");
            let material = part("material");
            let place = inner.document(&id, &material);
            write(&place, &content)?;
            let change = Change::Material {
                material: Material {
                    storage_key: Some(format!("course:{id}:material:{material}")),
                    id: material,
                    kind: if is_picture { "image" } else { "document" }.to_owned(),
                    title: text::cut(&title, 240).to_owned(),
                    description: None,
                    url: None,
                    file_name: Some(text::cut(&title, 255).to_owned()),
                    mime_type: Some(mime.to_owned()),
                    size_bytes: Some(content.len() as u64),
                    lesson_id: lesson,
                    created_at: String::new(),
                    created_by: String::new(),
                    rest: Rest::new(),
                },
            };
            let done = inner.change(&id, revision, change, local);
            if done.is_err() {
                let _ = fs::remove_file(place);
            }
            done
        });
        add.await
    }

    /// Where the document of a course lies, to show it. Nothing when it is not on this computer.
    pub fn file(&self, course: &str, material: &str) -> Option<PathBuf> {
        let place = (is_id(course) && is_id(material)).then(|| self.0.document(course, material))?;
        place.is_file().then_some(place)
    }

    /// Writes a copy of a document to where the learner wants it.
    pub async fn save_file(&self, course: &str, material: &str, to: &Path) -> Result<()> {
        let from = self.file(course, material);
        let from = from.ok_or_else(|| told("The stored course file could not be found."))?;
        let to = to.to_owned();
        let copy = spawn_blocking(move || fs::copy(from, to).map(drop).map_err(|error| Failure::file(&error)));
        copy.await.map_err(Failure::hidden)?
    }
}
