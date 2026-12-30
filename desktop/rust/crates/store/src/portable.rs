//! Everything that a learner has, as one file: to keep it somewhere safe, to
//! take it to another computer, or to go on with it in the web app or in the
//! Electron app. It is the file of `web/src/keating/portable-data.ts`, and it
//! also has what those apps pass over: homework, and how far the learner is in
//! activities other than those of `work::key`, for example in an exam.
//!
//! They put conversations and records of a file in the place of what they have,
//! so an old file takes newer work away. Here both are joined, as with the page
//! of the Electron app: what was done last counts, and when nothing decides, both
//! stay.
//!
//! This app cannot show yet all that is in a file of the web app. The rest is
//! kept and given out again: see `carried`. Two things stay in the file, and the
//! learner is told so: the files of the web app's code sandbox, and what is
//! damaged. The file has no place for what a learner added to their homework:
//! only the names of these files are in it, and `Exported::files_left` counts them.
//!
//! A file can come from a stranger. Of the model of a conversation only the name
//! counts, because the learner's key goes to the address of the model.

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{BufWriter, Write},
    path::Path,
};

use keating_contracts::{
    activity::work,
    json,
    learning::forget,
    model::Model,
    session::{Session, SessionSummary},
};
use keating_core::failure::{Failure, Result, told};
use serde::{Deserialize, Serialize, de::IgnoredAny};
use serde_json::{
    Value, json,
    value::{RawValue, to_raw_value},
};
use tempfile::NamedTempFile;
use tokio::{runtime::Handle, task::spawn_blocking};

use crate::{
    Store, carried,
    files::FILES,
    join_all,
    learning::{
        CARD_REVIEWS, DECKS, FEEDBACK, GOALS, KINDS, LEARNER_STATE, LESSON_PLANS, META, QUESTION_CHECKS, QUIZ_RESULTS,
        name_of,
    },
    lost::Worked,
    now, now_millis,
    tasks::{self, TASKS, is_work},
    writer::takes,
};

/// The name that the web app gives to the file.
pub const FILE_NAME: &str = "keating-portable-data.json";
const KIND: &str = "keating-portable-data";
const VERSION: u32 = 1;
/// No browser could write a larger one.
const MAX_FILE: u64 = 1 << 30;
const NOT_OURS: &str = "Keating cannot read this file. Choose one that Keating made as an export of everything on a \
                        device. If it comes from a newer Keating, update this one first.";
/// So many conversations are added at the same time.
const AT_ONCE: usize = 16;
const LEARNER: &str = "learnerState";
/// What the file calls the lists of records, and where they lie. The web app passes over the last five.
const LISTS: [(&str, &str); 20] = [
    ("lessonPlans", LESSON_PLANS),
    ("lessonMaps", "lesson-maps"),
    ("animations", "animations"),
    ("verifications", "verifications"),
    ("benchmarks", "benchmarks"),
    ("evolutions", "evolutions"),
    ("policies", "policies"),
    ("feedback", FEEDBACK),
    ("promptEvolutions", "prompt-evolutions"),
    ("improvements", "improvements"),
    ("goals", GOALS),
    ("quizResults", QUIZ_RESULTS),
    ("decks", DECKS),
    ("cardReviews", CARD_REVIEWS),
    ("questionChecks", QUESTION_CHECKS),
    ("openuiPresentations", "openui-presentations"),
    ("teachingDraftReceipts", "teaching-draft-receipts"),
    ("turnJudgements", "turn-judgements"),
    ("judgementLabels", "judgement-labels"),
    ("deeds", META),
];

/// What a file has now.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Exported {
    pub conversations: usize,
    /// Goals, decks, plans, results, homework, and everything else that a learner did.
    pub records: usize,
    /// Files that the learner added to their homework. They are not in it, only their names are.
    pub files_left: usize,
}

/// What came from a file. The rest of it was here already.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Added {
    /// New here, or longer than before.
    pub conversations: usize,
    pub records: usize,
    /// Entries of the file that nobody could read.
    pub unreadable: usize,
    /// The file also has the files of a code sandbox. Only the web app has one, so they stay in the file.
    pub has_sandbox: bool,
    /// What else is in the file, in sentences for the learner: this app cannot show it yet, but nothing of it is lost.
    pub not_shown: Option<String>,
}

#[derive(Serialize)]
struct Saved<'a> {
    data: &'a Session,
    metadata: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Content<'a> {
    schema_version: Value,
    kind: Value,
    #[serde(borrow)]
    sessions: Option<Vec<&'a RawValue>>,
    #[serde(borrow)]
    storage: Option<HashMap<String, &'a RawValue>>,
    #[serde(borrow)]
    learning: Option<&'a RawValue>,
    #[serde(borrow)]
    activities: Option<&'a RawValue>,
    #[serde(borrow)]
    tasks: Option<&'a RawValue>,
    #[serde(borrow)]
    sandbox: Option<&'a RawValue>,
}

