//! The protocols that model providers speak. Each one is two pure steps, so
//! that both can be held to recorded exchanges: a question becomes a request,
//! and the bytes that come back become an answer.

use keating_contracts::{
    message::{Message, Part, StopReason},
    model::Model,
    text,
};
use keating_core::failure::{Result, told};
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, HeaderMap, HeaderName, HeaderValue, USER_AGENT};
use serde_json::Value;

use crate::{
    answer::{Answer, Change},
    ask::Ask,
    json,
    sse::{self, Decode},
};

mod anthropic;
mod bedrock;
mod completions;
mod google;
mod history;
mod mistral;
mod responses;

/// What goes over the network. The key is in the headers, marked so that no
/// debug output shows it.
#[derive(Debug, Clone)]
pub struct Request {
    pub url: String,
    pub headers: HeaderMap,
    pub body: Value,
}

trait Protocol: Sync {
    /// The headers that say who asks.
    fn sign(&self, headers: &mut HeaderMap, key: Option<&str>) -> Result<()> {
        sign(headers, AUTHORIZATION, "Bearer ", key)
    }

    fn request(&self, ask: &Ask, key: Option<&str>) -> Result<Request>;

    fn decoder(&self) -> Box<dyn Decode> {
        Box::new(sse::Decoder::default())
    }

    fn reader(&self, ask: &Ask) -> Box<dyn Read>;
}

/// Reads the events of one answer.
trait Read: Send {
    /// Takes the next event. An error ends the answer; it is what the provider said.
    fn event(&mut self, answer: &mut Answer, event: &sse::Event) -> Result<(), String>;

    /// Closes what is open, and finds out whether anything is missing.
    fn end(&mut self, answer: &mut Answer) -> Result<(), String>;

    /// Adds what this reader kept aside to an answer that broke off.
    fn give_up(&mut self, _answer: &mut Answer) {}

    /// The answer's message for a refused request: its status and what came with it.
    fn refusal(&self, status: u16, body: &str) -> String;
}

fn protocol(model: &Model) -> Result<&'static dyn Protocol> {
    Ok(match model.api() {
        "openai-completions" => &completions::Completions,
        "anthropic-messages" => &anthropic::Messages,
        "google-generative-ai" => &google::Gemini,
        "openai-responses" => &responses::Responses,
        "mistral-conversations" => &mistral::Conversations,
        "bedrock-converse-stream" => &bedrock::Converse,
        _ => return Err(told(CANNOT_SPEAK)),
    })
}

pub(crate) const CANNOT_SPEAK: &str = "Keating cannot speak with this model's provider yet. Choose another model.";

/// Makes the request that asks a model.
pub fn request(ask: &Ask, key: Option<&str>) -> Result<Request> {
    let recordings = ask.messages.iter().flat_map(Message::parts).filter_map(|part| match part {
        Part::Audio(recording) if recording.is_for_model => Some(recording.mime_type),
        _ => None,
    });
    if recordings.into_iter().any(|kind| !can_hear(ask.model, kind)) {
        return Err(told(
            "This model cannot listen to your recording. Choose a model that hears, or send what you said as text. \
             The recording stays in the lesson.",
        ));
    }
    protocol(ask.model)?.request(ask, key)
}

/// Whether this app knows the model's protocol and its whole address.
pub fn speaks(model: &Model) -> bool {
    protocol(model).is_ok() && !model.base_url().is_empty() && !model.base_url().contains('{')
}

/// Only the headers of a request to this provider, to ask it something else than for an answer.
pub(crate) fn key_headers(model: &Model, key: &str) -> Result<HeaderMap> {
    let mut headers = headers(model, &[]);
    protocol(model)?.sign(&mut headers, Some(key))?;
    Ok(headers)
}

/// Whether the model's provider takes recordings of this kind.
pub fn can_hear(model: &Model, mime_type: &str) -> bool {
    let kind = mime_type.split(';').next().unwrap_or_default().trim().to_lowercase();
    let kind = kind.strip_prefix("audio/").unwrap_or_default();
    match model.api() {
        "openai-completions" => ["wav", "x-wav", "mpeg", "mp3"].contains(&kind),
        "google-generative-ai" => {
            ["wav", "x-wav", "mpeg", "mp3", "aac", "flac", "ogg", "webm", "mp4", "aiff"].contains(&kind)
        }
        _ => false,
    }
}

/// An answer on its way from the bytes of a response to a message.
pub struct Incoming {
    answer: Answer,
    decoder: Box<dyn Decode>,
    reader: Box<dyn Read>,
}

impl Incoming {
    pub fn new(ask: &Ask, now: i64) -> Result<Self> {
        let protocol = protocol(ask.model)?;
        Ok(Self { answer: Answer::new(ask.model, now), decoder: protocol.decoder(), reader: protocol.reader(ask) })
    }

    /// Takes bytes that may be cut anywhere. An error is the text for the failed answer.
    pub fn feed(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.decoder.feed(bytes).iter().try_for_each(|event| self.reader.event(&mut self.answer, event))
    }

    /// The response has ended.
    pub fn end(&mut self) -> Result<(), String> {
        self.decoder.rest().iter().try_for_each(|event| self.reader.event(&mut self.answer, event))?;
        self.reader.end(&mut self.answer)
    }

    /// What changed since this was asked last. Ask also after an error: something may have come before it.
    pub fn take_changes(&mut self) -> Vec<Change> {
        self.answer.take_changes()
    }

