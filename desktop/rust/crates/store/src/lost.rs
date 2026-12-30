//! Answers that lie under a name which their lesson does not have here.
//!
//! What a learner did in a lesson is kept under the name of its document, and that one follows from the place of the
//! lesson in its conversation. The web app has worked it out in other ways before, and until December 2026 it named a
//! lesson that was just being written in a way that nobody can work out again. So when texts of that app come in, the
//! conversations in which the learner answered are gone through once, and their work gets the names that this app
//! looks for. The older entries stay as they are, as in the web app.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use keating_contracts::{
    activity::{Work, work},
    document::Node,
    openui::{Activity, State},
};
use keating_core::failure::Result;

use crate::{
    activities::{Activities, names_of},
    join_all, local,
    sessions::Sessions,
    shown::lessons,
};

/// The names of entries with work in lessons, by the conversations in which it was done.
#[derive(Default)]
pub(crate) struct Worked(BTreeMap<String, BTreeSet<String>>);

impl Worked {
    pub fn note(&mut self, name: &str, text: &str) {
        let is_work = name.starts_with(&work::key(""));
        for session in is_work.then(|| Work::read(text)).flatten().iter().flat_map(Work::sessions) {
            self.0.entry(session.to_owned()).or_default().insert(name.to_owned());
        }
    }
}

impl Activities {
    /// An import can leave the old and new names of a lesson without a presentation. Read only those entries,
    /// a few at a time. A delivery must tie the work to a deleted chat and no other chat.
    pub(crate) async fn old_documents(&self, names: &[String], gone: &HashSet<String>) -> Result<HashSet<String>> {
        let mut documents = HashSet::new();
        for batch in names.chunks(8) {
            for (name, text) in self.texts(batch.iter().cloned()).await? {
                let Some(saved) = Work::read(&text) else { continue };
                let document = &saved.document;
                if work::key(&document.id) != name
                    || document.nodes.iter().any(|node| matches!(node, Node::StudyPlan(_) | Node::Task(_)))
                {
                    continue;
                }
                if saved.sessions().next().is_some() && saved.sessions().all(|id| gone.contains(id)) {
                    documents.insert(document.id.clone());
                }
            }
        }
        Ok(documents)
    }

    /// Gives this work the names that its lessons have here. What is further already stays.
    pub(crate) async fn settle(&self, worked: Worked, sessions: &Sessions) -> Result<()> {
        if worked.0.is_empty() {
            return Ok(());
        }
        let known = self.names().await?;
        for (id, names) in worked.0 {
            let Some(session) = sessions.read(&id).await? else { continue };
            let lessons: Vec<_> =
                lessons(&id, session.messages(), local).into_iter().filter(Activity::is_kept).collect();
            let ids = |lesson: &Activity| [vec![lesson.header.id.clone()], lesson.header.legacy_ids.clone()].concat();
            let all_ids: HashSet<String> = lessons.iter().flat_map(ids).collect();
            let current: HashSet<String> = lessons.iter().map(|lesson| work::key(&lesson.header.id)).collect();

            let wanted = lessons.iter().flat_map(names_of).chain(names).filter(|name| known.contains(name));
            let texts = self.texts(wanted.collect::<BTreeSet<_>>()).await?;
            let mut all: Vec<Work> = texts.values().filter_map(|text| Work::read(text)).collect();
            let mut settled = Vec::new();
            for lesson in &lessons {
                let State::Ready(document) = &lesson.state else { continue };
                let here = Work::resume(document.clone(), &[], |name| texts.get(name).cloned());
                // What lies under the name of another lesson belongs to that one.
                let elsewhere = |name: &str| texts.get(name).filter(|_| !current.contains(name)).cloned();
                let elsewhere = Work::open(lesson, elsewhere);
                let elsewhere = elsewhere.filter(|work| work.document.revision > here.document.revision);
                let is_untouched = here.document.revision == document.revision;
                let lost = || Work::stranded(document, &id, &all, |id| all_ids.contains(id)).filter(|_| is_untouched);
                if let Some(found) = elsewhere.or_else(lost) {
                    settled.push(self.keep(&found));
                    all.push(found);
                }
            }
            join_all(settled).await.into_iter().collect::<Result<()>>()?;
        }
        Ok(())
    }
}
