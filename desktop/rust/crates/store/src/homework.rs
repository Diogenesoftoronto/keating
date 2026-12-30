//! The work that lessons gave the learner, gathered from everywhere it leaves a trace.

use std::collections::{BTreeMap, HashMap};

use keating_contracts::{
    activity::{
        Deed, Work,
        keep::{read_handed_in, task_draft_key, task_key},
        work,
    },
    document::{Document, Node, Task},
    json,
    learning::homework::{self, Assignment, Evidence, PRESENTATIONS, Said},
    message::{Message, Role},
    openui::{self, LocalClock, Reply, Scope},
    time,
};
use keating_core::failure::{Failure, Result};
use serde::Deserialize as _;
use serde_json::Value;

use crate::{Store, join_all};

/// A document with tasks, as the record says that it was shown.
struct Given {
    session: String,
    title: String,
    at: i64,
    id: String,
    document: Option<Document>,
}

fn tasks(document: &Document) -> impl Iterator<Item = &Task> {
    document.nodes.iter().filter_map(|node| if let Node::Task(task) = node { Some(task) } else { None })
}

impl Store {
    /// Every task that the learner was given in a lesson that is still there, and where it stands. What needs them
    /// first comes first. `local` reads the times that a tutor wrote as the learner's own.
    pub async fn homework(&self, local: LocalClock) -> Result<Vec<Assignment>> {
        let titles: HashMap<String, String> = {
            let list = self.sessions().list();
            let list = list.borrow();
            list.iter().map(|session| (session.id().to_owned(), session.title().to_owned())).collect()
        };
        let mut given: BTreeMap<(String, String), Given> = BTreeMap::new();
        for mut record in self.learning().all(PRESENTATIONS).await? {
            let text = |field: &str| record[field].as_str().map(str::to_owned);
            let (Some(session), Some(id)) = (text("sessionId"), text("documentId")) else { continue };
            let Some(title) = titles.get(&session).filter(|_| record["component"] == "task") else { continue };
            let at = record["createdAt"].as_f64().unwrap_or_default() as i64;
            let key = (session.clone(), id.clone());
            // The first time that it was shown counts.
            if given.get(&key).is_none_or(|known| at < known.at) {
                let document = Document::read(record["document"].take());
                given.insert(key, Given { session, title: title.clone(), at, id, document });
            }
        }
        let (mut evidence, mut lost) = (Vec::new(), Vec::new());
        for given in given.into_values() {
            match self.evidence(&given).await? {
                Some(found) => evidence.push(found),
                None => lost.push(given),
            }
        }
        let was_handed_in = |entry: &Evidence| {
            let is_work = |deed: &Deed| matches!(deed, Deed::SubmitTask(_));
            !entry.handed_in.is_empty()
                || tasks(&entry.work.document).any(|task| entry.work.done(&task.id, is_work).is_some())
        };
        // A lesson can be long, so it is read only for an answer to handed-in work or for a task that nothing else has.
        let mut wanted: Vec<_> =
            evidence.iter().filter(|entry| was_handed_in(entry)).map(|entry| &entry.session).collect();
        wanted.extend(lost.iter().map(|given| &given.session));
        wanted.sort();
        wanted.dedup();
        let reading =
            wanted.into_iter().map(|id| async move { Ok::<_, Failure>((id.clone(), self.sessions().read(id).await?)) });
        let mut said = HashMap::new();
        for lesson in join_all(reading.collect()).await {
            let (id, Some(session)) = lesson? else { continue };
            said.insert(id.clone(), session.messages().iter().filter_map(answer).collect());
            for given in lost.iter_mut().filter(|given| given.session == id) {
                given.document = written(&id, session.messages(), &given.id, local);
            }
        }
        for given in lost {
            evidence.extend(self.evidence(&given).await?);
        }
        Ok(homework::assignments(&evidence, &said, self.learning().now()))
    }

    /// What the learner did with it. Nothing while nobody knows what was in it.
    async fn evidence(&self, given: &Given) -> Result<Option<Evidence>> {
        let name = work::key(&given.id);
        let mut texts = self.activities().texts([name.clone()]).await?;
        let work = match &given.document {
            Some(document) => Work::resume(document.clone().into(), &[], |name| texts.get(name).cloned()),
            None => match texts.get(&name).and_then(|saved| Work::read(saved)) {
                Some(work) => work,
                None => return Ok(None),
            },
        };
        let names = tasks(&work.document).flat_map(|task| {
            let of = |key: fn(&str, &str, Option<f64>) -> String| key(&work.document.id, &task.id, task.round);
            [of(task_key), of(task_draft_key)]
        });
        texts.extend(self.activities().texts(names.collect::<Vec<_>>()).await?);
        let read = |name: String| json::parse(texts.get(&name)?).ok();
        let (mut handed_in, mut drafts) = (HashMap::new(), HashMap::new());
        for task in tasks(&work.document) {
            let saved: Option<Value> = read(task_key(&work.document.id, &task.id, task.round));
            handed_in.extend(saved.and_then(|saved| Some((task.id.clone(), read_handed_in(&saved)?))));
            let draft = read(task_draft_key(&work.document.id, &task.id, task.round));
            drafts.extend(draft.and_then(|draft| Some((task.id.clone(), <_>::deserialize(&draft).ok()?))));
        }
        Ok(Some(Evidence {
            session: given.session.clone(),
            session_title: Some(given.title.clone()).filter(|title| !title.is_empty()),
            presented_at: given.at,
            work,
            handed_in,
            drafts,
        }))
    }
}

/// What the tutor said, to be read as an answer to the learner's work.
fn answer(message: &Message) -> Option<Said> {
    let at = message.timestamp().filter(|_| message.role() == Role::Assistant)?;
    let text = message.texts().map(openui::prose).collect::<Vec<_>>().join("\n\n").trim().to_owned();
    (!text.is_empty()).then_some(Said { text, at })
}

/// Finds a document where the tutor wrote it.
fn written(session: &str, messages: &[Message], id: &str, local: LocalClock) -> Option<Document> {
    let answers = messages.iter().enumerate().filter(|(_, message)| message.role() == Role::Assistant);
    let mut documents = answers.flat_map(|(index, message)| {
        let scope = Scope::reply(session, index, message.timestamp());
        let written_at = message.timestamp().and_then(time::format).unwrap_or_default();
        message.texts().flat_map(move |text| {
            let mut reply = Reply::new(scope.clone(), written_at.clone(), local);
            reply.push(text);
            reply.finish();
            reply.documents().cloned().collect::<Vec<_>>()
        })
    });
    documents.find(|document| document.id == id).map(|document| (*document).clone())
}
