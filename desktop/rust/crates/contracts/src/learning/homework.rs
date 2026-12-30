//! The work that lessons gave a learner, as they see it outside the chat: every
//! task, where it stands and what comes next. The rules of
//! `web/src/keating/homework/open-assignments.ts`.

use std::{cmp::Reverse, collections::HashMap, sync::LazyLock};

use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};

use super::{number, text};
use crate::{
    activity::{Attachment, Deed, ReceiptState, TaskWork, Work, keep::TaskDraft},
    document::{Document, Node, Task, task::SubmissionFormat},
    json,
    text::{compare_names, cut, is_blank, length, trim},
    time,
};

/// The store in which every activity that a lesson showed leaves a record.
pub const PRESENTATIONS: &str = "openui-presentations";
/// What a lesson says and how it is laid out. Everything else is recorded.
const NOT_RECORDED: [&str; 4] = ["markdown", "text", "callout", "rows"];
/// A record of these keeps the whole document, so that it can be shown without the chat.
const KEPT_WHOLE: [&str; 16] = [
    "study-plan",
    "concept-map",
    "quiz",
    "deck",
    "task",
    "notes",
    "goal",
    "simulation",
    "coding-challenge",
    "language-practice",
    "music-lab",
    "lab",
    "manipulative",
    "interactive",
    "image",
    "media",
];
const MAX_ASK: usize = 180;

/// The records of what a reply of the tutor showed, as the web app keeps them.
pub fn presentations(document: &Document, session: &str, now: i64) -> Vec<Value> {
    let nodes = document.json()["nodes"].as_array().map_or(&[][..], Vec::as_slice);
    let kind = |node: &Value| node["type"].as_str().unwrap_or_default().to_owned();
    let shown = nodes.iter().filter(|node| !NOT_RECORDED.contains(&&*kind(node)));
    let record = |node: &Value| {
        let mut record = json!({
            "id": format!("{}:{}", document.id, node["id"].as_str().unwrap_or_default()),
            "documentId": document.id,
            "revision": document.revision,
            "nodeId": node["id"],
            "component": node["type"],
            "sessionId": session,
            "createdAt": now,
            "planRef": null,
        });
        if KEPT_WHOLE.contains(&&*kind(node)) {
            record["document"] = document.json().clone();
        }
        record
    };
    shown.map(record).collect()
}

/// Each activity once. The web app could record a reply twice: under the name that it had while the tutor wrote it,
/// and moments later under the one that it kept, in which the learner worked. The rule of
/// `web/src/keating/openui/presentation-twins.ts`.
pub fn without_twins(mut records: Vec<Value>) -> Vec<Value> {
    const MOMENTS: f64 = 5000.0;
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new("^openui-[a-z0-9]+-?").expect("the pattern is right"));
    let family = |record: &Value| {
        let [session, kind, node, document] =
            ["sessionId", "component", "nodeId", "documentId"].map(|field| text(record, field));
        [session, kind, node, &NAME.replace(document, "")].join("\0")
    };
    let mut families: HashMap<String, Vec<&Value>> = HashMap::new();
    for record in records.iter().filter(|record| !text(record, "sessionId").is_empty()) {
        families.entry(family(record)).or_default().push(record);
    }
    let is_replaced = |record: &Value| {
        let moment = |record| (number(record, "createdAt"), text(record, "id"));
        families.get(&family(record)).into_iter().flatten().any(|other| {
            text(other, "documentId") != text(record, "documentId")
                && moment(other) > moment(record)
                && moment(other).0 - moment(record).0 <= MOMENTS
        })
    };
    let mut replaced = records.iter().map(is_replaced).collect::<Vec<_>>().into_iter();
    records.retain(|_| replaced.next() == Some(false));
    records
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    NotStarted,
    InProgress,
    Submitted,
    FeedbackReceived,
    Done,
}

impl Status {
    pub fn label(self) -> &'static str {
        match self {
            Self::NotStarted => "Not started",
            Self::InProgress => "In progress",
            Self::Submitted => "Handed in, waiting for feedback",
            Self::FeedbackReceived => "Feedback ready",
            Self::Done => "Done",
        }
    }

    /// Whether the learner still has to do something.
    pub fn is_open(self) -> bool {
        matches!(self, Self::NotStarted | Self::InProgress)
    }
}

/// What the learner handed in for one round.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandedIn {
    pub text: String,
    pub attachments: Vec<Attachment>,
    pub submitted_at: i64,
}

/// What the tutor wrote, without its activities. The first one after the work was handed in is the feedback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Said {
    pub text: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Round {
    pub round: f64,
    pub document_id: String,
    pub presented_at: i64,
    pub handed_in: Option<HandedIn>,
    pub feedback: Option<Said>,
}

/// A document with tasks that a lesson showed, and what the learner did with it.
#[derive(Debug, Clone)]
pub struct Evidence {
    pub session: String,
    pub session_title: Option<String>,
    pub presented_at: i64,
    pub work: Work,
    /// Work that was handed in and is kept beside the activity, by the name of the task.
    pub handed_in: HashMap<String, (TaskWork, String)>,
    /// What was not handed in yet, by the name of the task.
    pub drafts: HashMap<String, TaskDraft>,
}

