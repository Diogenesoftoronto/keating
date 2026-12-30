//! How far the learner is in the activities of a lesson: answers, drafts, an
//! exam that still runs. The web app keeps this in the page's local storage.
//! Here it lies in the learner's store under the same names and as the same
//! texts, and is read when the lesson is opened that it belongs to.

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
};

use keating_contracts::{
    activity::{Work, keep, simulation, work},
    openui::Activity,
};
use keating_core::failure::Result;
use serde_json::{Map, Value, json};

use crate::{
    join_all, now_millis,
    settings::Entry,
    writer::{Change, Saving, Writer, takes},
};

pub(crate) const ACTIVITIES: &str = "local-storage/activities";

/// How the names of these texts begin. All others are settings.
const NAMES: [&str; 19] = [
    "keating:openui-",
    "keating:plan-revision-history:",
    "keating:claim-checks:",
    "keating:learning-references:",
    "keating:learning-evidence:",
    "keating:learning-constraint-actions:",
    "keating:self-paced-answer:",
    "keating:exam:",
    "keating:session-workspace:",
    "keating:training-",
    "keating.interactive-page.v1:",
    "keating.activity-learning.v1:",
    "keating.activity-research.v1:",
    "keating_shared_session:",
    "keating-metaharness:",
    // Names made by `JSON.stringify`, for drafts and handed-in work.
    "[\"",
    "keating:quote-draft:",
    "keating:public-profile-draft:",
    // What a learner began to write in a course and did not save. Only this app has it.
    "keating:course-draft:",
];

/// Whether a text of the page's local storage lies here, and not among the settings.
pub(crate) fn is_of_activity(name: &str) -> bool {
    NAMES.iter().any(|start| name.starts_with(start))
}

/// A text of another app as it is kept here. Nothing when it is too large for that.
pub(crate) fn taken(name: &str, text: &str, changed_at: i64) -> Option<Entry> {
    let entry = |text| Entry { id: name.to_owned(), text: Some(text), changed_at };
    // Written out, because the lengths of two states say something only in the same form.
    let mut forms = work::written_out(name, text).into_iter().chain([text.to_owned()]).map(entry);
    forms.find(|entry| takes(name, &json!(entry)))
}

/// Whether the first text under this name has more of the learner's work than the second.
fn is_further(name: &str, theirs: &str, ours: &str) -> bool {
    let deeds = |text| Work::read(text).map(|work| work.document).filter(|document| work::key(&document.id) == name);
    match (deeds(theirs), deeds(ours)) {
        // These have no number for it, but they grow with the work.
        (None, None) => theirs.len() > ours.len(),
        (theirs, ours) => theirs.map(|document| document.revision) > ours.map(|document| document.revision),
    }
}

/// Under which names work in this activity can lie. `Work::open` knows them.
pub(crate) fn names_of(activity: &Activity) -> Vec<String> {
    let names = RefCell::new(Vec::new());
    let _ = Work::open(activity, |name| {
        names.borrow_mut().push(name.to_owned());
        None
    });
    names.into_inner()
}

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Activities(Writer);

/// The change that keeps the learner's work in an activity.
pub(crate) fn keeps(work: &Work) -> Result<Change> {
    entry(&work::key(&work.document.id), Some(work.json().to_string()))
}

fn entry(name: &str, text: Option<String>) -> Result<Change> {
    debug_assert!(is_of_activity(name), "{name} is a setting");
    Change::put(ACTIVITIES, name, &Entry { id: name.to_owned(), text, changed_at: now_millis() })
}

