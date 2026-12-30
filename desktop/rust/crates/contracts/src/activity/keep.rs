//! Small things that the web app keeps beside the work in a document: models
//! that a learner left as they are, answers that were typed into the chat,
//! unfinished tasks, and activities that the tutor was asked to write again.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::action::{Attachment, Deed, TaskWork};
use crate::{
    document::{Document, Manipulative, Node, citation::encoded, manipulative::State},
    json,
    openui::{Problem, ProblemKind},
    question::{Answer, Question, Response},
    text,
};

/// Under which name a model to count with is kept.
pub fn manipulative_key(document_id: &str, node_id: &str) -> String {
    format!("keating:openui-manipulative:v1:{}:{}", encoded(document_id), encoded(node_id))
}

impl Manipulative {
    /// What a learner made, as it is kept.
    pub fn keep(&self, state: &State) -> Value {
        json!({"version": 1, "signature": self.signature, "state": state})
    }

    /// Goes on with what was kept, or begins with the picture of the tutor.
    pub fn resume(&self, saved: Option<&str>) -> State {
        let kept = saved.and_then(|saved| json::parse(saved).ok()).filter(|saved| {
            saved["version"] == 1 && saved["signature"].as_str().is_some_and(|signature| self.is_signed(signature))
        });
        kept.and_then(|saved| State::read(&saved["state"]))
            .filter(|state| self.accepts(state))
            .unwrap_or_else(|| self.model.start())
    }

    /// The text of the model names it. The order of the fields in it does not matter to us.
    fn is_signed(&self, signature: &str) -> bool {
        let plain = |text: &str| json::parse(text).ok().map(|model| json::stable(&model));
        signature == self.signature || plain(signature) == plain(&self.signature)
    }
}

/// An answer that a learner typed into the chat, as the open card would give it.
#[derive(Debug, Clone, PartialEq)]
pub struct Typed {
    pub deed: Deed,
    /// The sentence that the card gives with the deed.
    pub sentence: String,
    /// What the card is called where the chat points to it.
    pub label: String,
}

/// Reads a sentence from the chat as the answer to an open question. Only a card
/// with one question that wants one text or one choice can be answered like
/// this, and whether the learner meant to answer it is for a judge to say.
pub fn typed(document: &Document, node_id: &str, sentence: &str) -> Option<Typed> {
    let sentence = Some(text::trim(sentence)).filter(|sentence| !sentence.is_empty())?;
    let answer = |question: &Question| {
        if question.choices.is_none() {
            return Some(Answer::Text { answer: sentence.to_owned() });
        }
        let choice = question.typed_choice(sentence)?.to_owned();
        let text = (question.allow_text == Some(true)).then(String::new);
        Some(Answer::Choice { option_ids: vec![choice], text })
    };
    let named = |names: [Option<&String>; 2]| {
        let mut names = names.into_iter().flatten().map(|name| text::trim(name)).filter(|name| !name.is_empty());
        names.next().unwrap_or("the quick check").to_owned()
    };
    match document.node(node_id)? {
        Node::Question(question) if question.can_be_typed() => {
            let answer = answer(question)?;
            let label = named([question.header.as_ref(), None]);
            Some(Typed { sentence: question.answered(&answer), deed: answer.into(), label })
        }
        Node::QuestionGroup(group) => {
            let [question] = &group.questions[..] else { return None };
            let question = Some(question).filter(|question| question.can_be_typed())?;
            let topic = group.topic.as_ref().filter(|topic| !topic.is_empty());
            let responses = vec![Response { question_id: question.id.clone(), answer: answer(question)? }];
            Some(Typed {
                deed: Deed::SubmitQuestionGroup { responses },
                sentence: format!(
                    "Answered 1 questions{}",
                    topic.map(|topic| format!(" about {topic}")).unwrap_or_default()
                ),
                label: named([question.header.as_ref(), group.title.as_ref()]),
            })
        }
        _ => None,
    }
}

/// Where the links between cards and the answers typed into the chat are kept.
pub const LINKS_KEY: &str = "keating.chat-answer-links.v1";
const MAX_LINKS: usize = 200;

