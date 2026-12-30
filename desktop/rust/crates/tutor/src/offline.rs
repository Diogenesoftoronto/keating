//! The tutors that run on this computer, as models like any other. The Rust version of
//! `web/src/lib/desktop-offline.ts` and `web/src/keating/desktop-offline-stream.ts`.
//!
//! They can read only a few pages, and the instructions for a lesson alone are longer. So they get instructions of
//! their own, and as much of the conversation as fits.

use std::sync::{Arc, LazyLock};

use keating_contracts::{
    learner_response,
    message::{Media, Message, Part, Role, StopReason},
    model::Model,
    openui,
    text::trim,
};
use keating_core::{
    failure::{Result, told},
    note,
    offline::{FAILED, Offline, OfflineStatus, request::TutorRequest},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    answer::Answer,
    answers::{Answers, Boxed, Live, Step},
    clock, history,
    models::KeyCheck,
    network::Key,
    trouble::{Kind, OWN_WORDS, Trouble},
};

pub const ID: &str = "desktop-offline";
pub const NAME: &str = "On this device";

const UNREADABLE: &str = "This offline tutor cannot read what you attached. Choose a model that takes pictures or \
                          recordings, or write down what is in it.";
const TOO_LONG: &str =
    "Your message is too long for an offline tutor. Send a shorter one, or choose a model of a provider.";
const LEFT_OUT: &str = "(Here was a picture or a recording that you cannot see.)";
/// As the web app asks for.
const TEMPERATURE: f64 = 0.7;
const MOST_BYTES: usize = 24_000;
const MOST_MEDIA: usize = 4;
/// About as many as a picture takes.
const TOKENS_OF_MEDIA: u64 = 300;

static MODELS: LazyLock<Arc<[Model]>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Recorded {
        models: Arc<[Model]>,
    }
    let recorded = include_str!("../../../../contract/offline-models.json");
    serde_json::from_str::<Recorded>(recorded).expect("the recorded models can be read").models
});

/// All that there are, the smallest first. See [`on_this_computer`].
pub fn models() -> Arc<[Model]> {
    MODELS.clone()
}

/// Those that can run on this computer, with what is here of each.
pub async fn on_this_computer(offline: &Offline) -> Vec<(Model, OfflineStatus)> {
    let mut found = Vec::new();
    for model in MODELS.iter() {
        match offline.status(model.id()).await {
            Ok(status) if status.available => found.push((model.clone(), status)),
            Ok(_) => {}
            Err(problem) => note!("an offline tutor cannot be looked at: {problem}"),
        }
    }
    found
}

/// Answers with the tutors on this computer, and hands every other question on.
pub struct WithOffline {
    offline: Offline,
    others: Arc<dyn Answers>,
}

impl WithOffline {
    pub fn new(offline: Offline, others: Arc<dyn Answers>) -> Self {
        Self { offline, others }
    }
}

impl Answers for WithOffline {
    fn answer<'a>(&'a self, step: Step, live: &'a mut dyn Live) -> Boxed<'a, Message> {
        if step.model.provider() != ID {
            return self.others.answer(step, live);
        }
        Box::pin(async move {
            let mut answer = Answer::new(&step.model, clock::now());
            let mut place = None;
            let outcome = match request(&step) {
                Ok(request) => {
                    let mut hear = |piece: &str| {
                        let at = *place.get_or_insert_with(|| answer.start_text());
                        answer.text(at, piece);
                        answer.take_changes().into_iter().for_each(|change| live.changed(change));
                    };
                    self.offline.answer(step.model.id(), &request, &mut hear).await
                }
                Err(refusal) => Err(refusal),
            };
            if let Some(at) = place {
                answer.end(at);
                answer.take_changes().into_iter().for_each(|change| live.changed(change));
            }
            match outcome {
                Ok(_) => answer.message_mut().set("stopReason", json!(StopReason::Stop)),
                Err(failure) => {
                    answer.fail(StopReason::Error, &failure.for_learner(FAILED));
                    answer.message_mut().set(OWN_WORDS, true);
                }
            }
            answer.into_message()
        })
    }

    fn check_key<'a>(&'a self, model: &'a Model, key: &'a Key) -> Boxed<'a, KeyCheck> {
        self.others.check_key(model, key)
    }
}

