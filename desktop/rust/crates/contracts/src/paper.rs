//! What one learner has done with one paper, and what to ask them next. The
//! rules of `progress.ts`, `practice.ts` and `reading.ts` in
//! `web/src/keating/papers`.
//!
//! Where they have been, what they said in their own words and what they
//! answered are kept apart: having a page on screen is no evidence that it was
//! understood. The record stays the JSON it was read from, so a field that this
//! version does not know is saved again as it was.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    learning::cards::Schedule,
    passage_quote::{Quote, Source, SourceKind},
    srs::Rating,
    text::cut,
};

/// The key of Keating's own paper. Its first quotes were saved under another name, which it keeps.
pub const OWN: &str = "keating:metaharness";
const LABEL_LENGTH: usize = 80;
/// A quote's source has 200 characters for its name. Of a long address the end says most.
const KEY_LENGTH: usize = 180;
pub const ROUND_SIZE: usize = 6;

/// Forms a question about a paper can take, in the order they make sense in: single points first, the whole paper last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Passage,
    Place,
    Figure,
    Claims,
    Limits,
    Argument,
    Order,
    /// A guess made before reading. It is made once, and no round has it.
    Predict,
}

impl Kind {
    const IN_ROUNDS: [Self; 7] =
        [Self::Passage, Self::Place, Self::Figure, Self::Claims, Self::Limits, Self::Argument, Self::Order];

    /// What each kind of question is called, and what it asks of the learner.
    pub fn words(self) -> (&'static str, &'static str) {
        match self {
            Self::Predict => ("A guess before reading", "Say what you expect, then see what the paper found"),
            Self::Passage => ("Settled by a passage", "Each has its answer in one place of the paper"),
            Self::Argument => ("The argument in order", "Put the steps of the reasoning where they belong"),
            Self::Claims => ("Claims and evidence", "Match what the paper says with what it rests on"),
            Self::Limits => ("Findings and limitations", "Tell what was shown from what was not"),
            Self::Place => ("Which section said it", "Tell which sentence is from which part"),
            Self::Order => ("How it unfolds", "Put the openings of its sections in order"),
            Self::Figure => ("What the figures show", "Match each figure with what it shows"),
        }
    }
}

/// Words exactly as the paper has them, and the page they are on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    pub page: usize,
    pub quote: String,
}

/// A question that the paper's own words settle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PaperQuestion {
    pub id: String,
    pub kind: Kind,
    /// The section it is asked after, counted from 0. Absent when it is about the whole paper.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<usize>,
    /// The question itself, for `crate::question::Question`.
    pub question: Value,
    /// What in the paper settles it. Never empty.
    pub passages: Vec<Passage>,
}

/// What was said or done about a section, with the sign the contents list shows. Scrolling gives none of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Unstarted,
    Lost,
    Explained,
    Checked,
    Told,
    Skipped,
}

impl Mark {
    pub fn words(self) -> (&'static str, &'static str) {
        match self {
            Self::Unstarted => ("○", "not started"),
            Self::Lost => ("?", "lost"),
            Self::Explained => ("◧", "in your words"),
            Self::Checked => ("■", "checked"),
            Self::Told => ("", "told by Keating"),
            Self::Skipped => ("–", "skipped"),
        }
    }
}

/// Where reading stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    /// The name of the section in the record.
    pub section: String,
    pub page: usize,
    pub block: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SavedAs {
    Lost,
    Highlight,
    Explained,
}

/// A passage the learner marked.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SavedPassage {
    pub quote: Quote,
    pub section: String,
    pub kind: SavedAs,
    /// What the learner said it means.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

impl SavedPassage {
    fn read(value: &Value) -> Option<Self> {
        Some(Self {
            quote: Quote::saved(&value["quote"])?,
            section: value["section"].as_str()?.to_owned(),
            kind: SavedAs::deserialize(&value["kind"]).ok()?,
            answer: value["answer"].as_str().map(ToOwned::to_owned),
        })
    }
}