/// A card that was answered in the chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub session_id: String,
    pub document_id: String,
    pub node_id: String,
    pub label: String,
    /// In milliseconds.
    pub at: i64,
}

/// The links of all lessons, by the name of the receipt (`Receipt::id`).
pub fn links(saved: Option<&str>) -> BTreeMap<String, Link> {
    let links = saved.and_then(|saved| json::parse(saved).ok());
    let links = links.as_ref().and_then(Value::as_object).into_iter().flatten();
    links.filter_map(|(id, link)| Some((id.clone(), Link::deserialize(link).ok()?))).collect()
}

/// Adds a link and forgets the oldest ones.
pub fn with_link(mut links: BTreeMap<String, Link>, receipt_id: String, link: Link) -> BTreeMap<String, Link> {
    links.insert(receipt_id, link);
    let mut ages: Vec<_> = links.values().map(|link| link.at).collect();
    ages.sort_unstable_by(|left, right| right.cmp(left));
    if let Some(oldest) = ages.get(MAX_LINKS - 1) {
        links.retain(|_, link| link.at >= *oldest);
    }
    links
}

/// Where the activities are listed that the tutor was asked to write again.
pub const REPAIRS_KEY: &str = "keating:openui-compile-recovery:v1";
const MAX_REMEMBERED: usize = 500;

/// Which broken activities were already asked for again, so that a lesson does
/// not ask once more every time it is opened.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Repairs {
    asked: Vec<String>,
    /// How many could not be shown since the last one that could.
    in_a_row: u64,
}

impl Repairs {
    pub fn read(saved: Option<&str>) -> Self {
        let saved = saved.and_then(|saved| json::parse(saved).ok());
        let ids = saved.as_ref().and_then(Value::as_array).into_iter().flatten();
        Self { asked: ids.filter_map(Value::as_str).map(ToOwned::to_owned).collect(), in_a_row: 0 }
    }

    pub fn json(&self) -> Value {
        self.asked.iter().skip(self.asked.len().saturating_sub(MAX_REMEMBERED)).map(String::as_str).collect()
    }

    /// An activity could be shown, so the tutor can do it.
    pub fn succeeded(&mut self) {
        self.in_a_row = 0;
    }

    /// Whether the tutor should be asked for this activity again, and for the
    /// how manieth time in a row. `by_learner` says that the learner wants it.
    pub fn claim(&mut self, id: &str, problem: &Problem, by_learner: bool) -> Option<u64> {
        if by_learner {
            self.in_a_row = 0;
            self.asked.retain(|asked| asked != id);
        }
        let can_be_repaired = matches!(problem.kind, ProblemKind::Invalid | ProblemKind::Unsupported);
        let may_ask = self.in_a_row < super::message::MAX_REPAIRS && !self.asked.iter().any(|asked| asked == id);
        (can_be_repaired && may_ask).then(|| {
            self.asked.push(id.to_owned());
            self.in_a_row += 1;
            self.in_a_row
        })
    }
}

/// Unsent work on a task, in the list `tasks` of the web app's `keating-submissions`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDraft {
    pub submission: String,
    /// What the learner noted on each step, by the name of the step.
    #[serde(default)]
    pub notes: BTreeMap<String, String>,
    /// The web app forgets the files of a draft with its page.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    pub saved_at: String,
}

impl TaskDraft {
    /// Whether there is nothing in it.
    pub fn is_blank(&self) -> bool {
        let mut texts = std::iter::once(&self.submission).chain(self.notes.values());
        self.attachments.is_empty() && texts.all(|text| text::is_blank(text))
    }
}

fn round_number(round: Option<f64>) -> Value {
    json::number(round.unwrap_or(0.0))
}

pub fn task_draft_key(document_id: &str, node_id: &str, round: Option<f64>) -> String {
    json::text(&json!(["draft", document_id, node_id, round_number(round)]))
}

/// Under which name work that was handed in is kept, in the same list.
pub fn task_key(document_id: &str, node_id: &str, round: Option<f64>) -> String {
    json::text(&json!([document_id, node_id, round_number(round)]))
}

/// Work as it is kept once it was handed in.
pub fn handed_in(node_id: &str, work: &TaskWork, now: &str) -> Value {
    json!({"intent": Deed::SubmitTask(work.clone()).intent(node_id), "savedAt": now})
}

