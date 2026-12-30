//! A saved conversation, and its entry in the list of conversations. The Rust
//! version of `web/src/types/session.ts`, `web/src/hooks/session-metadata.ts`
//! and `web/src/hooks/agent/session-snapshot.ts`.
//!
//! Like a message, a session stays the JSON it was read from: other versions
//! of Keating write fields that this one does not know, and all of them are
//! saved again.

use serde::{Deserialize, Deserializer, Serialize, Serializer, ser::SerializeMap};
use serde_json::{Map, Value, json};

use crate::{
    attachment_text::{self, Segment, segments},
    chat_home::Home,
    learner_response,
    message::{Cost, Message, Role, StopReason, Usage},
    model::{Model, ThinkingLevel},
    passage_quote, review_notice,
    text::{collapse, cut, is_blank, trim},
};

const MAX_TITLE_UNITS: usize = 80;
const MAX_PREVIEW_UNITS: usize = 8_192;
/// More than a list ever shows of a preview.
const MAX_SHOWN_UNITS: usize = 400;
const MESSAGES: &str = "messages";
/// What a session and its entry in the list both say, before and after the numbers of the entry.
const SHARED: [&str; 9] = [
    "id",
    "documentId",
    "home",
    "title",
    "parentSessionId",
    "forkedAt",
    "forkedFromMessageTimestamp",
    "createdAt",
    "lastModified",
];
const SHARED_LAST: [&str; 5] = [
    "aiGeneratedTitle",
    "generatedAlternative",
    "hiddenAlternative",
    "alternativeForMessageTimestamp",
    "responsePreference",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Session {
    /// Everything but the messages, which only have their place here.
    fields: Map<String, Value>,
    messages: Vec<Message>,
}

/// Who gave a session its title.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TitleSource {
    /// It is the beginning of the learner's first message, and follows it.
    Messages,
    Learner,
    /// A model suggested it.
    Model,
}

impl<'de> Deserialize<'de> for Session {
    fn deserialize<D: Deserializer<'de>>(reader: D) -> Result<Self, D::Error> {
        let mut fields = Map::deserialize(reader)?;
        let messages = match fields.get_mut(MESSAGES).map(Value::take) {
            Some(Value::Array(items)) => items,
            _ => Vec::new(),
        };
        // An entry that is not even an object is no message in any version.
        let messages = messages.into_iter().filter_map(|item| serde_json::from_value(item).ok()).collect();
        Ok(Self { fields, messages })
    }
}

impl Serialize for Session {
    fn serialize<S: Serializer>(&self, writer: S) -> Result<S::Ok, S::Error> {
        let mut object = writer.serialize_map(None)?;
        for (name, value) in &self.fields {
            if name == MESSAGES {
                object.serialize_entry(name, &self.messages)?;
            } else {
                object.serialize_entry(name, value)?;
            }
        }
        object.end()
    }
}

impl Session {
    /// A conversation that has not been saved yet.
    pub fn new(id: &str, created_at: &str, model: &Model, thinking_level: ThinkingLevel) -> Self {
        let fields = json!({
            "id": id,
            "title": "New session",
            "parentSessionId": null,
            "model": model,
            "thinkingLevel": thinking_level.name(),
            "messages": null,
            "createdAt": created_at,
            "lastModified": created_at,
            "aiGeneratedTitle": false,
        });
        Self { fields: into_fields(fields), messages: Vec::new() }
    }

    /// A field by its saved name. Null when it is not there.
    pub fn get(&self, field: &str) -> &Value {
        self.fields.get(field).unwrap_or(&Value::Null)
    }

    fn text(&self, field: &str) -> &str {
        self.get(field).as_str().unwrap_or_default()
    }

    fn set(&mut self, field: &str, value: impl Into<Value>) {
        self.fields.insert(field.to_owned(), value.into());
    }

    pub fn id(&self) -> &str {
        self.text("id")
    }

    pub fn title(&self) -> &str {
        self.text("title")
    }

    /// The paper or the repository that the conversation is about. Nothing for the ordinary chat.
    pub fn document_id(&self) -> Option<&str> {
        self.get("documentId").as_str()
    }

    /// The page that shows what the conversation is about. Anywhere else it opens there, and not on its own.
    pub fn home(&self) -> Option<Home> {
        Home::read(self.get("home"))
    }