impl Store {
    /// Writes everything into a file. It is there when all of it is on the
    /// disk; until then, a file of that name stays as it is.
    pub async fn export(&self, file: &Path) -> Result<Exported> {
        self.ready().await?;
        let (store, file, runtime) = (self.clone(), file.to_owned(), Handle::current());
        // This waits for the store and for the disk by turns.
        spawn_blocking(move || store.write_file(&file, &runtime)).await.map_err(Failure::hidden)?
    }

    fn write_file(&self, file: &Path, runtime: &Handle) -> Result<Exported> {
        let folder = file.parent().filter(|folder| !folder.as_os_str().is_empty()).unwrap_or(Path::new("."));
        let new = tempfile::Builder::new().prefix(".keating-export-").tempfile_in(folder);
        let mut out = Out(BufWriter::new(new.map_err(|error| Failure::file(&error))?));
        let mut exported = Exported::default();
        out.text(&format!("{{\"schemaVersion\":{VERSION},\"kind\":\"{KIND}\",\"generatedAt\":\"{}\",", now()))?;
        out.text("\"sessions\":[")?;
        let list = self.sessions().list().borrow().clone();
        for entry in list.iter() {
            let Some(session) = runtime.block_on(self.sessions().read(entry.id()))? else { continue };
            out.text(if exported.conversations == 0 { "\n" } else { ",\n" })?;
            out.json(&Saved { data: &session, metadata: metadata(&session, entry) })?;
            exported.conversations += 1;
        }
        out.text("\n],\"storage\":{")?;
        runtime.block_on(self.learning().change(&KINDS, |desk| {
            for (name, kind) in LISTS {
                let records = desk.all(kind);
                exported.records += records.len();
                out.text(&format!("\n\"{name}\":"))?;
                out.json(&records)?;
                out.text(",")?;
            }
            Ok(())
        }))?;
        out.text(&format!("\n\"{LEARNER}\":"))?;
        out.json(&runtime.block_on(self.learning().learner_state())?)?;
        runtime.block_on(self.learning().rest());
        // The web app has the answers of lessons among what the learner did outside their conversations.
        let texts = runtime.block_on(self.activities().all())?;
        let (lessons, others): (BTreeMap<_, _>, BTreeMap<_, _>) =
            texts.into_iter().partition(|(name, _)| name.starts_with(&work::key("")));
        let (mut learning, count) = runtime.block_on(carried::section(&self.0.writer))?;
        learning["lessons"] = json!(lessons);
        exported.records += count;
        out.text("},\n\"learning\":")?;
        out.json(&learning)?;
        out.text(",\n\"activities\":")?;
        out.json(&others)?;
        out.text(",\n\"tasks\":")?;
        let mut tasks = runtime.block_on(self.tasks().all())?;
        tasks.retain(|name, _| is_work(name));
        exported.records += tasks.len();
        out.json(&tasks)?;
        exported.files_left = runtime.block_on(self.0.writer.read_all::<IgnoredAny>(FILES))?.len();
        out.text("}\n")?;
        out.finish(file)?;
        Ok(exported)
    }

