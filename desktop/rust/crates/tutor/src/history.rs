//! What a model reads of a conversation, and how one goes on after an answer
//! that broke off. The Rust version of `web/src/keating/flue/model-messages.ts`
//! and `web/src/hooks/session-recovery.ts`.

use jiff::{Timestamp, tz::TimeZone};
use keating_contracts::{
    message::{Media, Message, Part, Role, StopReason},
    number::round,
    passage_quote,
    review_notice::{self, Notice},
};
use serde_json::{Value, json};

/// Earlier times are made up, or come from tests.
const EARLIEST: i64 = 1_577_836_800_000; // 2020-01-01
const MINUTE: i64 = 60_000;
/// A shorter pause means nothing for the lesson.
const NOTABLE_PAUSE: i64 = 30 * MINUTE;
const TIME_NOTE: &str = "[Keating time note: ";

/// The conversation without what is only for the learner's eyes, and with a note
/// where time has passed. Earlier messages come out the same every time, so that
/// a provider can keep what it has read.
pub fn for_model(messages: &[Message], zone: &TimeZone) -> Vec<Message> {
    let mut history: Vec<Message> = Vec::with_capacity(messages.len());
    let mut latest = None;
    // The place and the words of a learner's message whose answer was withheld. Sent again, it is the same turn.
    let mut refused: Option<(usize, Vec<Value>)> = None;
    let mut last_words = None;
    for message in messages {
        let time = message.timestamp().or_else(|| written_time(message)).filter(|time| *time >= EARLIEST);
        let note = time.filter(|_| message.role() == Role::User).and_then(|time| time_note(time, latest, zone));
        latest = time.or(latest);
        if is_withheld(message) {
            refused = last_words.clone().map(|words| (history.len() - 1, words));
            continue;
        }
        let refused = refused.take();
        let words = match message.role() {
            Role::User => {
                let mut read = as_read(message);
                let words = pieces(&read);
                if let Some(note) = note {
                    read.content_mut().insert(0, Part::Text(&note).into());
                }
                history.push(read);
                Some(words)
            }
            Role::Assistant => {
                history.push(without_notices(message));
                None
            }
            Role::ToolResult => {
                history.push(message.clone());
                None
            }
            Role::Other => continue,
        };
        if let (Some((at, before)), Some(words)) = (refused, &words)
            && at + 2 == history.len()
            && before == *words
        {
            history.remove(at);
        }
        last_words = words;
    }
    history
}

/// Some entries of an app keep their time as a text.
fn written_time(message: &Message) -> Option<i64> {
    message.get("timestamp").as_str()?.parse::<Timestamp>().ok().map(Timestamp::as_millisecond)
}

fn pieces(message: &Message) -> Vec<Value> {
    match message.get("content") {
        Value::Array(parts) => parts.clone(),
        _ => message.parts().map(Value::from).collect(),
    }
}

/// The learner's message with the files of an older session and with quotes as reference material.
fn as_read(message: &Message) -> Message {
    if message.get("role") == "user-with-attachments" {
        let mut parts: Vec<Value> = pieces(message);
        for file in message.attachments() {
            if file.is_image {
                let media = Media { mime_type: file.mime_type, data: file.data, file_name: None, is_for_model: true };
                parts.push(Part::Image(media).into());
            } else if let Some(text) = file.extracted_text {
                parts.push(Part::Text(&format!("\n\n[Document: {}]\n{text}", file.file_name)).into());
            }
        }
        let mut read = Message::sent([], message.timestamp().unwrap_or_default());
        read.set("content", parts);
        return read;
    }
    with_texts(message, |text| passage_quote::for_model(text).into_owned())
}

/// Marks for the learner are no words of the tutor.
fn without_notices(message: &Message) -> Message {
    with_texts(message, |text| review_notice::strip(text).into_owned())
}

fn with_texts(message: &Message, change: impl Fn(&str) -> String) -> Message {
    let mut message = message.clone();
    if let Some(text) = message.get("content").as_str().map(&change) {
        message.set("content", text);
        return message;
    }
    if message.get("content").is_array() {
        for part in message.content_mut().iter_mut().filter(|part| part["type"] == "text") {
            if let Some(text) = part["text"].as_str().map(&change) {
                part["text"] = text.into();
            }
        }
    }
    message
}

/// Whether Keating held this answer back and says so in its place. For a model it would look like words of the tutor.
fn is_withheld(message: &Message) -> bool {
    message.role() == Role::Assistant
        && message.tool_calls().next().is_none()
        && message.texts().next().and_then(review_notice::parse).is_some_and(|(notice, _)| notice == Notice::Withheld)
}