/// The latest answer to a question.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperAnswer {
    pub kind: Kind,
    pub attempts: u32,
    /// From 0 to 1.
    pub credit: f64,
    /// The paper or the tutor was in view while they answered it.
    #[serde(default)]
    pub helped: bool,
    pub srs: Schedule,
}

impl PaperAnswer {
    pub fn is_from_memory(&self) -> bool {
        self.credit >= 1.0 && !self.helped
    }
}

/// The counts a card or a page shows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Summary {
    pub sections: usize,
    pub read: usize,
    /// Passages and sections they put in their own words.
    pub explained: usize,
    pub answered: usize,
    /// Right on the latest try, without the paper or the tutor in view.
    pub right: usize,
    pub helped: usize,
    pub due: usize,
    /// The guess made before reading, kept out of the other counts.
    pub predicted: bool,
}

/// How it stands with one kind of question.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct KindRow {
    pub kind: Kind,
    pub all: Vec<PaperQuestion>,
    pub answered: usize,
    pub right: usize,
    pub due: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Progress(Value);

fn texts(value: &Value) -> impl Iterator<Item = &str> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str)
}

/// Each text once, where it came first.
fn once<'a>(texts: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    texts.into_iter().filter(|text| seen.insert(*text)).collect()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// The fields of both, and of the later one where both have them.
fn over(early: &Value, late: &Value) -> Value {
    let mut fields = early.as_object().cloned().unwrap_or_default();
    fields.extend(late.as_object().cloned().unwrap_or_default());
    Value::Object(fields)
}

impl Progress {
    pub fn new(key: &str, keys: &[String], title: &str, now: i64) -> Self {
        Self(json!({
            "key": key, "keys": once([key].into_iter().chain(keys.iter().map(String::as_str))), "title": title, "sections": 0, "startedAt": now, "studiedAt": now,
            "read": {}, "marks": {}, "passages": [], "notes": "", "intent": "learn", "answers": {}, "made": [],
        }))
    }

    /// A record as it was saved. Nothing when it does not say which paper it is about.
    pub fn read(value: Value) -> Option<Self> {
        value["key"].is_string().then_some(Self(value))
    }

    pub fn value(&self) -> &Value {
        &self.0
    }

    pub fn key(&self) -> &str {
        self.0["key"].as_str().unwrap_or_default()
    }

    pub fn is_of(&self, keys: &[String]) -> bool {
        keys.iter().any(|key| key == self.key() || texts(&self.0["keys"]).any(|own| own == key))
    }

    fn studied_at(&self) -> f64 {
        self.0["studiedAt"].as_f64().unwrap_or_default()
    }

    /// One record out of two of the same paper, for example one begun from a file and one from its address. The later
    /// one decides, and of each question the later answer.
    pub fn merged(one: Self, other: Self) -> Self {
        let (late, early) = if one.studied_at() >= other.studied_at() { (one.0, other.0) } else { (other.0, one.0) };
        let mut both = over(&early, &late);
        both["keys"] = once(texts(&late["keys"]).chain(texts(&early["keys"]))).into();
        both["startedAt"] =
            if late["startedAt"].as_f64() <= early["startedAt"].as_f64() { &late } else { &early }["startedAt"].clone();
        for field in ["read", "marks"] {
            both[field] = over(&early[field], &late[field]);
        }
        let when = |answer: &Value| answer["answeredAt"].as_f64().unwrap_or_default();
        let mut later = early["answers"].clone();
        if let Some(answers) = later.as_object_mut() {
            let known = &late["answers"];
            answers.retain(|id, answer| known[id.as_str()].is_null() || when(answer) > when(&known[id.as_str()]));
        }
        both["answers"] = over(&late["answers"], &later);
        let same = |a: &Value, b: &Value| {
            a["kind"] == b["kind"] && a["quote"]["exact"] == b["quote"]["exact"] && a["answer"] == b["answer"]
        };
        let (old, new) = (list(&early["passages"]), list(&late["passages"]));
        both["passages"] =
            old.iter().filter(|passage| !new.iter().any(|kept| same(kept, passage))).chain(new).cloned().collect();
        let (before, after) = (early["notes"].as_str().unwrap_or_default(), late["notes"].as_str().unwrap_or_default());
        both["notes"] = match () {
            () if after.contains(before) => after.into(),
            () if after.is_empty() => before.into(),
            () => format!("{before}\n\n{after}").into(),
        };
        let (old, new) = (list(&early["made"]), list(&late["made"]));
        both["made"] = new
            .iter()
            .chain(old.iter().filter(|question| !new.iter().any(|kept| kept["id"] == question["id"])))
            .cloned()
            .collect();
        Self(both)
    }

