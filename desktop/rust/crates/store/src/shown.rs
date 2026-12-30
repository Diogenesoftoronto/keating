//! What lessons showed the learner, found again without going through the chats.

use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

use keating_contracts::{
    activity::{Work, work},
    document::Document,
    learning::homework::{PRESENTATIONS, without_twins},
    message::Message,
    openui::{self, Activity, LocalClock, Reply, Scope, State},
    time,
};
use keating_core::failure::{Failure, Result};
use serde_json::Value;

use crate::{Store, join_all};

/// An activity that a lesson showed.
#[derive(Clone)]
pub(crate) struct Shown {
    pub session: String,
    /// The title of the lesson.
    pub title: Option<String>,
    /// The name of its document.
    pub id: String,
    /// When it was shown first.
    pub at: i64,
    /// Which parts of it have a record.
    pub parts: Vec<Part>,
    /// The document as the tutor wrote it, when that is known.
    pub written: Option<Arc<Document>>,
    /// The document as it is now, with what the learner did in it. Nothing when it cannot be found any more.
    pub work: Option<Work>,
}

#[derive(Clone)]
pub(crate) struct Part {
    pub node: String,
    pub component: String,
    pub at: i64,
}

impl Store {
    /// Everything of one kind that was shown in a lesson that is still there, for example `task`. `local` reads the
    /// times that a tutor wrote as the learner's own.
    pub(crate) async fn shown(&self, component: &str, local: LocalClock) -> Result<Vec<Shown>> {
        let titles = self.titles();
        let is_there = |record: &Value| record["sessionId"].as_str().is_some_and(|id| titles.contains_key(id));
        self.shown_where(|record| record["component"] == component && is_there(record), local).await
    }

    fn titles(&self) -> HashMap<String, String> {
        let list = self.sessions().list();
        let list = list.borrow();
        list.iter().map(|session| (session.id().to_owned(), session.title().to_owned())).collect()
    }

    /// The activities whose records are wanted. That must depend on the lesson and on the kind of part only.
    pub(crate) async fn shown_where(
        &self,
        is_wanted: impl Fn(&Value) -> bool,
        local: LocalClock,
    ) -> Result<Vec<Shown>> {
        let titles = self.titles();
        let mut all: BTreeMap<(String, String), Shown> = BTreeMap::new();
        for mut record in without_twins(self.learning().some(PRESENTATIONS, is_wanted).await?) {
            let text = |field: &str| record[field].as_str().map(str::to_owned);
            let (Some(session), Some(id)) = (text("sessionId"), text("documentId")) else { continue };
            let (node, component) = (text("nodeId").unwrap_or_default(), text("component").unwrap_or_default());
            let part = Part { node, component, at: record["createdAt"].as_f64().unwrap_or_default() as i64 };
            let shown = all.entry((session, id)).or_insert_with_key(|(session, id)| Shown {
                title: titles.get(session).filter(|title| !title.is_empty()).cloned(),
                session: session.clone(),
                id: id.clone(),
                at: part.at,
                parts: Vec::new(),
                written: None,
                work: None,
            });
            shown.at = shown.at.min(part.at);
            shown.parts.push(part);
            if shown.written.is_none() {
                shown.written = Document::read(record["document"].take()).map(Arc::new);
            }
        }
        let names = all.values().map(|shown| work::key(&shown.id));
        let texts = self.activities().texts(names.collect::<Vec<_>>()).await?;
        let mut lost: BTreeMap<&str, Vec<&mut Shown>> = BTreeMap::new();
        for ((session, _), shown) in &mut all {
            let saved = |name: &str| texts.get(name).cloned();
            shown.work = match &shown.written {
                Some(document) => Some(Work::resume(document.clone(), &[], saved)),
                None => saved(&work::key(&shown.id)).and_then(|saved| Work::read(&saved)),
            };
            if shown.work.is_none() {
                lost.entry(session).or_default().push(shown);
            }
        }
        // Records of older versions do not have the document. It stands where the tutor wrote it.
        let reading = lost.into_iter().map(|(session, lost)| async move {
            let lesson = self.sessions().read(session).await?;
            let written = lesson.iter().flat_map(|lesson| lessons(session, lesson.messages(), local));
            let document = |activity: Activity| match activity.state {
                State::Ready(document) => Some((document.id.clone(), document)),
                _ => None,
            };
            let mut documents: HashMap<_, _> = written.filter_map(document).collect();
            for shown in lost {
                shown.written = documents.remove(&shown.id);
                shown.work = shown.written.clone().map(Work::new);
            }
            Ok::<_, Failure>(())
        });
        join_all(reading.collect()).await.into_iter().collect::<Result<()>>()?;
        Ok(all.into_values().collect())
    }
}

/// The activities in the replies of a conversation, as the tutor wrote them.
pub(crate) fn lessons(session: &str, messages: &[Message], local: LocalClock) -> Vec<Activity> {
    let replies = Scope::replies(session, messages).into_iter();
    let activities = replies.flat_map(|(index, scope)| {
        let written_at = messages[index].timestamp().and_then(time::format).unwrap_or_default();
        messages[index].texts().flat_map(move |text| {
            let mut reply = Reply::new(scope.clone(), written_at.clone(), local);
            reply.push(text);
            reply.finish();
            let activity = |part: &openui::Part| match part {
                openui::Part::Activity(activity) => Some(activity.clone()),
                _ => None,
            };
            reply.parts().iter().filter_map(activity).collect::<Vec<_>>()
        })
    });
    activities.collect()
}
