//! What the reader says about the course and practice. The words for it are in `desktop/contract/reader`: `course.ts`,
//! `tasks.ts`, `excerpt.ts` and `practice.ts`.

use keating_screen_codebases::data::{Action, Block, Line, Trouble};
use serde::Deserialize;
use serde_json::Value;

/// What stands at an address in the course.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Answered {
    /// The address with its step written out.
    pub at: String,
    /// A place in the code that no lesson had room for.
    pub elsewhere: Option<String>,
    /// To be written down as the place to come back to.
    pub place: Option<Place>,
    /// The step or question that waits for an answer.
    pub asks: Option<String>,
    /// What the tutor is told.
    pub sight: Option<Value>,
    /// Not there while a checkpoint asks, because titles of lessons can say what it asks about.
    pub rail: Option<Rail>,
    pub page: Option<Page>,
    pub failure: Option<Trouble>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Place {
    pub lesson: String,
    pub step: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Rail {
    pub words: String,
    pub shown: f32,
    pub units: f32,
    pub rows: Vec<RailRow>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RailRow {
    /// 0 for a unit, 1 for a lesson in it, 2 for a step.
    pub level: u8,
    pub md: String,
    pub note: Option<String>,
    pub go: String,
    /// The number of a unit.
    pub n: Option<String>,
    pub mark: Option<Mark>,
    #[serde(default)]
    pub is_here: bool,
    #[serde(default)]
    pub is_done: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Came {
    Read,
    Help,
    Alone,
    Missed,
}

/// What a step came to.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Mark {
    pub result: Option<Came>,
    pub words: Option<String>,
    pub now: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Up {
    pub md: String,
    pub go: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Panel {
    pub title: String,
    pub text: String,
    pub label: Option<String>,
    /// The unit whose checkpoint the button begins.
    pub begin: Option<String>,
    pub go: Option<String>,
    pub revisit: Vec<Line>,
    pub aside: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Next {
    pub eyebrow: String,
    pub title: String,
    pub text: String,
    pub label: Option<String>,
    pub go: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitRow {
    pub n: usize,
    pub title: String,
    pub name: String,
    pub outcome: String,
    pub note: String,
    pub go: String,
    pub check: Option<String>,
    #[serde(default)]
    pub is_done: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Left {
    pub title: String,
    pub rows: Vec<Line>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Overview {
    pub eyebrow: String,
    pub title: String,
    pub lede: String,
    pub next: Option<Next>,
    pub units: Vec<UnitRow>,
    pub how: Vec<String>,
    pub left: Option<Left>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LessonRow {
    pub title: String,
    pub aim: String,
    pub reason: Option<String>,
    pub note: String,
    pub go: String,
    pub marks: Vec<Mark>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Unit {
    pub name: String,
    pub eyebrow: String,
    pub title: String,
    pub lede: String,
    pub lessons: Vec<LessonRow>,
    pub panel: Panel,
}

/// A checkpoint before it is begun.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Check {
    pub up: Up,
    pub lede: String,
    pub panel: Panel,
    pub last: Option<String>,
}

/// A question of a checkpoint.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Asked {
    pub id: String,
    pub unit: String,
    pub eyebrow: String,
    #[serde(rename = "where")]
    pub place: String,
    pub marks: Vec<Mark>,
    pub warning: Option<String>,
    pub brief: Option<String>,
    pub task: Task,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultRow {
    pub id: String,
    pub result: Verdict,
    pub word: String,
    pub md: String,
    #[serde(default)]
    pub is_open: bool,
    pub told: Told,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct AfterCheck {
    pub md: String,
    pub actions: Vec<Action>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Results {
    pub up: Up,
    pub title: String,
    pub text: String,
    pub rows: Vec<ResultRow>,
    pub gone: Option<String>,
    pub after: AfterCheck,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Reason {
    pub md: String,
    pub go: Option<String>,
    pub label: String,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Intro {
    pub title: String,
    pub aim: String,
    pub reason: Option<Reason>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Onward {
    pub label: String,
    pub go: String,
}

/// A step of a lesson.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Step {
    pub id: String,
    pub lesson: String,
    pub kind: String,
    pub up: Up,
    #[serde(rename = "where")]
    pub place: String,
    pub marks: Vec<Mark>,
    pub intro: Option<Intro>,
    pub brief: Option<String>,
    pub task: Task,
    pub next: Onward,
    pub back: Option<String>,
    /// It was answered on another day and is asked again.
    pub rested: Option<String>,
    /// How it was answered a short while ago.
    pub before: Option<Told>,
    #[serde(default)]
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct EndRow {
    pub kind: String,
    pub md: Option<String>,
    pub go: String,
    pub mark: Mark,
    pub outcome: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct AfterLesson {
    pub md: String,
    pub label: String,
    pub go: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct End {
    pub up: Up,
    #[serde(rename = "where")]
    pub place: String,
    pub marks: Vec<Mark>,
    pub title: String,
    pub text: String,
    pub rows: Vec<EndRow>,
    pub after: AfterLesson,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Page {
    Overview(Overview),
    Unit(Unit),
    Check(Check),
    Asked(Box<Asked>),
    Results(Results),
    Step(Box<Step>),
    End(End),
}

/* What is asked */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineTone {
    Cited,
    Added,
    Removed,
    Right,
    Wrong,
}

/// A line of code: its number, and after a change its other one, and its parts, each a kind and a text.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct CodeRow {
    pub n: Option<u32>,
    pub m: Option<u32>,
    pub tone: Option<LineTone>,
    pub parts: Vec<(String, String)>,
}

impl CodeRow {
    pub fn text(&self) -> String {
        self.parts.iter().map(|(_, text)| text.as_str()).collect()
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Excerpt {
    pub label: String,
    pub rows: Vec<CodeRow>,
    #[serde(default)]
    pub is_diff: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct QuestionTask {
    pub id: String,
    /// The kind of question, in words.
    pub name: String,
    /// As the web app keeps it.
    pub question: Value,
    pub code: Option<Excerpt>,
    /// When the answer is a line: the choice that each line stands for.
    pub lines: Option<Vec<(u32, String)>>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Statement {
    pub id: String,
    pub rows: Vec<CodeRow>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Arrange {
    pub id: String,
    pub md: String,
    pub symbol: String,
    pub head: Vec<CodeRow>,
    pub tail: Vec<CodeRow>,
    pub blocks: Vec<Statement>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Node {
    pub id: String,
    pub label: String,
    pub md: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
pub struct Arrow {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Wire {
    pub id: String,
    pub md: String,
    pub nodes: Vec<Node>,
    pub given: Vec<Arrow>,
    pub missing: usize,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct FileChoice {
    pub path: String,
    pub md: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Impact {
    pub id: String,
    pub md: String,
    pub files: Vec<FileChoice>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum AskTask {
    Question(QuestionTask),
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TracedStep {
    pub symbol: String,
    pub go: String,
    pub path: String,
    pub says: String,
    pub code: Excerpt,
    /// The same with the name in it.
    pub told: Excerpt,
    pub ask: AskTask,
    pub right: String,
    pub md: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TraceEnd {
    pub symbol: String,
    pub go: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Trace {
    pub id: String,
    pub md: String,
    pub steps: Vec<TracedStep>,
    pub end: TraceEnd,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Point {
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Explain {
    pub id: String,
    pub md: String,
    pub points: Vec<Point>,
    /// So many words there must be before they can be compared.
    pub enough: usize,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Card {
    pub id: String,
    pub md: String,
    pub blocks: Vec<Block>,
    pub front: String,
    pub back: String,
}

/// The one deck that keeps the cards of a repository.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DeckOf {
    pub topic: String,
    pub slug: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Cards {
    pub id: String,
    pub md: String,
    pub deck: DeckOf,
    pub cards: Vec<Card>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Account {
    pub id: String,
    pub blocks: Vec<Block>,
    pub actions: Vec<Action>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Read {
    pub id: String,
    pub md: String,
    pub why: String,
    pub go: String,
    #[serde(default)]
    pub changed: bool,
    pub ask: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Try {
    pub id: String,
    pub md: String,
    pub symbol: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Task {
    Question(QuestionTask),
    Arrange(Arrange),
    Wire(Wire),
    Impact(Impact),
    Trace(Trace),
    Try(Try),
    Explain(Explain),
    Cards(Cards),
    Change { id: String },
    Account(Account),
    Read(Read),
}

impl Task {
    pub fn id(&self) -> &str {
        match self {
            Self::Question(one) => &one.id,
            Self::Arrange(one) => &one.id,
            Self::Wire(one) => &one.id,
            Self::Impact(one) => &one.id,
            Self::Trace(one) => &one.id,
            Self::Try(one) => &one.id,
            Self::Explain(one) => &one.id,
            Self::Cards(one) => &one.id,
            Self::Change { id } => id,
            Self::Account(one) => &one.id,
            Self::Read(one) => &one.id,
        }
    }
}

/* What is said about an answer */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Right,
    Wrong,
    /// Rightly left out.
    Left,
    /// Left out, and it belongs there.
    Missed,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ArrowMark {
    pub from: String,
    pub to: String,
    pub look: Verdict,
    pub says: String,
    pub line: Option<String>,
    pub go: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct FileMark {
    pub path: String,
    pub result: Verdict,
    pub says: Option<String>,
    pub line: Option<String>,
    pub go: Option<String>,
}

/// What is said about an answer, and what settles it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Told {
    pub credit: f64,
    pub result: Verdict,
    pub glyph: String,
    pub says: String,
    pub md: String,
    pub key: Vec<Line>,
    pub blocks: Vec<Block>,
    pub excerpt: Option<Excerpt>,
    /// The code of the question with the answer in it.
    pub code: Option<Excerpt>,
    pub aside: Option<String>,
    #[serde(default)]
    pub ask: Vec<String>,
    pub order: Option<Vec<String>>,
    pub arrows: Option<Vec<ArrowMark>>,
    pub files: Option<Vec<FileMark>>,
}

/// What came of a deed.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Learnt {
    pub told: Option<Told>,
    pub records: Records,
    /// What was said to a question of a checkpoint.
    pub words: Option<String>,
    /// That was the last one.
    pub ended: bool,
}

/// What the rest of Keating keeps of it.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Records {
    pub check: Option<Value>,
    pub quiz: Option<QuizRecord>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizRecord {
    pub topic: String,
    pub score: f64,
    pub partial_credit_points: f64,
    pub total_questions: usize,
    #[serde(flatten)]
    pub details: serde_json::Map<String, Value>,
}

/* Practice */

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct KindRow {
    pub kind: String,
    pub name: String,
    pub does: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ModuleRow {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct SoFar {
    pub name: String,
    pub right: usize,
    pub answered: usize,
    pub due: usize,
}

/// Before a round.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Start {
    /// Why nothing can be asked here.
    pub none: Option<String>,
    pub has_read: bool,
    pub kinds: Vec<KindRow>,
    pub modules: Vec<ModuleRow>,
    pub label: String,
    pub is_empty: bool,
    pub note: String,
    pub so_far: Vec<SoFar>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct RoundRow {
    pub id: String,
    pub kind: String,
    pub md: String,
    pub prompt: String,
    pub line: Option<String>,
    pub go: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Round {
    pub questions: Vec<RoundRow>,
}