    /// Says what the open paper is: its keys, its title, and how many sections there are to read.
    pub fn open(&mut self, keys: &[String], title: &str, sections: usize) {
        self.0["keys"] = once(texts(&self.0["keys"]).chain(keys.iter().map(String::as_str))).into();
        self.0["title"] = title.into();
        self.0["sections"] = sections.into();
    }

    pub fn place(&self) -> Option<Place> {
        Place::deserialize(&self.0["place"]).ok()
    }

    pub fn set_place(&mut self, place: &Place, now: i64) {
        if self.place().as_ref() != Some(place) {
            self.0["place"] = json!(place);
            self.0["studiedAt"] = now.into();
        }
    }

    /// Whether the end of the section came on screen.
    pub fn has_read(&self, section: &str) -> bool {
        self.0["read"][section].is_number()
    }

    pub fn has_begun(&self) -> bool {
        self.0["read"].as_object().is_some_and(|read| !read.is_empty())
    }

    pub fn set_read(&mut self, section: &str, now: i64) {
        if !self.has_read(section) {
            self.field("read").insert(section.to_owned(), now.into());
            self.0["studiedAt"] = now.into();
        }
    }

    /// An object in the record, made when it is missing or something else.
    fn field(&mut self, name: &str) -> &mut Map<String, Value> {
        let field = &mut self.0[name];
        if !field.is_object() {
            *field = json!({});
        }
        field.as_object_mut().expect("it is an object now")
    }

    fn array(&mut self, name: &str) -> &mut Vec<Value> {
        let field = &mut self.0[name];
        if !field.is_array() {
            *field = json!([]);
        }
        field.as_array_mut().expect("it is an array now")
    }

    pub fn mark(&self, section: &str) -> Mark {
        Mark::deserialize(&self.0["marks"][section]).unwrap_or(Mark::Unstarted)
    }

    pub fn set_mark(&mut self, section: &str, mark: Mark) {
        self.field("marks").insert(section.to_owned(), json!(mark));
    }

    /// The marked passages that can be read, each with its place in the record.
    pub fn passages(&self) -> Vec<(usize, SavedPassage)> {
        let read = |(at, passage)| Some((at, SavedPassage::read(passage)?));
        list(&self.0["passages"]).iter().enumerate().filter_map(read).collect()
    }

    /// Saves a passage, and with it what it says about its section.
    pub fn add_passage(&mut self, passage: &SavedPassage, now: i64) {
        self.array("passages").push(json!(passage));
        self.0["studiedAt"] = now.into();
        match passage.kind {
            SavedAs::Highlight => {}
            SavedAs::Lost => self.set_mark(&passage.section, Mark::Lost),
            SavedAs::Explained => self.set_mark(&passage.section, Mark::Explained),
        }
    }

    pub fn remove_passage(&mut self, at: usize) {
        let passages = self.array("passages");
        if at < passages.len() {
            passages.remove(at);
        }
    }

    pub fn notes(&self) -> &str {
        self.0["notes"].as_str().unwrap_or_default()
    }

    pub fn set_notes(&mut self, notes: &str) {
        self.0["notes"] = notes.into();
    }

    /// The learner asked for no questions between sections.
    pub fn is_quiet(&self) -> bool {
        self.0["quiet"] == true
    }

    pub fn set_quiet(&mut self, is_quiet: bool) {
        self.set("quiet", is_quiet.then(|| true.into()));
    }