/// One task with its latest round.
#[derive(Debug, Clone)]
pub struct Assignment {
    /// Stays the same through all rounds.
    pub key: String,
    pub session: String,
    pub session_title: Option<String>,
    pub presented_at: i64,
    /// The activity it is a part of, with everything done in it.
    pub work: Work,
    pub task: Task,
    /// The first line of the task, as plain text.
    pub ask: String,
    pub round: f64,
    pub due_at: Option<i64>,
    pub available_from: Option<i64>,
    pub is_overdue: bool,
    pub is_not_yet_open: bool,
    pub status: Status,
    /// The steps that are done.
    pub done: Vec<String>,
    pub draft: Option<TaskDraft>,
    pub handed_in: Option<HandedIn>,
    pub feedback: Option<Said>,
    pub earlier: Vec<Round>,
    pub last_activity_at: i64,
}

/// The first line of a task that says something, without the marks of Markdown.
pub fn plain_ask(markdown: &str) -> String {
    static START: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|[0-9]+[.)]\s+|>\s?)").expect("the pattern is right")
    });
    static PICTURE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").expect("the pattern is right"));
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\[([^\]]+)\]\([^)]*\)").expect("the pattern is right"));
    let mut lines = markdown.split('\n').map(|line| START.replace(line, ""));
    let line = lines.find(|line| !is_blank(line)).unwrap_or_default();
    let line = PICTURE.replace_all(trim(&line), "");
    let line = LINK.replace_all(&line, "$1").replace(['*', '_', '`', '~'], "");
    let plain = crate::text::collapse(&line);
    if length(&plain) <= MAX_ASK {
        return plain;
    }
    format!("{}…", cut(&plain, MAX_ASK - 1).trim_end())
}

fn submission(evidence: &Evidence, task: &Task) -> Option<HandedIn> {
    let (work, at) =
        match evidence.work.done(&task.id, |deed| matches!(deed, Deed::SubmitTask(work) if work.round == task.round)) {
            Some(receipt) => match &receipt.action.deed {
                Deed::SubmitTask(work) => (work, &receipt.created_at),
                _ => return None,
            },
            None => evidence.handed_in.get(&task.id).map(|(work, at)| (work, at))?,
        };
    Some(HandedIn {
        text: work.submission.clone(),
        attachments: work.attachments.clone().unwrap_or_default(),
        submitted_at: time::parse(at).unwrap_or(0),
    })
}

fn project(evidence: &Evidence, task: &Task, said: &[Said], now: i64) -> Assignment {
    let items = task.items.as_deref().unwrap_or_default();
    let is_done = |item: &str| {
        // The last word on a step counts. The document knows it as well when the journal does not.
        let ticked = evidence
            .work
            .done(&task.id, |deed| matches!(deed, Deed::CompleteTaskItem { item_id, .. } if item_id == item));
        match ticked.map(|receipt| &receipt.action.deed) {
            Some(Deed::CompleteTaskItem { completed, .. }) => *completed,
            _ => items.iter().any(|known| known.id == item && known.status == Some(crate::document::Progress::Done)),
        }
    };
    let done: Vec<_> = items.iter().filter(|item| is_done(&item.id)).map(|item| item.id.clone()).collect();
    let handed_in = submission(evidence, task);
    let feedback = handed_in.as_ref().and_then(|handed_in| {
        said.iter().filter(|said| said.at > handed_in.submitted_at && !is_blank(&said.text)).min_by_key(|said| said.at)
    });
    let kept = evidence.drafts.get(&task.id);
    let draft = kept.filter(|draft| handed_in.is_none() && !draft.is_blank());
    let wants_work = task.submission.as_ref().is_some_and(|wanted| wanted.format != SubmissionFormat::None);
    let status = match () {
        () if feedback.is_some() => Status::FeedbackReceived,
        () if handed_in.is_some() => Status::Submitted,
        () if !wants_work && !items.is_empty() && done.len() == items.len() => Status::Done,
        () if !done.is_empty() || draft.is_some() => Status::InProgress,
        () => Status::NotStarted,
    };
    let due_at = task.due_at.as_deref().and_then(time::parse);
    let available_from = task.available_from.as_deref().and_then(time::parse);
    let receipts = evidence.work.receipts().iter();
    let deeds = receipts.filter(|deed| deed.state == ReceiptState::Completed && deed.action.node_id == task.id);
    let moments = [
        handed_in.as_ref().map(|handed_in| handed_in.submitted_at),
        feedback.map(|feedback| feedback.at),
        kept.and_then(|draft| time::parse(&draft.saved_at)),
    ];
    let last = moments.into_iter().flatten().chain(deeds.filter_map(|deed| time::parse(&deed.created_at))).max();
    Assignment {
        key: String::new(),
        session: evidence.session.clone(),
        session_title: evidence.session_title.clone(),
        presented_at: evidence.presented_at,
        work: evidence.work.clone(),
        ask: plain_ask(&task.brief),
        round: task.round.unwrap_or(1.0),
        due_at,
        available_from,
        is_overdue: status.is_open() && due_at.is_some_and(|due| now > due),
        is_not_yet_open: available_from.is_some_and(|from| now < from),
        status,
        done,
        draft: draft.cloned(),
        feedback: feedback.cloned(),
        handed_in,
        earlier: Vec::new(),
        last_activity_at: last.unwrap_or(0).max(evidence.presented_at),
        task: task.clone(),
    }
}