    /// The conversation that this one branched off from.
    pub fn parent(&self) -> Option<&str> {
        self.get("parentSessionId").as_str()
    }

    pub fn created_at(&self) -> &str {
        self.text("createdAt")
    }

    pub fn last_modified(&self) -> &str {
        self.text("lastModified")
    }

    pub fn model(&self) -> Option<Model> {
        serde_json::from_value(self.get("model").clone()).ok()
    }

    pub fn thinking_level(&self) -> ThinkingLevel {
        ThinkingLevel::deserialize(self.get("thinkingLevel")).unwrap_or_default()
    }

    pub fn messages(&self) -> &[Message] {
        &self.messages
    }

    pub fn into_messages(self) -> Vec<Message> {
        self.messages
    }

    /// Says that the conversation is about a paper or a repository, and which
    /// page shows it. What it says of that already stays.
    pub fn about(mut self, document_id: &str, home: Option<&Home>) -> Self {
        for (field, value) in [("documentId", json!(document_id)), ("home", json!(home))] {
            if self.get(field).is_null() && !value.is_null() {
                self.set(field, value);
            }
        }
        self
    }

    pub fn title_source(&self) -> TitleSource {
        // JavaScript may have cut the title inside an emoji; this sign is what is left of it.
        let title = trim(self.title()).trim_end_matches('\u{fffd}');
        // Older versions took the markup of an attached file into the title.
        let derived = [title_with(&self.messages, text_beside_files), title_with(&self.messages, message_text)];
        match self.get("aiGeneratedTitle") {
            Value::Bool(true) => TitleSource::Model,
            _ if title.is_empty() || derived.iter().any(|derived| trim(derived) == title) => TitleSource::Messages,
            _ => TitleSource::Learner,
        }
    }

    /// The title follows the learner's first message until the learner or a model has chosen one.
    fn take_messages(&mut self, messages: Vec<Message>) {
        let follows = self.title_source() == TitleSource::Messages;
        self.messages = messages;
        if follows {
            self.set("title", title(&self.messages));
        }
    }

    /// This copy of a conversation with the messages of both copies, and with what else only the other one says.
    pub fn joined(mut self, other: &Self, messages: Vec<Message>) -> Self {
        self.take_messages(messages);
        if other.last_modified() > self.last_modified() {
            self.set("lastModified", other.last_modified());
        }
        for (field, value) in &other.fields {
            self.fields.entry(field.clone()).or_insert_with(|| value.clone());
        }
        self
    }

    /// Takes over how the conversation stands now.
    pub fn update(&mut self, messages: Vec<Message>, model: &Model, thinking_level: ThinkingLevel, now: &str) {
        self.take_messages(messages);
        self.set("model", model.fields().clone());
        self.set("thinkingLevel", thinking_level.name());
        self.set("lastModified", now);
        for (field, value) in
            [(MESSAGES, Value::Null), ("parentSessionId", Value::Null), ("aiGeneratedTitle", false.into())]
        {
            self.fields.entry(field).or_insert(value);
        }
    }

    pub fn rename(&mut self, title: &str, by_model: bool, now: &str) {
        self.set("title", title);
        self.set("lastModified", now);
        self.set("aiGeneratedTitle", by_model);
    }

    /// Whether a model should be asked for a title: nobody chose one, and there is enough to go by.
    pub fn wants_title(&self) -> bool {
        self.title_source() == TitleSource::Messages && has_two_exchanges(&self.messages)
    }