    /// They want to use what the paper says rather than learn from it.
    pub fn wants_to_use(&self) -> bool {
        self.0["intent"] == "use"
    }

    pub fn set_wants_to_use(&mut self, wants_to: bool) {
        self.0["intent"] = if wants_to { "use" } else { "learn" }.into();
    }

    /// The question the tutor asked last, and the section it was about.
    pub fn open_question(&self) -> Option<(&str, &str)> {
        let open = &self.0["open"];
        Some((open["question"].as_str()?, open["section"].as_str()?))
    }

    pub fn set_open_question(&mut self, open: Option<(&str, &str)>) {
        self.set("open", open.map(|(question, section)| json!({ "question": question, "section": section })));
    }

    /// What they expected before reading, and whether they compared it with what the paper found.
    pub fn expected(&self) -> Option<(&str, bool)> {
        let expected = &self.0["expected"];
        Some((expected["text"].as_str()?, expected["seen"] == true))
    }

    pub fn set_expected(&mut self, expected: Option<&str>, now: i64) {
        self.set("expected", expected.map(|text| json!({ "text": text, "at": now })));
    }

    pub fn compare_expected(&mut self) {
        if self.expected().is_some() {
            self.0["expected"]["seen"] = true.into();
        }
    }

    /// The paper said back in their own words.
    pub fn retold(&self) -> &str {
        self.0["retold"]["text"].as_str().unwrap_or_default()
    }

    pub fn set_retold(&mut self, text: &str, now: i64) {
        self.set("retold", (!text.trim().is_empty()).then(|| json!({ "text": text, "at": now })));
    }

    fn set(&mut self, name: &str, value: Option<Value>) {
        if let Some(fields) = self.0.as_object_mut() {
            match value {
                Some(value) => fields.insert(name.to_owned(), value),
                None => fields.shift_remove(name),
            };
        }
    }

    /// Questions the tutor wrote for this paper.
    pub fn made(&self) -> Vec<PaperQuestion> {
        list(&self.0["made"]).iter().filter_map(|question| PaperQuestion::deserialize(question).ok()).collect()
    }

    pub fn add_made(&mut self, question: &PaperQuestion) {
        self.array("made").push(json!(question));
    }

    pub fn answer(&self, question: &str) -> Option<PaperAnswer> {
        PaperAnswer::deserialize(&self.0["answers"][question]).ok()
    }

    /// Records an answer and says when to ask again. A question answered with the paper in view comes back sooner.
    pub fn add_answer(&mut self, question: &PaperQuestion, credit: f64, helped: bool, now: i64) {
        let before = self.answer(&question.id);
        let attempts = before.as_ref().map_or(0, |answer| answer.attempts) + 1;
        let rating = match () {
            () if credit < 1.0 => Rating::Again,
            () if helped => Rating::Hard,
            () => Rating::Good,
        };
        let schedule = before.map_or_else(|| Schedule::new(now), |answer| answer.srs).review(rating, now).next;
        let mut answer = json!({ "kind": question.kind, "attempts": attempts, "credit": crate::json::number(credit) });
        if helped {
            answer["helped"] = true.into();
        }
        answer["answeredAt"] = now.into();
        answer["srs"] = json!(schedule);
        self.field("answers").insert(question.id.clone(), answer);
        self.0["studiedAt"] = now.into();
    }

    /// A guess made before reading is made once. Everything else is worth asking again.
    pub fn due(&self, questions: &[PaperQuestion], now: i64) -> Vec<PaperQuestion> {
        let asked = questions.iter().filter(|question| question.kind != Kind::Predict);
        let mut due: Vec<_> = asked
            .filter_map(|question| Some((self.answer(&question.id)?.srs.due_at, question)))
            .filter(|(at, _)| *at <= now)
            .collect();
        due.sort_by_key(|(at, _)| *at);
        due.into_iter().map(|(_, question)| question.clone()).collect()
    }