/// Every task that the learner was given, once, with its latest round. What is overdue comes first, then what is due
/// soonest, then what came last. `said` are the tutor's replies in each lesson.
pub fn assignments(evidence: &[Evidence], said: &HashMap<String, Vec<Said>>, now: i64) -> Vec<Assignment> {
    let mut groups: Vec<(String, Vec<Assignment>)> = Vec::new();
    for entry in evidence {
        let said = said.get(&entry.session).map_or(&[][..], Vec::as_slice);
        for node in &entry.work.document.nodes {
            let Node::Task(task) = node else { continue };
            let kind = json!(task.kind);
            let key = format!("{}:{}:{}", entry.session, kind.as_str().unwrap_or_default(), task.id);
            let round = project(entry, task, said, now);
            let Some((_, rounds)) = groups.iter_mut().find(|(known, _)| *known == key) else {
                groups.push((key, vec![round]));
                continue;
            };
            // The same document can have been shown twice.
            let is_it = |known: &&mut Assignment| {
                known.work.document.id == round.work.document.id && known.round == round.round
            };
            match rounds.iter_mut().find(is_it) {
                Some(known) => *known = round,
                None => rounds.push(round),
            }
        }
    }
    let last = groups.into_iter().filter_map(|(key, mut rounds)| {
        rounds
            .sort_by(|left, right| left.round.total_cmp(&right.round).then(left.presented_at.cmp(&right.presented_at)));
        let last = rounds.pop()?;
        let earlier = rounds.into_iter().map(|round| Round {
            round: round.round,
            document_id: round.work.document.id.clone(),
            presented_at: round.presented_at,
            handed_in: round.handed_in,
            feedback: round.feedback,
        });
        Some(Assignment { key, earlier: earlier.collect(), ..last })
    });
    let mut all: Vec<_> = last.collect();
    all.sort_by(|left, right| {
        let order =
            |entry: &Assignment| (!entry.is_overdue, entry.due_at.unwrap_or(i64::MAX), Reverse(entry.presented_at));
        order(left).cmp(&order(right)).then_with(|| compare_names(&left.task.title, &right.task.title))
    });
    all
}

/// The JSON of the web app for one task.
impl Serialize for Assignment {
    fn serialize<S: serde::Serializer>(&self, writer: S) -> Result<S::Ok, S::Error> {
        let round = |round: &Round| {
            let mut written = json!({
                "round": json::number(round.round),
                "documentId": round.document_id,
                "presentedAt": round.presented_at,
            });
            put(&mut written, "submission", &round.handed_in);
            put(&mut written, "feedback", &round.feedback);
            written
        };
        let nodes = self.work.document.json()["nodes"].as_array().into_iter().flatten();
        let mut node = nodes.clone().find(|node| node["id"] == self.task.id.as_str()).cloned().unwrap_or_default();
        for item in node.get_mut("items").and_then(Value::as_array_mut).into_iter().flatten() {
            let is_done = self.done.iter().any(|done| item["id"] == done.as_str());
            if is_done || item["status"] == "done" {
                item["status"] = if is_done { "done" } else { "not_started" }.into();
            }
        }
        let mut written = json!({
            "key": self.key,
            "sessionId": self.session,
            "documentId": self.work.document.id,
            "nodeId": self.task.id,
            "presentedAt": self.presented_at,
            "kind": self.task.kind,
            "title": self.task.title,
            "ask": self.ask,
            "node": node,
            "round": json::number(self.round),
            "dueAt": self.due_at,
            "availableFrom": self.available_from,
            "overdue": self.is_overdue,
            "notYetOpen": self.is_not_yet_open,
            "status": self.status,
            "open": self.status.is_open(),
            "items": { "done": self.done.len(), "total": self.task.items.as_ref().map_or(0, Vec::len) },
            "hasDraft": self.draft.is_some(),
            "earlierRounds": self.earlier.iter().map(round).collect::<Vec<_>>(),
            "lastActivityAt": self.last_activity_at,
        });
        put(&mut written, "sessionTitle", &self.session_title);
        put(&mut written, "draft", &self.draft);
        put(&mut written, "submission", &self.handed_in);
        put(&mut written, "feedback", &self.feedback);
        written.serialize(writer)
    }
}

fn put(record: &mut Value, field: &str, value: &Option<impl Serialize>) {
    if let Some(value) = value {
        record[field] = json!(value);
    }
}