/// What went wrong with a tutor on this computer. The sentence says already what to do.
pub(crate) fn trouble(provider: &str, error: &str) -> Option<Trouble> {
    let is_missing = error.contains("ownload");
    (provider == ID).then(|| Trouble {
        kind: if is_missing { Kind::Download } else { Kind::Unknown },
        status: None,
        title: if is_missing { "This tutor is not here yet" } else { "The tutor could not answer" },
        description: error.to_owned().into(),
        recovery: if is_missing { "Your message is kept here." } else { "" }.into(),
        may_pass: false,
        pause: None,
    })
}

/// What one side said, until the other one spoke.
struct Turn {
    is_learner: bool,
    text: String,
    /// Pictures and recordings, as a request has them.
    media: Vec<Value>,
}

/// The last question, and as much of what came before as the model can read.
fn request(step: &Step) -> Result<TutorRequest> {
    let mut turns = turns(step)?;
    // A model that was asked before this one may have ended its turn with a tool.
    while turns.last().is_some_and(|turn| !turn.is_learner) {
        turns.pop();
    }
    let answer = step.max_tokens.unwrap_or(step.model.max_tokens());
    let mut room = step.model.context_window().saturating_sub(answer + tokens(&step.system));
    let mut free = MOST_MEDIA;
    let mut kept = 0;
    for turn in turns.iter_mut().rev() {
        if kept > 0 && turn.media.len() > free {
            turn.media.clear();
            add(&mut turn.text, LEFT_OUT);
        }
        let size = tokens(&turn.text) + turn.media.len() as u64 * TOKENS_OF_MEDIA;
        if kept > 0 && size > room {
            break;
        }
        room = room.saturating_sub(size);
        free = free.saturating_sub(turn.media.len());
        kept += 1;
    }
    let from = turns.len() - kept;
    let turns = turns.into_iter().skip(from).skip_while(|turn| !turn.is_learner);
    let (mut conversation, mut media) = (Vec::new(), Vec::new());
    for (at, turn) in turns.enumerate() {
        let role = if turn.is_learner { "user" } else { "assistant" };
        conversation.push(json!({ "role": role, "content": turn.text }));
        media.extend(turn.media.into_iter().map(|mut item| {
            item["turn"] = at.into();
            item
        }));
    }
    let prompt = json!({ "system": step.system, "conversation": conversation }).to_string();
    if prompt.len() > MOST_BYTES {
        return Err(told(TOO_LONG));
    }
    let temperature = step.temperature.unwrap_or(TEMPERATURE);
    let mut request = json!({ "prompt": prompt, "maxTokens": answer, "temperature": temperature });
    if !media.is_empty() {
        request["media"] = media.into();
    }
    TutorRequest::read(&request)
}

/// The conversation in plain words: without activities, tools and answers that broke off.
fn turns(step: &Step) -> Result<Vec<Turn>> {
    let question = step.messages.iter().rposition(|message| message.role() == Role::User);
    let mut turns: Vec<Turn> = Vec::new();
    for (at, message) in step.messages.iter().enumerate() {
        let is_whole = !matches!(message.stop_reason(), Some(StopReason::Error | StopReason::Aborted));
        let (mut text, mut media) = (String::new(), Vec::new());
        match message.role() {
            Role::User => {
                for part in message.parts() {
                    match part {
                        Part::Text(part) if !history::is_time_note(part) => {
                            add(&mut text, &learner_response::summary(part));
                        }
                        Part::Image(item) | Part::Audio(item) if item.is_for_model => {
                            match as_media(&step.model, matches!(part, Part::Image(_)), item) {
                                Some(item) => media.push(item),
                                None if Some(at) == question => return Err(told(UNREADABLE)),
                                None => add(&mut text, LEFT_OUT),
                            }
                        }
                        _ => {}
                    }
                }
            }
            Role::Assistant if is_whole => add(&mut text, &openui::prose(&message.texts().collect::<String>())),
            _ => {}
        }
        if text.is_empty() && media.is_empty() {
            continue;
        }
        let is_learner = message.role() == Role::User;
        match turns.last_mut().filter(|last| last.is_learner == is_learner) {
            Some(last) => {
                add(&mut last.text, &text);
                last.media.append(&mut media);
            }
            None => turns.push(Turn { is_learner, text, media }),
        }
    }
    Ok(turns)
}