    /// A new conversation with everything up to an answer of this one, or with
    /// all of it. `sibling` counts the branches of this conversation, from one.
    pub fn fork(&self, answer: Option<i64>, sibling: usize, id: &str, now: &str) -> Result<Self, &'static str> {
        let messages = up_to_answer(&self.messages, answer)?.to_vec();
        let title = if self.title().is_empty() { title(&messages) } else { self.title().to_owned() };
        let mut fields = into_fields(json!({
            "id": id,
            "title": format!("{title} (fork {sibling})"),
            "parentSessionId": self.id(),
            "forkedAt": now,
            "forkedFromMessageTimestamp": answer,
            "model": self.get("model"),
            "thinkingLevel": self.get("thinkingLevel"),
            "messages": null,
            "createdAt": now,
            "lastModified": now,
            "aiGeneratedTitle": false,
        }));
        if answer.is_none() {
            fields.shift_remove("forkedFromMessageTimestamp");
        }
        for field in ["documentId", "home"] {
            if !self.get(field).is_null() {
                fields.insert(field.to_owned(), self.get(field).clone());
            }
        }
        Ok(Self { fields, messages })
    }

    /// The entry for the list of conversations.
    pub fn summary(&self) -> SessionSummary {
        let copy = |summary: &mut Map<String, Value>, names: &[&str]| {
            let known = names.iter().filter_map(|name| Some((name.to_string(), self.fields.get(*name)?.clone())));
            summary.extend(known);
        };
        let mut summary = Map::new();
        copy(&mut summary, &SHARED);
        summary.insert("messageCount".into(), self.messages.len().into());
        summary.insert("usage".into(), json!(usage(&self.messages)));
        copy(&mut summary, &["thinkingLevel"]);
        let model = self.get("model");
        for (name, field) in [("modelProvider", "provider"), ("modelId", "id"), ("modelName", "name")] {
            summary.extend(model.get(field).map(|value| (name.to_owned(), value.clone())));
        }
        summary.extend(model.get("api").filter(|api| api.is_string()).map(|api| ("modelApi".into(), api.clone())));
        let can_think = model.get("reasoning").filter(|can_think| can_think.is_boolean());
        summary.extend(can_think.map(|can_think| ("modelReasoning".into(), can_think.clone())));
        summary.insert("preview".into(), preview(&self.messages).into());
        summary.insert("searchText".into(), search_text(&self.messages).into());
        copy(&mut summary, &SHARED_LAST);
        SessionSummary(summary)
    }
}