    /// Adds what a file has to what is here. `models` are all that the learner
    /// can ask: a conversation goes on with the one that it names, or else with
    /// the learner's own choice. The same file adds nothing a second time.
    pub async fn bring_in(&self, file: &Path, models: &[Model]) -> Result<Added> {
        self.ready().await?;
        let file = file.to_owned();
        let text = spawn_blocking(move || read(&file)).await.map_err(Failure::hidden)??;
        let content: Option<Content> = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok();
        let content = content.filter(|content| content.kind == KIND && content.schema_version == VERSION);
        let content = content.ok_or_else(|| told(NOT_OURS))?;
        let mut added = Added { has_sandbox: content.sandbox.is_some_and(has_files), ..Added::default() };

        for saved in content.sessions.unwrap_or_default().chunks(AT_ONCE) {
            let sessions: Vec<_> = saved.iter().filter_map(|saved| conversation(saved, models)).collect();
            added.unreadable += saved.len() - sessions.len();
            let adding = sessions.into_iter().map(|session| self.sessions().take(session));
            for is_new in join_all(adding.collect()).await {
                added.conversations += usize::from(is_new?);
            }
        }

        let storage = content.storage.unwrap_or_default();
        let list = |name: &str| storage.get(name).map(|list| parsed(list)).unwrap_or_default();
        let mut records = Vec::new();
        for (name, kind) in LISTS {
            let Value::Array(all) = list(name) else { continue };
            let count = all.len();
            let is_usable = |record: &Value| name_of(kind, record).is_some_and(|name| takes(&name, record));
            let usable: Vec<_> = all.into_iter().filter(is_usable).map(|record| (kind, record)).collect();
            added.unreadable += count - usable.len();
            records.extend(usable);
        }
        if let mut state @ Value::Object(_) = list(LEARNER) {
            state["id"] = keating_contracts::learning::state::ID.into();
            records.push((LEARNER_STATE, state));
        }
        let joining = self.learning().change(&KINDS, |desk| {
            // The learner chose this file, so what is in it may come back even when they had it forgotten here.
            desk.update_state(forget::allow_again);
            let count = records.into_iter().map(|(kind, record)| usize::from(desk.join(kind, record))).sum();
            desk.update_state(|_| {});
            Ok(count)
        });
        added.records = joining.await?;
        self.learning().rest().await;

        let mut learning = content.learning.map(parsed).unwrap_or_default();
        let lessons = learning.as_object_mut().and_then(|parts| parts.shift_remove("lessons"));
        let mut worked = Worked::default();
        for texts in content.activities.map(parsed).into_iter().chain(lessons) {
            let Value::Object(texts) = texts else {
                added.unreadable += usize::from(!texts.is_null());
                continue;
            };
            texts.iter().for_each(|(name, text)| worked.note(name, text.as_str().unwrap_or_default()));
            let (taken, unusable) = self.activities().join(texts).await?;
            added.records += taken;
            added.unreadable += unusable;
        }
        self.activities().settle(worked, self.sessions()).await?;
        let kept = carried::keep(&self.0.writer, learning).await?;
        added.unreadable += kept.unreadable;
        added.not_shown = kept.told;

        let tasks: BTreeMap<String, Value> =
            content.tasks.and_then(|tasks| serde_json::from_value(parsed(tasks)).ok()).unwrap_or_default();
        let mut written = Vec::new();
        for (id, value) in tasks {
            if is_work(&id) && takes(&id, &value) {
                let entry = tasks::Entry { id, value, changed_at: now_millis() };
                written.extend(self.tasks().take(TASKS, &entry, None).await?);
            } else {
                added.unreadable += 1;
            }
        }
        added.records += written.len();
        join_all(written).await.into_iter().collect::<Result<Vec<_>>>()?;
        Ok(added)
    }
}

/// The entry in the list of conversations, without the texts that the web app makes again from the messages.
fn metadata(session: &Session, known: &SessionSummary) -> Value {
    let mut metadata = json!(session.summary().over(known));
    if let Value::Object(fields) = &mut metadata {
        fields.retain(|name, _| !["preview", "searchText"].contains(&name.as_str()));
    }
    metadata
}

fn read(file: &Path) -> Result<String> {
    let details = fs::metadata(file).map_err(|error| Failure::file(&error))?;
    if !details.is_file() || details.len() > MAX_FILE {
        return Err(told(NOT_OURS));
    }
    let content = fs::read(file).map_err(|error| Failure::file(&error))?;
    String::from_utf8(content).map_err(|_| told(NOT_OURS))
}

fn parsed(part: &RawValue) -> Value {
    json::parse(part.get()).unwrap_or_default()
}

fn conversation(saved: &RawValue, models: &[Model]) -> Option<Session> {
    let mut data = parsed(saved).get_mut("data")?.take();
    let is_named = |model: &&Model| ["provider", "id"].iter().all(|name| data["model"][name] == *model.get(name));
    match models.iter().find(is_named) {
        Some(model) => data["model"] = json!(model),
        None => drop(data.as_object_mut()?.shift_remove("model")),
    }
    let is_usable = takes(data["id"].as_str()?, &data);
    is_usable.then(|| serde_json::from_value(data).ok())?
}

/// Whether there is anything in the code sandbox of the web app.
fn has_files(sandbox: &RawValue) -> bool {
    let sandbox = parsed(sandbox);
    let is_full = |part: &str| sandbox.pointer(part).and_then(Value::as_array).is_some_and(|list| !list.is_empty());
    ["/nodepod/files", "/nodepod/snapshots", "/vc/commits"].into_iter().any(is_full)
}

/// A file that is not in its place yet. It says in a sentence when the disk does not take something.
struct Out(BufWriter<NamedTempFile>);

impl Out {
    fn text(&mut self, text: &str) -> Result<()> {
        self.0.write_all(text.as_bytes()).map_err(|error| Failure::file(&error))
    }

    fn json(&mut self, value: &impl Serialize) -> Result<()> {
        self.text(to_raw_value(value).map_err(Failure::hidden)?.get())
    }

    fn finish(self, place: &Path) -> Result<()> {
        let file = self.0.into_inner().map_err(|error| Failure::file(error.error()))?;
        file.as_file().sync_all().map_err(|error| Failure::file(&error))?;
        file.persist(place).map(drop).map_err(|error| Failure::file(&error.error))
    }
}