fn add(text: &mut String, more: &str) {
    let more = trim(more);
    if !text.is_empty() && !more.is_empty() {
        text.push_str("\n\n");
    }
    text.push_str(more);
}

/// Nothing when the model cannot take it.
fn as_media(model: &Model, is_image: bool, item: Media) -> Option<Value> {
    let (kind, types) = match is_image {
        true => ("image", &["image/png", "image/jpeg", "image/webp"][..]),
        false => ("audio", &["audio/wav", "audio/x-wav"][..]),
    };
    let is_taken = model.takes(kind) && types.contains(&item.mime_type);
    is_taken.then(|| json!({ "type": kind, "data": item.data, "mimeType": item.mime_type }))
}

/// Rather too many than too few: a letter outside of ASCII can take a token for itself.
fn tokens(text: &str) -> u64 {
    let plain = text.bytes().filter(u8::is_ascii).count();
    (plain.div_ceil(4) + (text.len() - plain).div_ceil(2)) as u64
}

#[cfg(test)]
mod tests {
    use keating_contracts::model::ThinkingLevel;

    use super::*;

    /// A picture of so many bytes.
    fn picture(bytes: usize) -> Value {
        json!({ "type": "image", "mimeType": "image/png", "data": "aGk=".repeat(bytes.div_ceil(3)) })
    }

    /// The small tutor that reads only text, or the one that sees and hears.
    fn step(model: usize, messages: Value) -> Step {
        Step {
            model: models()[model].clone(),
            system: "You are Keating.".into(),
            messages: serde_json::from_value(messages).unwrap(),
            tools: Vec::new(),
            thinking: ThinkingLevel::Medium,
            max_tokens: None,
            temperature: None,
            session: "lesson".into(),
        }
    }

    fn learner(content: impl Into<Value>) -> Value {
        json!({ "role": "user", "content": content.into() })
    }

    fn tutor(text: &str) -> Value {
        json!({ "role": "assistant", "content": [{ "type": "text", "text": text }], "stopReason": "stop" })
    }

    /// What the tutor reads of these messages: the sides, and what they said.
    fn read(model: usize, messages: Value) -> Result<(Vec<(String, String)>, TutorRequest)> {
        let request = request(&step(model, messages))?;
        let prompt: Value = serde_json::from_str(&request.prompt).unwrap();
        assert_eq!(prompt["system"], "You are Keating.");
        let turn = |turn: &Value| (turn["role"].as_str().unwrap().into(), turn["content"].as_str().unwrap().into());
        Ok((prompt["conversation"].as_array().unwrap().iter().map(turn).collect(), request))
    }

    #[test]
    fn the_conversation_is_told_in_plain_words() {
        let report = "<keating-learner-response version=\"1\">{\"version\":1,\"kind\":\"openui-action\",\"review\":\
                      {\"title\":\"Tides\",\"summary\":\"1 of 2 right\",\"items\":[]}}</keating-learner-response>";
        let mut failed = tutor("Half an ans");
        failed["stopReason"] = "aborted".into();
        let mut uses_tool = tutor("Let me look.");
        uses_tool["content"].as_array_mut().unwrap().push(json!({ "type": "toolCall", "id": "1", "name": "goals" }));
        let messages = json!([
            learner(json!([
                { "type": "text", "text": "[Keating time note: sent Monday; first message in this conversation.]" },
                { "type": "text", "text": "Why are there tides?" },
            ])),
            tutor("The Moon pulls.\n\n```openui\nroot = Quiz(\"Tides\")\n```\n"),
            learner(report),
            failed,
            learner("Go on."),
            tutor("```openui\nroot = Quiz(\"Tides\")\n```"),
            learner("Thanks!"),
            uses_tool,
            { "role": "toolResult", "toolCallId": "1", "content": [{ "type": "text", "text": "No goals." }] },
        ]);
        let (conversation, request) = read(0, messages).unwrap();
        let expected = [
            ("user", "Why are there tides?"),
            ("assistant", "The Moon pulls."),
            ("user", "Tides\n1 of 2 right\n\nGo on.\n\nThanks!"),
        ];
        assert_eq!(conversation, expected.map(|(role, text)| (role.to_owned(), text.to_owned())));
        assert_eq!((request.max_tokens, request.temperature, request.media.is_none()), (1024, 0.7, true));
    }

