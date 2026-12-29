//! What the page asks the tutor on this computer, and what its runner reads and prints.

use base64::{
    Engine,
    engine::{GeneralPurpose, GeneralPurposeConfig},
};
use serde::Serialize;
use serde_json::{Map, Value};

use super::catalogue::CATALOGUE;
use crate::{
    failure::{Result, told},
    json::{is_blank, whole_letters},
};

const MAX_PROMPT_BYTES: usize = 24_000;
const MAX_MEDIA: usize = 4;
const MAX_MEDIA_LETTERS: usize = 28 * 1024 * 1024;
const MAX_MEDIA_BYTES: usize = 20 * 1024 * 1024;
/// The largest whole number that JavaScript counts exactly.
const MAX_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Like the page's own check, it lets the unused bits of the last letter pass.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true),
);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Image,
    Audio,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    /// The turn of the conversation it belongs to, counted from 0.
    pub turn: u64,
    #[serde(rename = "type")]
    pub kind: MediaKind,
    /// In base64.
    pub data: String,
    pub mime_type: String,
}

impl Media {
    fn read(value: &Value) -> Option<Self> {
        let fields = value.as_object()?;
        if !has_only(fields, &["turn", "type", "data", "mimeType"]) {
            return None;
        }
        let mime_type = fields.get("mimeType")?.as_str()?;
        let kind = match (fields.get("type")?.as_str()?, mime_type) {
            ("image", "image/png" | "image/jpeg" | "image/webp") => MediaKind::Image,
            ("audio", "audio/wav" | "audio/x-wav") => MediaKind::Audio,
            _ => return None,
        };
        let data = fields.get("data")?.as_str().filter(|data| is_base64(data))?;
        let turn = integer(fields.get("turn")?)?;
        Some(Self { turn, kind, data: data.to_owned(), mime_type: mime_type.to_owned() })
    }

    pub fn bytes(&self) -> Vec<u8> {
        BASE64.decode(&self.data).unwrap_or_default()
    }

    fn length(&self) -> usize {
        self.data.len() / 4 * 3 - self.data.bytes().rev().take_while(|letter| *letter == b'=').count()
    }

    pub fn extension(&self) -> &str {
        match self.kind {
            MediaKind::Audio => "wav",
            MediaKind::Image => self.mime_type.trim_start_matches("image/"),
        }
    }
}

/// Checked by hand: the text can be many megabytes long, and it is decoded only when a model reads it.
fn is_base64(data: &str) -> bool {
    let letters = data.trim_end_matches('=');
    !data.is_empty()
        && data.len() <= MAX_MEDIA_LETTERS
        && data.len().is_multiple_of(4)
        && data.len() - letters.len() <= 2
        && letters.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'+' || letter == b'/')
}

fn has_only(fields: &Map<String, Value>, known: &[&str]) -> bool {
    fields.keys().all(|name| known.contains(&name.as_str()))
}

fn integer(value: &Value) -> Option<u64> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && (0.0..=MAX_INTEGER).contains(&number)).then_some(number as u64)
}

/// A value the page may leave out or send as null.
fn given<'a>(fields: &'a Map<String, Value>, name: &str) -> Option<&'a Value> {
    fields.get(name).filter(|value| !value.is_null())
}

/// A question for the tutor.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TutorRequest {
    pub prompt: String,
    pub max_tokens: u64,
    pub temperature: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<Vec<Media>>,
}

impl TutorRequest {
    pub fn read(value: &Value) -> Result<Self> {
        let fields = value.as_object().ok_or_else(|| told("Invalid offline tutor request."))?;
        if !has_only(fields, &["prompt", "maxTokens", "temperature", "media"]) {
            return Err(told(
                "The offline tutor accepts text only. Configure a vision or transcription model for attachments.",
            ));
        }
        let prompt = fields.get("prompt").and_then(Value::as_str);
        let prompt = prompt.filter(|prompt| !is_blank(prompt) && prompt.len() <= MAX_PROMPT_BYTES);
        let prompt = prompt.ok_or_else(|| told("Enter text under 24 KB for the offline tutor."))?;
        let max_tokens = given(fields, "maxTokens").map_or(Some(1024), integer);
        let max_tokens = max_tokens
            .filter(|count| (1..=4096).contains(count))
            .ok_or_else(|| told("Output token limit must be an integer from 1 to 4096."))?;
        let temperature = given(fields, "temperature").map_or(Some(0.7), Value::as_f64);
        let temperature = temperature
            .filter(|temperature| (0.0..=2.0).contains(temperature))
            .ok_or_else(|| told("Temperature must be from 0 to 2."))?;
        let media = fields.get("media").map(read_media).transpose()?;
        Ok(Self { prompt: prompt.to_owned(), max_tokens, temperature, media })
    }

    pub fn media(&self) -> &[Media] {
        self.media.as_deref().unwrap_or_default()
    }
}

fn read_media(value: &Value) -> Result<Vec<Media>> {
    let items = value.as_array().filter(|items| items.len() <= MAX_MEDIA);
    let items = items.ok_or_else(|| told("Attach up to four images or recordings."))?;
    let media: Option<Vec<_>> = items.iter().map(Media::read).collect();
    let media = media.ok_or_else(|| told("Offline attachments accept PNG, JPEG, WebP, or WAV data only."))?;
    if media.iter().map(Media::length).sum::<usize>() > MAX_MEDIA_BYTES {
        return Err(told("Keep offline attachments under 20 MB in total."));
    }
    Ok(media)
}