    pub fn refusal(&self, status: u16, body: &str) -> String {
        self.reader.refusal(status, body)
    }

    /// Ends an answer that broke off, and gives what there is of it.
    pub fn fail(mut self, reason: StopReason, sentence: &str) -> Message {
        self.reader.give_up(&mut self.answer);
        self.answer.fail(reason, sentence);
        self.answer.into_message()
    }

    pub fn message(self) -> Message {
        self.answer.into_message()
    }
}

/// The headers of every request, and those that the model's entry asks for. Only its address says who gets the request.
fn headers(model: &Model, own: &[(&'static str, &str)]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    headers.insert(USER_AGENT, HeaderValue::from_static("Keating"));
    let of_model = model.get("headers").as_object().into_iter().flatten();
    let of_model = of_model.filter_map(|(name, value)| Some((name.as_str(), value.as_str()?)));
    for (name, value) in own.iter().copied().chain(of_model) {
        if let (Ok(name), Ok(value)) = (HeaderName::try_from(name), HeaderValue::try_from(value))
            && name != HOST
        {
            headers.insert(name, value);
        }
    }
    headers
}

/// Adds the key, unless the model's own headers already say who asks.
fn sign(headers: &mut HeaderMap, name: HeaderName, scheme: &str, key: Option<&str>) -> Result<()> {
    let is_signed = [AUTHORIZATION, HeaderName::from_static("cf-aig-authorization"), name.clone()]
        .iter()
        .any(|name| headers.get(name).is_some_and(|value| !value.is_empty()));
    let Some(key) = key.map(str::trim).filter(|key| !key.is_empty()) else {
        return if is_signed { Ok(()) } else { Err(told(NO_KEY)) };
    };
    let mut value = HeaderValue::try_from(format!("{scheme}{key}")).map_err(|_| told(BROKEN_KEY))?;
    value.set_sensitive(true);
    headers.insert(name, value);
    Ok(())
}

const NO_KEY: &str = "Authentication error: there is no key or sign-in for this provider. Open Settings, connect it, \
                      then try this message again.";
const BROKEN_KEY: &str = "Authentication error: the key for this provider holds letters that no key has. Enter it \
                          again in Settings.";

/// The provider's own address with the path of a request.
fn url(model: &Model, path: &str) -> String {
    format!("{}/{path}", model.base_url().trim_end_matches('/'))
}

/// A model's id as one step of a path, whatever letters it has.
fn in_path(id: &str) -> String {
    let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte);
    let step = |byte| if is_plain(byte) { char::from(byte).to_string() } else { format!("%{byte:02X}") };
    id.bytes().map(step).collect()
}

/// What a provider said when it refused, in the form of the OpenAI and
/// Anthropic libraries, from which the rest of Keating reads the kind of failure.
fn refusal(status: u16, error: &Value, page: &str) -> String {
    match said(error).or_else(|| (error.is_null() && !page.trim().is_empty()).then(|| cut(page))) {
        Some(said) => format!("{status} {said}"),
        None => format!("{status} status code (no body)"),
    }
}

/// The same for OpenAI, whose error is one field of the body. All of the error is shown when its sentence is not
/// all it says. Gives the error too.
fn openai_refusal(status: u16, body: &str, prefix: &str) -> (String, Value) {
    let mut whole: Value = serde_json::from_str(body).unwrap_or_default();
    let error = whole.get_mut("error").map(Value::take).unwrap_or_default();
    let said = refusal(status, &error, if whole.is_null() { body } else { "" });
    let all = error.to_string();
    let is_object = error.as_object().is_some_and(|fields| !fields.is_empty());
    let has_more = is_object && !said.contains(&all);
    let said = match (prefix, has_more) {
        ("", true) => format!("{status}: {}", cut(&all)),
        ("", false) => said,
        (_, true) => format!("{prefix} ({status}): {}", cut(&all)),
        (_, false) => format!("{prefix} ({status}): {said}"),
    };
    (said, error)
}

/// The sentence in a provider's error, or all of it when it has none.
fn said(error: &Value) -> Option<String> {
    match &error["message"] {
        Value::String(message) if !message.is_empty() => Some(message.clone()),
        Value::Object(_) | Value::Array(_) => Some(error["message"].to_string()),
        _ if is_there(error) => Some(error.to_string()),
        _ => None,
    }
}

/// What JavaScript takes for true.
fn is_there(value: &Value) -> bool {
    !matches!(value, Value::Null | Value::Bool(false)) && value != "" && value.as_f64() != Some(0.0)
}

/// Providers sometimes answer with whole pages.
fn cut(text: &str) -> String {
    const MOST: usize = 4000;
    match text::length(text).checked_sub(MOST) {
        Some(more @ 1..) => format!("{}... [truncated {more} chars]", text::cut(text, MOST)),
        _ => text.to_owned(),
    }
}

/// An id of plain letters, as most providers want it, and not too long.
fn plain_id(id: &str, most: usize) -> String {
    let plain = |letter: char| if letter.is_ascii_alphanumeric() || "_-".contains(letter) { letter } else { '_' };
    id.chars().map(plain).take(most).collect()
}

/// For an answer that ended for a reason that is no good one.
fn stopped(answer: &Answer) -> String {
    format!("Provider stopped with: {}", answer.message().get("rawStopReason").as_str().unwrap_or("?"))
}

/// Reads one event as JSON.
fn data(event: &sse::Event) -> Result<Value, String> {
    json::parse(&event.data).map_err(|_| "The provider sent something that is not JSON. Try again.".to_owned())
}