    #[test]
    fn as_much_is_told_as_there_is_room_for() {
        let long = |name: &str| format!("{name} {}", "tide ".repeat(400));
        let mut messages: Vec<_> = (0..20)
            .flat_map(|at| [learner(long(&format!("Question {at}"))), tutor(&long(&format!("Answer {at}")))])
            .collect();
        messages.push(learner("And the last one?"));
        let (conversation, _) = read(0, messages.clone().into()).unwrap();
        assert_eq!(conversation.last().unwrap().1, "And the last one?");
        assert_eq!(conversation[0].0, "user", "it begins with the learner");
        let size: u64 = conversation.iter().map(|(_, text)| tokens(text)).sum();
        assert!((1_500..=3_072).contains(&size), "{size}");

        // The question itself always goes, as long as the program takes it.
        let (conversation, _) = read(0, json!([tutor("Hello!"), learner("tide ".repeat(4_000))])).unwrap();
        assert_eq!(conversation.len(), 1);
        assert_eq!(read(0, json!([learner("tide ".repeat(5_000))])).unwrap_err().to_string(), TOO_LONG);
    }

    #[test]
    fn pictures_and_recordings_go_to_a_tutor_that_takes_them() {
        let recording = json!({ "type": "audio", "mimeType": "audio/wav", "data": "aGk=" });
        let kept = json!({ "type": "audio", "mimeType": "audio/webm", "data": "aGk=", "sendToModel": false });
        let shown = |parts: &[&Value]| learner(json!([&[&json!({ "type": "text", "text": "Look." })], parts].concat()));
        let small = picture(3);

        let (conversation, request) =
            read(1, json!([shown(&[&small, &kept]), tutor("I see."), shown(&[&small, &recording])])).unwrap();
        assert_eq!(conversation[0].1, "Look.");
        let media: Vec<_> = request.media().iter().map(|item| (item.turn, item.mime_type.as_str())).collect();
        assert_eq!(media, [(0, "image/png"), (2, "image/png"), (2, "audio/wav")]);

        // One that only reads is told of an older one, and refuses a new one.
        let (conversation, request) = read(0, json!([shown(&[&small]), tutor("I see."), learner("And?")])).unwrap();
        assert_eq!(conversation[0].1, format!("Look.\n\n{LEFT_OUT}"));
        assert!(request.media.is_none());
        assert_eq!(read(0, json!([shown(&[&small])])).unwrap_err().to_string(), UNREADABLE);
        assert_eq!(read(2, json!([shown(&[&recording])])).unwrap_err().to_string(), UNREADABLE);
        // Not so when the learner went on without it.
        assert!(read(0, json!([shown(&[&small]), learner("Then without the picture.")])).is_ok());

        // The program takes four. The newest ones count.
        let one = shown(&[&small]);
        let two = shown(&[&small, &small]);
        let (conversation, request) = read(1, json!([one, tutor("1"), two, tutor("2"), two])).unwrap();
        assert_eq!(request.media().iter().map(|item| item.turn).collect::<Vec<_>>(), [2, 2, 4, 4]);
        assert!(conversation[0].1.ends_with(LEFT_OUT) && !conversation[2].1.ends_with(LEFT_OUT));
    }

    #[test]
    fn a_tutor_that_is_not_here_yet_can_be_downloaded() {
        let trouble = |provider, error| trouble(provider, error).map(|trouble| trouble.kind);
        assert_eq!(trouble(ID, keating_core::offline::MISSING), Some(Kind::Download));
        assert_eq!(trouble(ID, keating_core::offline::DAMAGED), Some(Kind::Download));
        // What the older app wrote into a lesson.
        let older = "Download the offline tutor in Settings → Providers & Models before sending.";
        assert_eq!(trouble(ID, older), Some(Kind::Download));
        assert_eq!(trouble(ID, "The offline tutor returned no answer. Try a shorter prompt."), Some(Kind::Unknown));
        assert_eq!(trouble("openai", "Download it."), None);
    }
}