/// The note on a learner's message that opens a conversation or follows a long pause.
pub fn time_note(sent: i64, before: Option<i64>, zone: &TimeZone) -> Option<String> {
    let pause = before.map(|before| sent - before);
    if pause.is_some_and(|pause| pause < NOTABLE_PAUSE) {
        return None;
    }
    let when = Timestamp::from_millisecond(sent).ok()?.to_zoned_datetime(zone.clone());
    let when = when.strftime("%A, %B %-d, %Y at %-I:%M %p %Z");
    let since = match pause {
        Some(pause) => format!("{} after the previous message", in_words(pause)),
        None => "first message in this conversation".to_owned(),
    };
    Some(format!("{TIME_NOTE}sent {when}; {since}.]"))
}

pub(crate) fn is_time_note(text: &str) -> bool {
    text.starts_with(TIME_NOTE)
}

fn in_words(pause: i64) -> String {
    let minutes = round(pause as f64 / MINUTE as f64);
    let hours = round(minutes / 60.0);
    let days = round(hours / 24.0);
    match minutes {
        _ if minutes < 90.0 => format!("{minutes} minutes"),
        _ if hours < 36.0 => format!("{hours} hours"),
        _ if days < 14.0 => format!("{days} days"),
        _ if days < 60.0 => format!("{} weeks", round(days / 7.0)),
        _ if days < 730.0 => format!("{} months", round(days / 30.44)),
        _ => format!("{} years", round(days / 365.25)),
    }
}

/// Whether the learner can have this answer written again.
pub fn is_retryable(message: &Message) -> bool {
    let has_failed = matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted));
    message.role() == Role::Assistant && (has_failed || is_withheld(message))
}

/// The conversation without the failed answers at its end, to ask once more.
/// Nothing when the last answer is whole or when there is no question.
pub fn for_retry(messages: &[Message]) -> Option<Vec<Message>> {
    messages.last().filter(|last| is_retryable(last))?;
    let is_step = |message: &Message| message.role() != Role::Other && !is_retryable(message);
    let last = messages.iter().rposition(is_step)?;
    if messages[last].role() == Role::Assistant {
        return None;
    }
    let kept = messages.iter().enumerate().filter(|(at, message)| *at <= last || !is_retryable(message));
    let kept: Vec<_> = kept.map(|(_, message)| message.clone()).collect();
    kept.iter().any(|message| message.role() == Role::User).then_some(kept)
}

/// An answer that is still arriving, as it is saved: if Keating ends now, it stays as an unfinished one.
pub fn interrupted(mut draft: Message) -> Message {
    draft.set("stopReason", json!(StopReason::Aborted));
    draft.set("errorMessage", "The response was interrupted before it finished. Retry to generate it again.");
    draft
}

#[cfg(test)]
mod tests {
    use keating_cases::{gives, hold};

    use super::*;

    fn zone(name: Option<String>) -> TimeZone {
        name.map_or(TimeZone::UTC, |name| TimeZone::get(&name).unwrap())
    }

    #[test]
    fn a_model_reads_what_it_reads_in_the_web_app() {
        hold("model-messages", |call, args, _| match call {
            // The function without notes on time: here every message is from before such notes.
            "toModelMessages" => gives(for_model(&args.get::<Vec<Message>>(0), &TimeZone::UTC)),
            "toModelMessagesWithTime" => gives(for_model(&args.get::<Vec<Message>>(0), &zone(args.get(1)))),
            "learnerTimeNote" => gives(time_note(args.get(0), args.get(1), &zone(args.get(2)))),
            _ => panic!("{call} is not written in Rust"),
        });
    }

    #[test]
    fn a_conversation_goes_on_as_in_the_web_app() {
        hold("session-recovery", |call, args, _| match call {
            "prepareMessagesForRetry" => gives(for_retry(&args.get::<Vec<Message>>(0))),
            "isRetryableAssistantMessage" => {
                gives(args.get::<Option<Message>>(0).is_some_and(|last| is_retryable(&last)))
            }
            "messagesForSessionSnapshot" => {
                let mut messages: Vec<Message> = args.get(0);
                let draft = args.get::<Option<Message>>(1).filter(|draft| draft.role() == Role::Assistant);
                let interrupted = draft.is_some();
                messages.extend(draft.map(super::interrupted));
                gives(json!({ "messages": messages, "interrupted": interrupted }))
            }
            _ => panic!("{call} is not written in Rust"),
        });
    }
}