/// A question for the judge: how likely is each of the answers "0", "1", "2" and so on.
#[derive(Debug, Clone)]
pub struct LabelRequest {
    pub id: String,
    pub model: String,
    pub prompt: String,
    pub count: usize,
}

impl LabelRequest {
    pub fn read(value: &Value) -> Result<Self> {
        Self::check(value).ok_or_else(|| told("Invalid offline scoring request."))
    }

    fn check(value: &Value) -> Option<Self> {
        let fields = value.as_object()?;
        let text = |name: &str| fields.get(name).and_then(Value::as_str);
        let id = text("requestId")?;
        let model = text("modelId").filter(|model| *model == CATALOGUE.judges[0])?;
        let prompt = text("prompt")?;
        let count = integer(fields.get("labelCount")?).filter(|count| (2..=64).contains(count))?;
        let is_id = (1..=80).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
        let is_prompt = !is_blank(prompt) && !prompt.contains('\0') && prompt.len() <= MAX_PROMPT_BYTES;
        (is_id && is_prompt && has_only(fields, &["requestId", "modelId", "prompt", "labelCount"])).then(|| Self {
            id: id.to_owned(),
            model: model.to_owned(),
            prompt: prompt.to_owned(),
            count: count as usize,
        })
    }

    /// What the runner reads: how many answers there are, then the question.
    pub fn lines(&self) -> String {
        let question = Turn { role: Role::User, content: vec![Part::Text { text: self.prompt.clone() }] };
        format!("{}\n{}", self.count, line(&question))
    }
}

/// The judge's numbers, or nothing when it printed something else.
pub fn read_scores(printed: &str, count: usize) -> Option<Vec<f64>> {
    let scores: Vec<f64> = serde_json::from_str(printed).ok()?;
    (scores.len() == count && scores.iter().all(|score| score.is_finite() && *score >= 0.0)).then_some(scores)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Part {
    Text { text: String },
    Image { path: String },
    Audio { path: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct Turn {
    pub role: Role,
    pub content: Vec<Part>,
}

/// An attachment that lies in a file, for the turn it belongs to.
#[derive(Debug, Clone)]
pub struct Attachment {
    pub turn: u64,
    pub part: Part,
}

#[derive(Debug, Clone)]
pub struct Conversation {
    pub system: Option<String>,
    /// The last one is the learner's question.
    pub turns: Vec<Turn>,
}

impl Conversation {
    /// Reads the envelope with the earlier turns that the page sends, or a plain question.
    pub fn read(prompt: &str, attachments: &[Attachment]) -> Result<Self> {
        let mut conversation = match serde_json::from_str(&whole_letters(prompt)) {
            Ok(Value::Object(envelope)) if envelope.contains_key("conversation") => Self::unpack(&envelope)?,
            _ => Self { system: None, turns: vec![Turn::new(Role::User, prompt)] },
        };
        for attachment in attachments {
            let turn = usize::try_from(attachment.turn).ok().and_then(|turn| conversation.turns.get_mut(turn));
            let turn = turn.ok_or_else(|| told("Invalid attachment conversation turn."))?;
            if turn.role != Role::User {
                return Err(told("Offline attachments must belong to a user turn."));
            }
            turn.content.push(attachment.part.clone());
        }
        if conversation.turns.last().is_none_or(|last| last.role != Role::User) {
            return Err(told("The offline conversation must end with a user message."));
        }
        Ok(conversation)
    }

    fn unpack(envelope: &Map<String, Value>) -> Result<Self> {
        let system = envelope.get("system").map(Value::as_str);
        let turns = envelope.get("conversation").and_then(Value::as_array).filter(|turns| !turns.is_empty());
        let (None | Some(Some(_)), Some(turns)) = (system, turns) else {
            return Err(told("Invalid offline conversation."));
        };
        let turns = turns.iter().map(|turn| {
            let turn = turn.as_object().ok_or_else(|| told("Invalid offline conversation turn."))?;
            let role = match turn.get("role").and_then(Value::as_str) {
                Some("user") => Some(Role::User),
                Some("assistant") => Some(Role::Assistant),
                _ => None,
            };
            let turn = role.zip(turn.get("content").and_then(Value::as_str));
            turn.map(|(role, text)| Turn::new(role, text))
                .ok_or_else(|| told("Offline conversations accept user and assistant text only."))
        });
        Ok(Self {
            system: system.flatten().filter(|system| !system.is_empty()).map(str::to_owned),
            turns: turns.collect::<Result<_>>()?,
        })
    }

    /// The three lines that the runner reads: the system text or null, the earlier turns, the question.
    pub fn lines(&self) -> String {
        let (last, earlier) = self.turns.split_last().expect("a conversation has a question");
        [line(&self.system), line(&earlier), line(last)].join("\n")
    }
}

impl Turn {
    fn new(role: Role, text: &str) -> Self {
        Self { role, content: vec![Part::Text { text: text.to_owned() }] }
    }
}

fn line(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("a turn is JSON")
}

/// The answer in what the runner prints, without the parts in which a model thinks aloud.
pub fn answer_text(printed: &str) -> Result<String> {
    let response: Value =
        serde_json::from_str(printed).map_err(|_| told("The offline tutor gave an answer that Keating cannot read."))?;
    let text = match response.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter(|part| part["type"] == "text" && matches!(part["channel"].as_str(), None | Some("")))
            .filter_map(|part| part["text"].as_str())
            .collect(),
        _ => String::new(),
    };
    if is_blank(&text) {
        return Err(told("The offline tutor returned no answer. Try a shorter prompt."));
    }
    Ok(text)
}
