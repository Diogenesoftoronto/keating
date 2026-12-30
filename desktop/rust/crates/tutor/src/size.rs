//! How many tokens a request takes, near enough to leave room for the answer.

use keating_contracts::{
    message::{Message, Part, Role, StopReason},
    text::length,
};

use crate::ask::Ask;

const LETTERS_PER_TOKEN: usize = 4;
const LETTERS_PER_PICTURE: usize = 4800;
/// Kept free, because the estimate can be too low.
const RESERVE: u64 = 4096;

/// The limit for an answer: what the caller or the model allows, but no more than fits beside the question.
pub fn room_for_answer(ask: &Ask, wanted: u64) -> u64 {
    let window = ask.model.context_window();
    if window == 0 {
        return wanted.max(1);
    }
    wanted.min(window.saturating_sub(question(ask) + RESERVE).max(1))
}

/// Counts from the last answer whose provider told how large the conversation was.
fn question(ask: &Ask) -> u64 {
    let mut latest = i64::MIN;
    let mut known = None;
    for (at, message) in ask.messages.iter().enumerate() {
        let time = message.timestamp().unwrap_or_default();
        let is_whole = !matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted));
        if message.role() == Role::Assistant && time >= latest && is_whole {
            let size = message.usage().map_or(0, |usage| match usage.total_tokens {
                0 => usage.input + usage.output + usage.cache_read + usage.cache_write,
                total => total,
            });
            known = Some((at + 1, size)).filter(|(_, size)| *size > 0).or(known);
        }
        latest = latest.max(time);
    }
    let (from, size) = known.unwrap_or_else(|| {
        let tools =
            if ask.tools.is_empty() { 0 } else { length(&serde_json::to_string(ask.tools).unwrap_or_default()) };
        (0, tokens(length(ask.system)) + tokens(tools))
    });
    size + ask.messages[from..].iter().map(|message| tokens(letters(message))).sum::<u64>()
}

fn tokens(letters: usize) -> u64 {
    letters.div_ceil(LETTERS_PER_TOKEN) as u64
}

fn letters(message: &Message) -> usize {
    let of_part = |part| match part {
        Part::Text(text) | Part::Thinking(text) => length(text),
        Part::ToolCall(call) => length(call.name) + length(&call.arguments.to_string()),
        Part::Image(_) | Part::Audio(_) | Part::Other(_) => LETTERS_PER_PICTURE,
    };
    message.parts().map(of_part).sum()
}