fn into_fields(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

/// An entry in the list of conversations. It repeats what the list shows and
/// searches, so that the list never has to read the conversations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SessionSummary(Map<String, Value>);

impl SessionSummary {
    /// A field by its saved name. Null when it is not there.
    pub fn get(&self, field: &str) -> &Value {
        self.0.get(field).unwrap_or(&Value::Null)
    }

    fn text(&self, field: &str) -> &str {
        self.get(field).as_str().unwrap_or_default()
    }

    /// Keeps what an earlier entry says and this one does not: a later version of Keating wrote it.
    pub fn over(mut self, earlier: &Self) -> Self {
        let known = SHARED.iter().chain(&SHARED_LAST).chain(&["modelProvider", "modelId", "modelName", "modelApi"]);
        let known: Vec<_> = known.chain(&["modelReasoning"]).copied().collect();
        let unknown = earlier.0.iter().filter(|(name, _)| !known.contains(&name.as_str()));
        for (name, value) in unknown {
            self.0.entry(name).or_insert_with(|| value.clone());
        }
        self
    }

    /// The entry without the text to search and with only the beginning of its
    /// preview, for a list that stays in memory.
    pub fn without_texts(mut self) -> Self {
        self.0.shift_remove("searchText");
        if let Some(Value::String(preview)) = self.0.get_mut("preview") {
            *preview = cut(preview, MAX_SHOWN_UNITS).to_owned();
        }
        self
    }

    pub fn id(&self) -> &str {
        self.text("id")
    }

    pub fn title(&self) -> &str {
        self.text("title")
    }

    pub fn document_id(&self) -> Option<&str> {
        self.get("documentId").as_str()
    }

    /// The page that shows what the conversation is about. It opens there, and not on its own.
    pub fn home(&self) -> Option<Home> {
        Home::read(self.get("home"))
    }

    pub fn parent(&self) -> Option<&str> {
        self.get("parentSessionId").as_str()
    }

    pub fn created_at(&self) -> &str {
        self.text("createdAt")
    }

    pub fn last_modified(&self) -> &str {
        self.text("lastModified")
    }

    pub fn message_count(&self) -> u64 {
        self.get("messageCount").as_u64().unwrap_or_default()
    }

    pub fn usage(&self) -> Usage {
        Usage::from(self.get("usage"))
    }

    pub fn preview(&self) -> &str {
        self.text("preview")
    }

    /// Everything that was written in the conversation. Entries of the oldest versions do not have it.
    pub fn search_text(&self) -> Option<&str> {
        self.get("searchText").as_str()
    }

    /// A second answer that the learner did not choose. The list leaves it out.
    pub fn is_hidden(&self) -> bool {
        self.get("hiddenAlternative") == true
    }

    /// A second answer that Keating made for the learner to compare.
    pub fn is_alternative(&self) -> bool {
        self.get("generatedAlternative") == true
    }
}

/// A piece of a message as a person reads it, without the markup around quotes, answers and notices.
fn readable(text: &str) -> String {
    passage_quote::summary(&learner_response::summary(&review_notice::strip(text))).into_owned()
}

fn message_text(message: &Message) -> String {
    message.texts().map(readable).collect::<Vec<_>>().join(" ")
}

/// The text of a message with only the names of its files.
fn text_naming_files(message: &Message) -> String {
    let named = |segment| match segment {
        Segment::Text(text) => text,
        Segment::File(file) => format!("Attached {}", file.name),
    };
    let text = message_text(message);
    if !text.contains("<attachment name=") {
        return text;
    }
    segments(&text).into_iter().map(named).collect::<Vec<_>>().join(" ")
}

/// What the learner wrote in a message, or the names of the files when they wrote nothing.
fn text_beside_files(message: &Message) -> String {
    let own = |segment| if let Segment::Text(text) = segment { Some(text) } else { None };
    let words = segments(&message_text(message)).into_iter().filter_map(own).collect::<Vec<_>>().join(" ");
    if is_blank(&words) { text_naming_files(message) } else { words }
}

fn title_with(messages: &[Message], text: impl Fn(&Message) -> String) -> String {
    let texts = messages.iter().filter(|message| message.role() == Role::User).map(text);
    let first = texts.into_iter().find(|text| !is_blank(text));
    first.map_or_else(|| "New session".to_owned(), |text| cut(&collapse(&text), MAX_TITLE_UNITS).to_owned())
}

/// The title that a conversation has until someone chooses one.
pub fn title(messages: &[Message]) -> String {
    title_with(messages, text_beside_files)
}

pub fn preview(messages: &[Message]) -> String {
    let texts = messages.iter().map(text_naming_files).filter(|text| !text.is_empty());
    cut(&texts.collect::<Vec<_>>().join("\n"), MAX_PREVIEW_UNITS).to_owned()
}

/// Everything that a search looks through, the content of attached files included.
pub fn search_text(messages: &[Message]) -> String {
    let texts = messages.iter().map(|message| attachment_text::decode_for_search(&message_text(message)).into_owned());
    texts.filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n")
}

pub fn usage(messages: &[Message]) -> Usage {
    messages.iter().filter_map(Message::usage).fold(Usage::default(), |sum, next| Usage {
        input: sum.input.saturating_add(next.input),
        output: sum.output.saturating_add(next.output),
        cache_read: sum.cache_read.saturating_add(next.cache_read),
        cache_write: sum.cache_write.saturating_add(next.cache_write),
        total_tokens: sum.total_tokens.saturating_add(next.total_tokens),
        cost: Cost {
            input: sum.cost.input + next.cost.input,
            output: sum.cost.output + next.cost.output,
            cache_read: sum.cost.cache_read + next.cost.cache_read,
            cache_write: sum.cost.cache_write + next.cost.cache_write,
            total: sum.cost.total + next.cost.total,
        },
        ..sum
    })
}

/// Whether the learner asked and got an answer at least twice.
pub fn has_two_exchanges(messages: &[Message]) -> bool {
    let mut roles: Vec<_> =
        messages.iter().map(Message::role).filter(|role| matches!(role, Role::User | Role::Assistant)).collect();
    roles.dedup();
    roles.windows(2).filter(|pair| *pair == [Role::User, Role::Assistant]).count() >= 2
}

/// Whether the tutor has answered yet. What failed or was stopped is no answer.
pub fn has_answer(messages: &[Message]) -> bool {
    let is_whole = |message: &Message| !matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted));
    messages.iter().any(|message| message.role() == Role::Assistant && is_whole(message))
}

/// The messages up to an answer, with the results of its tools: a place from
/// which a conversation can go on another way. The answer is known by its time.
pub fn up_to_answer(messages: &[Message], answer: Option<i64>) -> Result<&[Message], &'static str> {
    let Some(answer) = answer else { return Ok(messages) };
    let is_answer = |message: &Message| message.role() == Role::Assistant && message.timestamp() == Some(answer);
    let at = messages.iter().rposition(is_answer).ok_or(
        "The selected fork point is no longer present in this session. Reload the session and choose the message \
         again.",
    )?;
    let next = messages[at..].iter().position(|message| message.get("role") == "user");
    Ok(&messages[..next.map_or(messages.len(), |next| at + next)])
}