    /// The next round: what is due again first, then what was never asked.
    pub fn round(&self, questions: &[PaperQuestion], now: i64, size: usize) -> Vec<PaperQuestion> {
        let is_fresh =
            |question: &&PaperQuestion| question.kind != Kind::Predict && self.answer(&question.id).is_none();
        let mut fresh: Vec<_> = questions.iter().filter(is_fresh).cloned().collect();
        fresh.sort_by_key(|question| (question.kind, question.section.unwrap_or(0)));
        self.due(questions, now).into_iter().chain(fresh).take(size).collect()
    }

    /// How it stands with each kind of question there is for this paper.
    pub fn by_kind(&self, questions: &[PaperQuestion], now: i64) -> Vec<KindRow> {
        let row = |kind| {
            let all: Vec<_> = questions.iter().filter(|question| question.kind == kind).cloned().collect();
            let answers: Vec<_> = all.iter().filter_map(|question| self.answer(&question.id)).collect();
            KindRow {
                kind,
                answered: answers.len(),
                right: answers.iter().filter(|answer| answer.is_from_memory()).count(),
                due: self.due(&all, now).len(),
                all,
            }
        };
        Kind::IN_ROUNDS.into_iter().map(row).filter(|row| !row.all.is_empty()).collect()
    }

    /// `questions` decides what can still be due; without them, every answer counts.
    pub fn summary(&self, now: i64, questions: Option<&[PaperQuestion]>) -> Summary {
        let ids = self.0["answers"].as_object().into_iter().flatten().map(|(id, _)| id);
        let answers: Vec<_> = ids.filter_map(|id| Some((id, self.answer(id)?))).collect();
        let is_known = |id: &str| questions.is_none_or(|all| all.iter().any(|question| question.id == id));
        let counted: Vec<_> = answers
            .iter()
            .filter(|(id, answer)| answer.kind != Kind::Predict && is_known(id))
            .map(|(_, answer)| answer)
            .collect();
        let sections = self.0["sections"].as_u64().unwrap_or_default() as usize;
        let read = self.0["read"].as_object().map_or(0, Map::len);
        let explained = list(&self.0["passages"]).iter().filter(|passage| passage["kind"] == "explained");
        Summary {
            sections,
            read: if sections > 0 { read.min(sections) } else { read },
            explained: explained.count(),
            answered: counted.len(),
            right: counted.iter().filter(|answer| answer.is_from_memory()).count(),
            helped: counted.iter().filter(|answer| answer.helped).count(),
            due: counted.iter().filter(|answer| answer.srs.is_due(now)).count(),
            predicted: self.0["expected"].is_object() || answers.iter().any(|(_, answer)| answer.kind == Kind::Predict),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WriterKind {
    Model,
    Person,
}

/// Who wrote what is said about a paper, and the day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Writer {
    pub name: String,
    pub is: WriterKind,
    pub on: String,
}

/// A person who read it with the paper beside them, and the day.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reader {
    pub name: String,
    pub on: String,
}

/// Who answers for what the index says about a paper.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Card {
    pub writer: Writer,
    /// Empty until a person has read it against the paper. A program that looks up quotes is no reader.
    pub readers: Vec<Reader>,
}

impl Card {
    /// Who wrote it and who has gone through it, in the words that stand beside it. `what` is the part of it that a
    /// learner has in front of them: a page, or a question.
    pub fn say_who(&self, what: &str) -> String {
        let is_model = self.writer.is == WriterKind::Model;
        let name = &self.writer.name;
        let wrote = if is_model {
            format!("An AI model, {name}, wrote this {what} from the text of the paper.")
        } else {
            format!("{name} wrote this {what}.")
        };
        let last = self.readers.iter().map(|reader| reader.on.as_str()).max().unwrap_or_default();
        let read = match self.readers.as_slice() {
            [] if is_model => "No person has read it with the paper beside them yet.".to_owned(),
            [] => "Nobody else has read it with the paper beside them yet.".to_owned(),
            [reader] => format!("{} compared it with the paper on {last}.", reader.name),
            [readers @ .., reader] => {
                let names = readers.iter().map(|reader| reader.name.as_str()).collect::<Vec<_>>().join(", ");
                format!("{names} and {} compared it with the paper, most recently on {last}.", reader.name)
            }
        };
        format!("{wrote} {read}")
    }
}