/// Keys from the web app's deleted-chats.ts. Only write marks for entries that exist.
pub(crate) fn removed(
    names: &BTreeSet<String>,
    sessions: &HashSet<String>,
    documents: &HashSet<String>,
) -> Result<Vec<Change>> {
    let mut changes = Vec::new();
    for session in sessions {
        for kind in [
            "learning-evidence",
            "learning-references",
            "learning-constraint-actions",
            "claim-checks",
            "session-workspace",
        ] {
            let name = format!("keating:{kind}:v1:{session}");
            if names.contains(&name) {
                changes.push(entry(&name, None)?);
            }
        }
    }
    for id in documents {
        for name in
            [work::key(id), format!("keating:openui-state:v1:{id}"), format!("keating:plan-revision-history:v1:{id}")]
        {
            if names.contains(&name) {
                changes.push(entry(&name, None)?);
            }
        }
        for prefix in [keep::manipulative_key(id, ""), simulation::key(id, "")] {
            for name in names.range(prefix.clone()..).take_while(|name| name.starts_with(&prefix)) {
                changes.push(entry(name, None)?);
            }
        }
    }
    Ok(changes)
}

impl Activities {
    pub(crate) fn new(writer: Writer) -> Self {
        Self(writer)
    }

    /// The learner's work in an activity of a reply, to go on with it. Nothing while the activity cannot be used.
    pub async fn open(&self, activity: &Activity) -> Result<Option<Work>> {
        // It asks for one name after the other. All of them are read at once.
        let texts = self.texts(names_of(activity)).await?;
        Ok(Work::open(activity, |name| texts.get(name).cloned()))
    }

    /// Keeps the learner's work in an activity. What they did in it goes through `Learning::take`.
    pub fn keep(&self, work: &Work) -> Saving {
        self.write(keeps(work).map(|change| vec![change]))
    }

    /// The texts under these names, for example of `quiz::exam_key`. Where there is none, the name is missing.
    pub async fn texts(&self, names: impl IntoIterator<Item = String>) -> Result<HashMap<String, String>> {
        let reading = names.into_iter().map(|name| async move {
            let entry: Option<Entry> = self.0.read(ACTIVITIES, &name).await?;
            Ok(entry.and_then(|entry| entry.text).map(|text| (name, text)))
        });
        join_all(reading.collect()).await.into_iter().filter_map(Result::transpose).collect()
    }

    /// The names of all texts, of those that were removed too.
    pub(crate) async fn names(&self) -> Result<BTreeSet<String>> {
        self.0.names(ACTIVITIES).await
    }

    pub(crate) async fn all(&self) -> Result<BTreeMap<String, String>> {
        let entries: Vec<Entry> = self.0.read_all(ACTIVITIES).await?;
        Ok(entries.into_iter().filter_map(|entry| Some((entry.id, entry.text?))).collect())
    }

    /// Adds texts from a file where there is more in them than here. Tells how many it took, and how many of all
    /// nobody can use.
    pub(crate) async fn join(&self, texts: Map<String, Value>) -> Result<(usize, usize)> {
        let count = texts.len();
        let usable = texts.iter().filter(|(name, _)| is_of_activity(name));
        let usable = usable.filter_map(|(name, text)| taken(name, text.as_str()?, now_millis()));
        let mut usable: Vec<_> = usable.filter_map(|entry| Some((entry.id, entry.text?))).collect();
        let unusable = count - usable.len();
        let here = self.texts(usable.iter().map(|(name, _)| name.clone())).await?;
        usable.retain(|(name, text)| here.get(name).is_none_or(|here| is_further(name, text, here)));
        let taken = usable.len();
        self.set_all(usable).await?;
        Ok((taken, unusable))
    }

    pub fn set(&self, name: &str, text: &str) -> Saving {
        self.set_all([(name.to_owned(), text.to_owned())])
    }

    /// Keeps texts that belong together: all of them are on the disk, or none is.
    pub fn set_all(&self, texts: impl IntoIterator<Item = (String, String)>) -> Saving {
        self.write(texts.into_iter().map(|(name, text)| entry(&name, Some(text))).collect())
    }

    pub fn remove(&self, name: &str) -> Saving {
        self.write(entry(name, None).map(|change| vec![change]))
    }

    fn write(&self, changes: Result<Vec<Change>>) -> Saving {
        changes.map_or_else(|failure| Saving::settled(Err(failure)), |changes| self.0.write(changes))
    }
}
