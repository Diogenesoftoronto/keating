//! Short rounds in a language: translate, put words in order, listen, speak.

use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

use super::is_safe_address;
use crate::{
    fields::{Fields, any_text, are_distinct, id, record, some, text},
    question::Choice,
    text,
};

const MAX_WORDS: usize = 24;

#[derive(Debug, Clone, PartialEq)]
pub struct LanguagePractice {
    pub id: String,
    pub title: String,
    /// The language to learn, such as `French` or `fr-FR`.
    pub language: String,
    pub rounds: Vec<Round>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Round {
    pub id: String,
    pub prompt: String,
    pub hint: Option<String>,
    pub task: RoundTask,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RoundTask {
    Translation {
        text: String,
        accepted: Vec<String>,
    },
    /// Words to put in order. `order` names them in the right one.
    WordOrder {
        words: Vec<Choice>,
        order: Vec<String>,
    },
    Listening {
        text: String,
        accepted: Vec<String>,
        audio: Audio,
    },
    /// Practice only: a recording stays on the device and gets no grade.
    Pronunciation {
        text: String,
        audio: Audio,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Audio {
    pub url: Option<String>,
    /// Where the recording comes from.
    pub credit_url: Option<String>,
}

impl LanguagePractice {
    pub(super) fn read(fields: &Fields) -> Option<Self> {
        let practice = Self {
            id: fields.get("id", id)?,
            title: fields.get("title", text(512))?,
            language: fields.get("language", text(128))?,
            rounds: fields.get("rounds", some(16, Round::read))?,
        };
        are_distinct(practice.rounds.iter().map(|round| round.id.as_str())).then_some(practice)
    }
}

impl Round {
    fn read(value: &Value) -> Option<Self> {
        let audio = |fields: &Fields| {
            let address = |name| fields.maybe(name, |value| any_text(4096)(value).filter(|address| is_audio(address)));
            Some(Audio { url: address("referenceAudioUrl")?, credit_url: address("audioCreditUrl")? })
        };
        record(value, |fields| {
            let accepted = || fields.get("acceptedAnswers", some(16, text(2048)));
            let words = || fields.get("text", text(2048));
            Some(Self {
                id: fields.get("id", id)?,
                prompt: fields.get("prompt", text(1024))?,
                hint: fields.maybe("hint", text(1024))?,
                task: match fields.raw("kind")?.as_str()? {
                    "translation" => RoundTask::Translation { text: words()?, accepted: accepted()? },
                    "listening" => {
                        RoundTask::Listening { text: words()?, accepted: accepted()?, audio: audio(fields)? }
                    }
                    "pronunciation" => RoundTask::Pronunciation { text: words()?, audio: audio(fields)? },
                    "word-order" => {
                        let word = |value: &Value| Choice::read(value).filter(|word| text::length(&word.label) <= 128);
                        let words = fields.get("tokens", some(MAX_WORDS, word))?;
                        let order = fields.get("correctOrder", some(MAX_WORDS, id))?;
                        let is_whole = words.len() == order.len()
                            && order.iter().all(|id| words.iter().any(|word| word.id == *id))
                            && are_distinct(words.iter().map(|word| word.id.as_str()))
                            && are_distinct(order.iter().map(String::as_str));
                        is_whole.then_some(RoundTask::WordOrder { words, order })?
                    }
                    _ => return None,
                },
            })
        })
    }

    /// Whether this is a right answer. For spoken words it never is: nobody listened.
    pub fn accepts(&self, answer: &str) -> bool {
        let answer = plain(answer);
        match &self.task {
            RoundTask::Translation { accepted, .. } | RoundTask::Listening { accepted, .. } => {
                accepted.iter().any(|accepted| plain(accepted) == answer)
            }
            RoundTask::WordOrder { words, order } => {
                let label = |id: &String| words.iter().find(|word| word.id == *id).map(|word| word.label.as_str());
                plain(&order.iter().filter_map(label).collect::<Vec<_>>().join(" ")) == answer
            }
            RoundTask::Pronunciation { .. } => false,
        }
    }

    pub fn is_spoken(&self) -> bool {
        matches!(self.task, RoundTask::Pronunciation { .. })
    }
}

/// A file of Keating itself, or a page on the web.
fn is_audio(address: &str) -> bool {
    let is_own = address.starts_with('/') && !address.starts_with("//") && !address.contains(['\\', '?', '#']);
    is_own || (is_safe_address(address) && !address.starts_with("artifact:"))
}

/// An answer without what does not matter: case, spaces, marks at its ends.
pub fn plain(answer: &str) -> String {
    let answer = text::trim(&answer.nfc().collect::<String>()).to_lowercase().replace(['‘', '’'], "'");
    let answer = answer.split(text::is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    let answer = answer.trim_start_matches(['¡', '¿']).trim_end_matches(['.', '!', '?']);
    text::trim(answer).to_owned()
}
