//! What lessons showed the learner, found again without going through the chats.

use std::collections::{BTreeMap, HashMap};

use keating_contracts::{
    activity::{Work, work},
    document::Document,
    learning::homework::PRESENTATIONS,
    message::{Message, Role},
    openui::{LocalClock, Reply, Scope},
    time,
};
use keating_core::failure::{Failure, Result};

use crate::{Store, join_all};

/// An activity of a lesson that is still there, with what the learner did in it.
pub(crate) struct Shown {
    pub session: String,
    /// The title of the lesson.
    pub title: Option<String>,
    /// When it was shown first.
    pub at: i64,
    pub work: Work,
}

struct Record {
    session: String,
    title: String,
    at: i64,
    id: String,
    document: Option<Document>,
}

impl Store {
    /// Everything of one kind that was shown, for example `task`. `local` reads the times that a tutor wrote as the
    /// learner's own.
    pub(crate) async fn shown(&self, component: &str, local: LocalClock) -> Result<Vec<Shown>> {
        let titles: HashMap<String, String> = {
            let list = self.sessions().list();
            let list = list.borrow();
            list.iter().map(|session| (session.id().to_owned(), session.title().to_owned())).collect()
        };
        let mut records: BTreeMap<(String, String), Record> = BTreeMap::new();
        for mut record in self.learning().all(PRESENTATIONS).await? {
            let text = |field: &str| record[field].as_str().map(str::to_owned);
            let (Some(session), Some(id)) = (text("sessionId"), text("documentId")) else { continue };
            let Some(title) = titles.get(&session).filter(|_| record["component"] == component) else { continue };
            let at = record["createdAt"].as_f64().unwrap_or_default() as i64;
            let key = (session.clone(), id.clone());
            // The first time that it was shown counts.
            if records.get(&key).is_none_or(|known| at < known.at) {
                let document = Document::read(record["document"].take());
                records.insert(key, Record { session, title: title.clone(), at, id, document });
            }
        }
        let names = records.values().map(|record| work::key(&record.id));
        let texts = self.activities().texts(names.collect::<Vec<_>>()).await?;
        let (mut shown, mut lost) = (Vec::new(), Vec::new());
        for record in records.into_values() {
            let saved = |name: &str| texts.get(name).cloned();
            let work = match &record.document {
                Some(document) => Some(Work::resume(document.clone().into(), &[], saved)),
                None => saved(&work::key(&record.id)).and_then(|saved| Work::read(&saved)),
            };
            match work {
                Some(work) => shown.push(record.with(work)),
                None => lost.push(record),
            }
        }
        // Records of older versions do not have the document. It stands where the tutor wrote it.
        let reading = lost.into_iter().map(|record| async move {
            let session = self.sessions().read(&record.session).await?;
            let document = session.and_then(|session| written(&record, session.messages(), local));
            Ok::<_, Failure>(document.map(|document| record.with(Work::new(document.into()))))
        });
        for found in join_all(reading.collect()).await {
            shown.extend(found?);
        }
        Ok(shown)
    }
}

impl Record {
    fn with(self, work: Work) -> Shown {
        let title = Some(self.title).filter(|title| !title.is_empty());
        Shown { session: self.session, title, at: self.at, work }
    }
}

fn written(record: &Record, messages: &[Message], local: LocalClock) -> Option<Document> {
    let answers = messages.iter().enumerate().filter(|(_, message)| message.role() == Role::Assistant);
    let mut documents = answers.flat_map(|(index, message)| {
        let scope = Scope::reply(record.session.as_str(), index, message.timestamp());
        let written_at = message.timestamp().and_then(time::format).unwrap_or_default();
        message.texts().flat_map(move |text| {
            let mut reply = Reply::new(scope.clone(), written_at.clone(), local);
            reply.push(text);
            reply.finish();
            reply.documents().cloned().collect::<Vec<_>>()
        })
    });
    documents.find(|document| document.id == record.id).map(|document| (*document).clone())
}
