//! What a lesson can show: a document of typed nodes. The Rust version of
//! `packages/learner-contracts/src/ui.ts`. A document that breaks one rule is no
//! document, because whoever draws it relies on all of them.

pub mod chart;
pub mod citation;
pub mod diagram;
pub mod expression;
pub mod interactive;
pub mod lab;
pub mod manipulative;
pub mod plan;
pub mod practice;
pub mod simulation;
pub mod task;

use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;
use url::Url;

pub use self::{
    citation::Citation,
    interactive::Interactive,
    lab::{CodingChallenge, Lab, MusicLab},
    manipulative::Manipulative,
    plan::{Deck, Goal, StudyPlan},
    practice::LanguagePractice,
    simulation::Simulation,
    task::Task,
};
use crate::{
    fields::{Fields, amount, any_text, are_distinct, id, list, moment, one_of, record, some, text, whole, within},
    openui::Retention,
    question::{MAX_QUESTIONS, Question},
    time,
};

pub(crate) const MAX_TEXT: usize = 16_384;
pub(crate) const MAX_MARKDOWN: usize = 65_536;
pub(crate) const MAX_RESOURCE: usize = 131_072;
const MAX_NODES: usize = 64;
pub const MIN_EXAM_QUESTIONS: usize = 20;
/// The longest time for a quiz or an exam: one day, in seconds.
const MAX_SECONDS: u64 = 86_400;