/// Reads such work, with the time at which it was handed in.
pub fn read_handed_in(saved: &Value) -> Option<(TaskWork, String)> {
    let saved: &Map<_, _> = saved.as_object()?;
    match Deed::read_intent(saved.get("intent")?)? {
        (_, Deed::SubmitTask(work)) => Some((work, saved.get("savedAt")?.as_str()?.to_owned())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_three_times_and_then_waits_for_the_learner() {
        let problem = |kind| Problem { kind, message: "It is broken.".into() };
        let broken = problem(ProblemKind::Invalid);
        let mut repairs = Repairs::read(Some(r#"["old",5]"#));
        assert_eq!(repairs.claim("old", &broken, false), None);
        assert_eq!(repairs.claim("a", &problem(ProblemKind::Unsafe), true), None);
        assert_eq!(
            ["a", "a", "b", "c", "d"].map(|id| repairs.claim(id, &broken, false)),
            [Some(1), None, Some(2), Some(3), None]
        );
        // The learner wants it, so the count begins again.
        assert_eq!(repairs.claim("a", &broken, true), Some(1));
        repairs.succeeded();
        assert_eq!(repairs.claim("e", &problem(ProblemKind::Unsupported), false), Some(1));
        assert_eq!(repairs.json(), json!(["old", "b", "c", "a", "e"]));
        assert_eq!(Repairs::read(Some(&repairs.json().to_string())).json(), repairs.json());
        for broken in [None, Some("{"), Some("{}")] {
            assert_eq!(Repairs::read(broken), Repairs::default());
        }
        repairs.asked = (0..700).map(|number| number.to_string()).collect();
        let saved = repairs.json();
        assert_eq!((saved[0].as_str(), saved.as_array().map(Vec::len)), (Some("200"), Some(500)));
    }

    #[test]
    fn forgets_the_oldest_links() {
        let link = |at| Link {
            session_id: "s".into(),
            document_id: "d".into(),
            node_id: "n".into(),
            label: "Tides".into(),
            at,
        };
        let mut found =
            links(Some(r#"{"r1":{"sessionId":"s","documentId":"d","nodeId":"n","label":"Tides","at":1},"r2":5}"#));
        assert_eq!(found, BTreeMap::from([("r1".to_owned(), link(1))]));
        for at in 2..=201 {
            found = with_link(found, format!("r{at}"), link(at));
        }
        assert_eq!((found.len(), found.contains_key("r1"), found.contains_key("r2")), (200, false, true));
        assert_eq!(links(Some(&serde_json::to_string(&found).unwrap())), found);
        assert_eq!([None, Some("[]"), Some("no")].map(links), [const { BTreeMap::new() }; 3]);
    }

    #[test]
    fn finds_a_task_under_the_names_of_the_web_app() {
        assert_eq!(task_key("d\"1", "n", None), r#"["d\"1","n",0]"#);
        assert_eq!(task_key("d", "n", Some(2.0)), r#"["d","n",2]"#);
        assert_eq!(task_draft_key("d", "n", Some(2.0)), r#"["draft","d","n",2]"#);
        let work = TaskWork { submission: "My text".into(), attachments: None, round: Some(2.0) };
        let saved = handed_in("n", &work, "2026-08-25T10:00:00.000Z");
        let intent = json!({"type": "submit-task", "nodeId": "n", "submission": "My text", "round": 2});
        assert_eq!(saved, json!({"intent": intent, "savedAt": "2026-08-25T10:00:00.000Z"}));
        assert_eq!(read_handed_in(&saved), Some((work, "2026-08-25T10:00:00.000Z".into())));
        let other = json!({"intent": {"type": "submit-answer", "nodeId": "n", "answer": "x"}, "savedAt": "x"});
        assert_eq!(
            [json!(null), json!({"intent": intent}), other].map(|saved| read_handed_in(&saved)),
            [None, None, None]
        );
        let draft = json!({"submission": "So far", "notes": {"one": "Yes"}, "savedAt": "2026-08-25T10:00:00.000Z"});
        assert_eq!(serde_json::to_value(TaskDraft::deserialize(&draft).unwrap()).unwrap(), draft);
    }
}