/// Who a question comes from, said with every question. `card` is there when the index has questions for the paper.
pub fn origin_of(question: &PaperQuestion, made: &[PaperQuestion], card: Option<&Card>) -> String {
    if made.iter().any(|one| one.id == question.id) {
        return "Written by Keating while you talked. Its passage was checked against the paper.".to_owned();
    }
    match card {
        Some(card) => {
            format!("{} A script checked that the passages it quotes are really there.", card.say_who("question"))
        }
        None => "Made from how the paper is built, not from what it means.".to_owned(),
    }
}

/// Names a page as the source of a quote.
pub fn page_source(key: &str, page: usize) -> String {
    if key == OWN {
        return format!("keating-paper:p{page}");
    }
    let units: Vec<u16> = key.encode_utf16().collect();
    let end = String::from_utf16_lossy(&units[units.len().saturating_sub(KEY_LENGTH)..]);
    format!("paper:{end}:p{page}")
}

/// The page of this paper that a quote came from, or nothing when it is from elsewhere.
pub fn page_of_source(key: &str, id: &str) -> Option<usize> {
    let page = id.rsplit_once(":p")?.1;
    let is_page = (1..=4).contains(&page.len()) && page.bytes().all(|digit| digit.is_ascii_digit());
    let page = page.parse().ok().filter(|_| is_page && !page.starts_with('0'))?;
    (page_source(key, page) == id).then_some(page)
}

pub fn place_label(page: usize, section: &str) -> String {
    cut(&format!("p. {page} · {section}"), LABEL_LENGTH).to_owned()
}

/// Where words of the paper come from, as a quote says it.
pub fn source_of(key: &str, page: usize, section: &str) -> Source {
    Source {
        kind: SourceKind::Document,
        id: page_source(key, page),
        revision: None,
        label: Some(place_label(page, section)),
    }
}

/// The question a reply ends on, for the buttons that offer a hint.
pub fn question_in(reply: &str) -> &str {
    reply.split('\n').rfind(|line| line.contains('?')).map(crate::text::trim).unwrap_or_default()
}

/// Links `[p. 4]` to page 4, when the paper has one.
pub fn page_references(text: &str, count: usize) -> String {
    let mut linked = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("[p. ") {
        linked.push_str(&rest[..at]);
        rest = &rest[at..];
        let digits = rest[4..].bytes().take_while(u8::is_ascii_digit).count();
        let page = rest[4..4 + digits].parse::<usize>().ok().filter(|_| !rest[4..].starts_with('0'));
        let after = &rest[4 + digits..];
        match page {
            Some(page) if page <= count && after.starts_with(']') && !after.starts_with("](") => {
                linked.push_str(&format!("[p. {page}](#paper-page-{page})"));
                rest = &after[1..];
            }
            _ => {
                linked.push_str("[p. ");
                rest = &rest[4..];
            }
        }
    }
    linked + rest
}

/// The record of one paper out of all of them. It can have several, when it was opened once as a file and once by its
/// address; they become one.
pub fn record_of(records: impl IntoIterator<Item = Value>, keys: &[String]) -> Option<Progress> {
    records.into_iter().filter_map(Progress::read).filter(|record| record.is_of(keys)).reduce(Progress::merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_keeps_what_this_version_does_not_know() {
        let mut progress =
            Progress::read(json!({ "key": "arxiv:1", "future": { "a": 1 }, "marks": "damaged" })).unwrap();
        progress.set_mark("1-abstract", Mark::Lost);
        progress.set_read("1-abstract", 5);
        assert_eq!(progress.value()["future"], json!({ "a": 1 }));
        assert_eq!(progress.mark("1-abstract"), Mark::Lost);
        assert!(progress.has_read("1-abstract") && progress.passages().is_empty());
        assert!(Progress::read(json!({ "title": "of nothing" })).is_none());
    }
}