/// A document, and the JSON it was read from. The JSON is what is saved and what
/// other apps get, so nothing in it changes on the way.
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    json: Value,
    pub id: String,
    pub revision: u64,
    pub lifecycle: Lifecycle,
    pub retention: Option<Retention>,
    pub supported_surfaces: Vec<Surface>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub nodes: Vec<Node>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lifecycle {
    Draft,
    Streaming,
    Ready,
    Submitted,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Surface {
    Web,
    Desktop,
    Mobile,
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Progress {
    NotStarted,
    InProgress,
    Done,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Markdown(Markdown),
    Callout(Callout),
    Question(Question),
    QuestionGroup(QuestionGroup),
    Quiz(Quiz),
    Goal(Goal),
    Deck(Deck),
    StudyPlan(StudyPlan),
    Artifact(Artifact),
    /// A drawing in the language of Mermaid.
    ConceptMap(ConceptMap),
    Notes(Notes),
    Task(Task),
    Simulation(Simulation),
    CodingChallenge(CodingChallenge),
    MusicLab(MusicLab),
    Lab(Lab),
    LanguagePractice(LanguagePractice),
    Manipulative(Manipulative),
    Interactive(Interactive),
    Image(Image),
    Media(Media),
    /// Something that can only be done elsewhere.
    Handoff(Handoff),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Markdown {
    pub id: String,
    pub markdown: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Callout {
    pub id: String,
    pub tone: Tone,
    pub title: Option<String>,
    pub markdown: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Info,
    Hint,
    Check,
    Warning,
}

#[derive(Debug, Clone, PartialEq)]
pub struct QuestionGroup {
    pub id: String,
    pub title: Option<String>,
    pub intro: Option<String>,
    pub topic: Option<String>,
    pub questions: Vec<Question>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Quiz {
    pub id: String,
    pub title: String,
    pub questions: Vec<Question>,
    /// An exam has one time limit for all questions and shows grades only at the end.
    pub is_exam: bool,
    /// Seconds for the whole exam. Half an hour when nothing is said.
    pub exam_time_limit: Option<u64>,
    /// Seconds for each question that has no limit of its own. Zero means that there is none.
    pub time_limit: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConceptMap {
    pub id: String,
    pub title: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notes {
    pub id: String,
    pub title: String,
    pub value: String,
    pub placeholder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Artifact {
    pub id: String,
    pub resource: Resource,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    pub id: String,
    pub alt: String,
    /// It always has an address.
    pub resource: Resource,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Media {
    pub id: String,
    pub kind: MediaKind,
    /// It always has an address.
    pub resource: Resource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Animation,
    Audio,
    Video,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handoff {
    pub id: String,
    pub target: Surface,
    pub reason: String,
    pub context: String,
}

/// A text or a file that belongs to a lesson. It has a content, an address, or both.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resource {
    pub id: String,
    pub title: String,
    pub format: ResourceFormat,
    pub content: Option<String>,
    pub uri: Option<String>,
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResourceFormat {
    Markdown,
    Text,
    Json,
    Uri,
}

impl Document {
    /// Reads a document, or nothing when any part of it breaks a rule.
    pub fn read(json: Value) -> Option<Self> {
        let document = record(&json, |fields| {
            fields.get("schemaVersion", within(1, 1))?;
            Some(Self {
                json: Value::Null,
                id: fields.get("id", id)?,
                revision: fields.get("revision", whole)?,
                lifecycle: fields.get("lifecycle", one_of)?,
                retention: fields.maybe("retention", one_of)?,
                supported_surfaces: fields.get("supportedSurfaces", some(4, one_of))?,
                title: fields.maybe("title", any_text(512))?,
                description: fields.maybe("description", any_text(8192))?,
                nodes: fields.get("nodes", list(MAX_NODES, Node::read))?,
                created_at: fields.get("createdAt", moment)?,
                updated_at: fields.get("updatedAt", moment)?,
            })
        })?;
        let names = document.nodes.iter().flat_map(|node| {
            std::iter::once(node.id()).chain(node.questions().iter().map(|question| question.id.as_str()))
        });
        let is_whole = are_distinct(names)
            && are_distinct(document.nodes.iter().filter_map(Node::resource).map(|resource| resource.id.as_str()))
            && are_distinct(&document.supported_surfaces)
            && time::parse(&document.updated_at) >= time::parse(&document.created_at);
        is_whole.then_some(Self { json, ..document })
    }

    pub fn json(&self) -> &Value {
        &self.json
    }

    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|node| node.id() == id)
    }

    /// Whether the learner can work with it, and not only read it.
    pub fn is_open(&self) -> bool {
        self.lifecycle == Lifecycle::Ready
    }
}

impl Serialize for Document {
    fn serialize<S: Serializer>(&self, writer: S) -> Result<S::Ok, S::Error> {
        self.json.serialize(writer)
    }
}

impl Node {
    fn read(value: &Value) -> Option<Self> {
        record(value, |fields| {
            Some(match fields.raw("type")?.as_str()? {
                "markdown" => Self::Markdown(Markdown {
                    id: fields.get("id", id)?,
                    markdown: fields.get("markdown", any_text(MAX_MARKDOWN))?,
                }),
                "callout" => Self::Callout(Callout {
                    id: fields.get("id", id)?,
                    tone: fields.get("tone", one_of)?,
                    title: fields.maybe("title", any_text(512))?,
                    markdown: fields.get("markdown", any_text(MAX_MARKDOWN))?,
                }),
                "question" => Self::Question(Question::read_fields(fields)?),
                "question-group" => Self::QuestionGroup(QuestionGroup::read(fields)?),
                "quiz" => Self::Quiz(Quiz::read(fields)?),
                "goal" => Self::Goal(Goal::read(fields)?),
                "deck" => Self::Deck(Deck::read(fields)?),
                "study-plan" => Self::StudyPlan(StudyPlan::read(fields)?),
                "artifact" => Self::Artifact(Artifact {
                    id: fields.get("id", id)?,
                    resource: fields.get("resource", Resource::read)?,
                }),
                "concept-map" => Self::ConceptMap(ConceptMap {
                    id: fields.get("id", id)?,
                    title: fields.maybe("title", any_text(512))?,
                    source: fields.get("source", text(MAX_MARKDOWN))?,
                }),
                "notes" => Self::Notes(Notes {
                    id: fields.get("id", id)?,
                    title: fields.get("title", text(512))?,
                    value: fields.get("value", any_text(MAX_RESOURCE))?,
                    placeholder: fields.maybe("placeholder", any_text(4096))?,
                }),
                "task" => Self::Task(Task::read(fields)?),
                "simulation" => Self::Simulation(Simulation::read(fields)?),
                "coding-challenge" => Self::CodingChallenge(CodingChallenge::read(fields)?),
                "music-lab" => Self::MusicLab(MusicLab::read(fields)?),
                "lab" => Self::Lab(Lab::read(fields)?),
                "language-practice" => Self::LanguagePractice(LanguagePractice::read(fields)?),
                "manipulative" => Self::Manipulative(Manipulative::read(fields)?),
                "interactive" => Self::Interactive(Interactive::read(fields)?),
                "image" => Self::Image(Image {
                    id: fields.get("id", id)?,
                    alt: fields.get("alt", text(4096))?,
                    resource: fields.get("resource", Resource::read_with_address)?,
                }),
                "media" => Self::Media(Media {
                    id: fields.get("id", id)?,
                    kind: fields.get("kind", one_of)?,
                    resource: fields.get("resource", Resource::read_with_address)?,
                }),
                "handoff" => Self::Handoff(Handoff {
                    id: fields.get("id", id)?,
                    target: fields.get("target", one_of)?,
                    reason: fields.get("reason", text(2048))?,
                    context: fields.get("context", text(8192))?,
                }),
                _ => return None,
            })
        })
    }

    pub fn id(&self) -> &str {
        match self {
            Self::Markdown(Markdown { id, .. })
            | Self::Callout(Callout { id, .. })
            | Self::Question(Question { id, .. })
            | Self::QuestionGroup(QuestionGroup { id, .. })
            | Self::Quiz(Quiz { id, .. })
            | Self::Goal(Goal { id, .. })
            | Self::Deck(Deck { id, .. })
            | Self::StudyPlan(StudyPlan { id, .. })
            | Self::Artifact(Artifact { id, .. })
            | Self::ConceptMap(ConceptMap { id, .. })
            | Self::Notes(Notes { id, .. })
            | Self::Task(Task { id, .. })
            | Self::Simulation(Simulation { id, .. })
            | Self::CodingChallenge(CodingChallenge { id, .. })
            | Self::MusicLab(MusicLab { id, .. })
            | Self::Lab(Lab { id, .. })
            | Self::LanguagePractice(LanguagePractice { id, .. })
            | Self::Manipulative(Manipulative { id, .. })
            | Self::Interactive(Interactive { id, .. })
            | Self::Image(Image { id, .. })
            | Self::Media(Media { id, .. })
            | Self::Handoff(Handoff { id, .. }) => id,
        }
    }

    /// The questions of a quiz or a group.
    pub fn questions(&self) -> &[Question] {
        match self {
            Self::QuestionGroup(group) => &group.questions,
            Self::Quiz(quiz) => &quiz.questions,
            _ => &[],
        }
    }

    pub fn resource(&self) -> Option<&Resource> {
        match self {
            Self::StudyPlan(plan) => plan.resource.as_ref(),
            Self::Artifact(Artifact { resource, .. })
            | Self::Image(Image { resource, .. })
            | Self::Media(Media { resource, .. }) => Some(resource),
            _ => None,
        }
    }
}

impl QuestionGroup {
    fn read(fields: &Fields) -> Option<Self> {
        Some(Self {
            id: fields.get("id", id)?,
            title: fields.maybe("title", any_text(512))?,
            intro: fields.maybe("intro", any_text(8192))?,
            topic: fields.maybe("topic", any_text(512))?,
            questions: fields.get("questions", some(MAX_QUESTIONS, Question::read))?,
        })
    }
}

impl Quiz {
    fn read(fields: &Fields) -> Option<Self> {
        let is_exam = fields.maybe("mode", |mode| (mode == "exam").then_some(()))?.is_some();
        let quiz = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            questions: fields.get("questions", list(MAX_QUESTIONS, Question::read))?,
            is_exam,
            exam_time_limit: fields.maybe("examTimeLimit", within(1, MAX_SECONDS))?,
            time_limit: fields.maybe("timeLimit", amount(MAX_SECONDS as f64))?,
        };
        let is_whole =
            if is_exam { quiz.questions.len() >= MIN_EXAM_QUESTIONS } else { quiz.exam_time_limit.is_none() };
        is_whole.then_some(quiz)
    }
}

impl Resource {
    fn read(value: &Value) -> Option<Self> {
        let resource = record(value, |fields| {
            Some(Self {
                id: fields.get("id", id)?,
                title: fields.get("title", text(512))?,
                format: fields.get("format", one_of)?,
                content: fields.maybe("content", any_text(MAX_RESOURCE))?,
                uri: fields.maybe("uri", |value| text(4096)(value).filter(|uri| is_safe_address(uri)))?,
                mime_type: fields.maybe("mimeType", text(256))?,
            })
        })?;
        let is_whole = resource.uri.is_some() || (resource.content.is_some() && resource.format != ResourceFormat::Uri);
        is_whole.then_some(resource)
    }

    fn read_with_address(value: &Value) -> Option<Self> {
        Self::read(value).filter(|resource| resource.uri.is_some())
    }
}

/// A page on the web, saved work of the learner, or a server on this computer.
/// Never with a name, a password, a query or a fragment, which could carry something out.
pub(crate) fn is_safe_address(address: &str) -> bool {
    let Ok(url) = Url::parse(address) else { return false };
    let is_plain = url.username().is_empty()
        && url.password().is_none_or(str::is_empty)
        && url.query().is_none_or(str::is_empty)
        && url.fragment().is_none_or(str::is_empty);
    let host = url.host_str().unwrap_or_default();
    is_plain
        && match url.scheme() {
            "https" => !host.is_empty(),
            "http" => matches!(host, "127.0.0.1" | "localhost" | "[::1]"),
            "artifact" => {
                let name = if host.is_empty() { url.path().trim_start_matches('/') } else { host };
                crate::openui::segments::is_id(name)
            }
            _ => false,
        }
}
