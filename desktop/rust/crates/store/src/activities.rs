//! How far the learner is in the activities of a lesson: answers, drafts, an
//! exam that still runs. The web app keeps this in the page's local storage.
//! Here it lies in the learner's store under the same names and as the same
//! texts, and is read when the lesson is opened that it belongs to.

use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap},
};

use keating_contracts::{
    activity::{Work, work},
    openui::Activity,
};
use keating_core::failure::Result;

use crate::{
    join_all, now_millis,
    settings::Entry,
    writer::{Change, Saving, Writer},
};

pub(crate) const ACTIVITIES: &str = "local-storage/activities";

/// How the names of these texts begin. All others are settings.
const NAMES: [&str; 13] = [
    "keating:openui-",
    "keating:plan-revision-history:",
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
];

/// Whether a text of the page's local storage lies here, and not among the settings.
pub(crate) fn is_of_activity(name: &str) -> bool {
    NAMES.iter().any(|start| name.starts_with(start))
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

impl Activities {
    pub(crate) fn new(writer: Writer) -> Self {
        Self(writer)
    }

    /// The learner's work in an activity of a reply, to go on with it. Nothing while the activity cannot be used.
    pub async fn open(&self, activity: &Activity) -> Result<Option<Work>> {
        // It asks for one name after the other. All of them are read at once, and then it asks again.
        let names = RefCell::new(Vec::new());
        let _ = Work::open(activity, |name| {
            names.borrow_mut().push(name.to_owned());
            None
        });
        let texts = self.texts(names.into_inner()).await?;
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

    pub(crate) async fn all(&self) -> Result<BTreeMap<String, String>> {
        let entries: Vec<Entry> = self.0.read_all(ACTIVITIES).await?;
        Ok(entries.into_iter().filter_map(|entry| Some((entry.id, entry.text?))).collect())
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
