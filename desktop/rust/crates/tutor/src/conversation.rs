//! A lesson: the learner asks, the tutor answers, uses its tools, and goes on
//! until it has nothing more to do.

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use jiff::tz::TimeZone;
use keating_contracts::{
    message::{Message, Role, StopReason, ToolCall},
    model::{Model, ThinkingLevel},
};
use keating_core::failure::{Result, told};
use serde_json::{Value, json};
use tokio::{runtime::Handle, select, sync::mpsc};
use tokio_util::sync::CancellationToken;

use crate::{
    answer::Change,
    answers::{Answers, Boxed, Live, Step},
    arguments, clock, history, network, offline,
    tool::{Call, Outcome, Tool, Trust},
    trouble::{Kind, Trouble},
};

/// How often a tutor may use tools and think again before it must have answered.
const MOST_ROUNDS: usize = 40;
const TOO_MANY_ROUNDS: &str = "The tutor used its tools 40 times without finishing its answer, so Keating stopped it. \
                               Ask again, or ask for one step at a time.";
const OWN_FAULT: &str = "Keating ran into a problem of its own while the tutor was answering. Try again.";
const STOPPED: &str = "Response stopped";

/// What the tutor brings to a turn.
#[derive(Clone, Default)]
pub struct Brief {
    /// The system prompt.
    pub system: String,
    /// The one for a small model on this computer. It can neither read so much nor use tools.
    pub short: String,
    pub tools: Vec<Arc<dyn Tool>>,
}

/// Prepares the tutor. It is asked at the beginning of each turn, so that the
/// tutor knows what the learner did since the last one.
pub trait Desk: Send + Sync {
    fn brief(&self) -> Boxed<'_, Result<Brief>>;
}

impl Desk for Brief {
    fn brief(&self) -> Boxed<'_, Result<Brief>> {
        Box::pin(async { Ok(self.clone()) })
    }
}

/// What a conversation needs to begin, or to go on with the messages of a saved session.
pub struct Setup {
    /// Where the work is done. The caller, a window for example, need not run there.
    pub runtime: Handle,
    pub session: String,
    pub messages: Vec<Message>,
    pub model: Model,
    pub thinking: ThinkingLevel,
    pub answers: Arc<dyn Answers>,
    pub desk: Arc<dyn Desk>,
}

/// What a screen hears, in the order in which it happens.
#[derive(Debug, Clone)]
pub enum Event {
    /// The tutor began to work on the learner's message.
    Working,
    /// A message was added: one of the learner, or what a tool gave back.
    Added(Message),
    /// An answer begins, still empty.
    Answering(Message),
    /// The answer changed. [`Change::apply`] makes the same change in a copy of it.
    Changed(Change),
    /// The provider could not answer now. It is asked again after the pause.
    Waiting(Trouble, Duration),
    /// The whole answer, or what there is of it: its stop reason says which. It takes the place of the changing one.
    Answered(Message),
    /// A tool began. What it gives back is added later, with the same id.
    ToolStarted { id: String, name: String, arguments: Value },
    /// Only this many messages are left, because the learner asks for another answer.
    Rewound(usize),
    /// The tutor is done, and what went wrong if the last answer is not whole.
    Resting(Option<Trouble>),
}

/// A handle on a lesson. It is cheap to clone, and can be used from any thread.
#[derive(Clone)]
pub struct Conversation(Arc<Lesson>);

struct Lesson {
    runtime: Handle,
    session: String,
    answers: Arc<dyn Answers>,
    desk: Arc<dyn Desk>,
    state: Mutex<State>,
}

struct State {
    messages: Vec<Message>,
    /// The answer that is arriving.
    draft: Option<Message>,
    /// What the learner sent while the tutor was busy.
    waiting: Vec<Message>,
    /// Stops the tutor. Nothing while it rests.
    stop: Option<CancellationToken>,
    model: Model,
    thinking: ThinkingLevel,
    listeners: Vec<mpsc::UnboundedSender<Event>>,
}

impl State {
    fn tell(&mut self, event: Event) {
        self.listeners.retain(|listener| listener.send(event.clone()).is_ok());
    }

    fn add(&mut self, message: Message) {
        self.messages.push(message.clone());
        self.tell(Event::Added(message));
    }

    fn add_answer(&mut self, message: Message) {
        self.messages.push(message.clone());
        self.tell(Event::Answered(message));
    }

    fn take_waiting(&mut self) -> bool {
        let waiting = std::mem::take(&mut self.waiting);
        let has_some = !waiting.is_empty();
        waiting.into_iter().for_each(|message| self.add(message));
        has_some
    }
}

impl Conversation {
    pub fn new(setup: Setup) -> Self {
        let state = State {
            messages: setup.messages,
            draft: None,
            waiting: Vec::new(),
            stop: None,
            model: setup.model,
            thinking: setup.thinking,
            listeners: Vec::new(),
        };
        Self(Arc::new(Lesson {
            runtime: setup.runtime,
            session: setup.session,
            answers: setup.answers,
            desk: setup.desk,
            state: Mutex::new(state),
        }))
    }

    /// All messages until now, and everything that happens from now on. The
    /// last message can be an answer that still arrives: it is `Pending`.
    pub fn watch(&self) -> (Vec<Message>, mpsc::UnboundedReceiver<Event>) {
        let (listener, events) = mpsc::unbounded_channel();
        let mut state = self.0.lock();
        state.listeners.push(listener);
        (state.messages.iter().chain(&state.draft).cloned().collect(), events)
    }

    /// The conversation as it should be saved now, with what the tutor has not read yet. When Keating ends before the
    /// tutor is done, the learner finds an unfinished answer, and can have it written again.
    pub fn to_save(&self) -> Vec<Message> {
        let state = self.0.lock();
        let draft = state.draft.clone().map(history::interrupted);
        let mut messages: Vec<_> = state.messages.iter().cloned().chain(draft).collect();
        messages.extend_from_slice(&state.waiting);
        let has_answer = messages.last().is_none_or(|last| last.role() == Role::Assistant);
        if state.stop.is_some() && !has_answer {
            messages.push(history::interrupted(Message::answer(&state.model, clock::now())));
        }
        messages
    }

    pub fn session(&self) -> &str {
        &self.0.session
    }

    pub fn is_busy(&self) -> bool {
        self.0.lock().stop.is_some()
    }

    /// Sends the learner's message. While the tutor is busy it waits until the
    /// next step, and the tutor reads it then.
    pub fn send(&self, message: Message) {
        let mut state = self.0.lock();
        if state.stop.is_some() {
            state.waiting.push(message);
        } else {
            state.add(message);
            self.begin(state);
        }
    }

    /// Asks again after an answer that broke off or was stopped. False when there is nothing to ask again.
    pub fn retry(&self) -> bool {
        let mut state = self.0.lock();
        let messages = history::for_retry(&state.messages).filter(|_| state.stop.is_none());
        let Some(messages) = messages else { return false };
        // Notes of the app can stand between failed answers, so the list is read again from the first difference.
        let kept = state.messages.iter().zip(&messages).take_while(|(old, new)| old == new).count();
        state.messages.truncate(kept);
        state.tell(Event::Rewound(kept));
        messages.into_iter().skip(kept).for_each(|message| state.add(message));
        self.begin(state);
        true
    }

    /// Stops the tutor at once. What there is of its answer stays. Gives back
    /// the messages that it had not read yet, so that the learner can keep them.
    pub fn stop(&self) -> Vec<Message> {
        let mut state = self.0.lock();
        if let Some(stop) = &state.stop {
            stop.cancel();
        }
        std::mem::take(&mut state.waiting)
    }

    pub fn model(&self) -> (Model, ThinkingLevel) {
        let state = self.0.lock();
        (state.model.clone(), state.thinking)
    }

    /// Chooses the model for the next step.
    pub fn choose(&self, model: Model, thinking: ThinkingLevel) {
        let mut state = self.0.lock();
        (state.model, state.thinking) = (model, thinking);
    }

    fn begin(&self, mut state: MutexGuard<'_, State>) {
        let stop = CancellationToken::new();
        state.stop = Some(stop.clone());
        state.tell(Event::Working);
        self.0.runtime.spawn(self.0.clone().work(stop));
    }
}

impl Lesson {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn work(self: Arc<Self>, mut stop: CancellationToken) {
        loop {
            let (lesson, token) = (self.clone(), stop.clone());
            let has_fault = tokio::spawn(async move { lesson.turn(&token).await }).await.is_err();
            let mut state = self.lock();
            if has_fault {
                state.draft = None;
                let failure = network::failure(&state.model, OWN_FAULT);
                state.add_answer(failure);
            }
            if !state.take_waiting() {
                state.stop = None;
                let trouble = state.messages.last().and_then(Trouble::of_answer);
                if let Some(trouble) = trouble.as_ref().filter(|trouble| trouble.kind != Kind::Aborted) {
                    let status = trouble.status.map(|status| format!(", status {status}")).unwrap_or_default();
                    keating_core::note!("an answer broke off: {} ({}{status})", trouble.title, state.model.provider());
                }
                state.tell(Event::Resting(trouble));
                return;
            }
            if stop.is_cancelled() {
                // The learner wrote this after they had stopped the tutor.
                stop = CancellationToken::new();
                state.stop = Some(stop.clone());
            }
        }
    }

    /// Answers what the learner said last.
    async fn turn(&self, stop: &CancellationToken) {
        let brief = select! {
            biased;
            () = stop.cancelled() => return self.end_stopped(),
            brief = self.desk.brief() => brief,
        };
        let brief = match brief {
            Ok(brief) => brief,
            Err(failure) => {
                return self.end(&failure.for_learner("Keating could not prepare this lesson. Try again."));
            }
        };
        let trust = Trust::default();
        for _ in 0..MOST_ROUNDS {
            let answer = self.answer(&brief, stop).await;
            let reason = answer.stop_reason();
            if matches!(reason, Some(StopReason::Error | StopReason::Aborted)) || answer.tool_calls().next().is_none() {
                return;
            }
            for call in answer.tool_calls() {
                self.use_tool(&brief, call, reason == Some(StopReason::Length), &trust, stop).await;
                if stop.is_cancelled() {
                    return self.end_stopped();
                }
            }
        }
        self.end(TOO_MANY_ROUNDS);
    }

    async fn answer(&self, brief: &Brief, stop: &CancellationToken) -> Message {
        let step = {
            let mut state = self.lock();
            state.take_waiting();
            let draft = Message::answer(&state.model, clock::now());
            state.draft = Some(draft.clone());
            state.tell(Event::Answering(draft));
            let is_small = state.model.provider() == offline::ID;
            let (system, tools) = if is_small { (&brief.short, &[][..]) } else { (&brief.system, &brief.tools[..]) };
            Step {
                model: state.model.clone(),
                system: system.clone(),
                messages: history::for_model(&state.messages, &TimeZone::system()),
                tools: tools.iter().map(|tool| tool.text().clone()).collect(),
                thinking: state.thinking,
                max_tokens: None,
                temperature: None,
                session: self.session.clone(),
            }
        };
        let mut live = Screen(self);
        let answer = select! {
            biased;
            () = stop.cancelled() => None,
            answer = self.answers.answer(step, &mut live) => Some(answer),
        };
        let mut state = self.lock();
        let draft = state.draft.take();
        let began = draft.as_ref().and_then(Message::timestamp);
        let mut answer = answer
            .or_else(|| draft.map(stopped))
            .unwrap_or_else(|| stopped(Message::answer(&state.model, clock::now())));
        // The activities in it are named after this time. The learner's work in them would not be found again.
        answer.set("timestamp", began);
        state.add_answer(answer.clone());
        answer
    }

    async fn use_tool(
        &self,
        brief: &Brief,
        call: ToolCall<'_>,
        is_cut_off: bool,
        trust: &Trust,
        stop: &CancellationToken,
    ) {
        let (id, name, arguments) = (call.id.to_owned(), call.name, call.arguments.clone());
        self.lock().tell(Event::ToolStarted { id: id.clone(), name: name.to_owned(), arguments: arguments.clone() });
        let outcome = match brief.tools.iter().find(|tool| tool.text().name == name) {
            // Its arguments may be incomplete, even where they look right.
            _ if is_cut_off => Err(told(format!(
                "Tool call \"{name}\" was not executed: the response hit the output token limit, so its arguments may \
                 be truncated. Re-issue the tool call with complete arguments."
            ))),
            None => Err(told(format!("Tool is no longer available: {name}"))),
            Some(tool) => {
                let checked = trust.allows(tool.risk());
                match checked.and_then(|()| arguments::check(tool.text(), &arguments).map_err(told)) {
                    Ok(arguments) => {
                        let (session, trust) = (self.session.clone(), trust.clone());
                        let is_theirs = |message: &&Message| message.role() == Role::User;
                        let said = self.lock().messages.iter().filter(is_theirs).cloned().collect();
                        let stop = stop.child_token();
                        run(tool.clone(), Call { id, arguments, session, said, trust, stop }).await
                    }
                    Err(failure) => Err(failure),
                }
            }
        };
        let is_error = outcome.is_err();
        let outcome = outcome.unwrap_or_else(|failure| {
            Outcome::text(&failure.for_learner("The tool could not do this. Try something else."))
        });
        let result = Message::tool_result(call, outcome.content, outcome.details, is_error, clock::now());
        self.lock().add(result);
    }

    fn end(&self, sentence: &str) {
        let mut state = self.lock();
        let failure = network::failure(&state.model, sentence);
        state.add_answer(failure);
    }

    fn end_stopped(&self) {
        let mut state = self.lock();
        let answer = stopped(Message::answer(&state.model, clock::now()));
        state.add_answer(answer);
    }
}

/// Runs a tool on a task of its own, so that a panic in it ends only this call.
async fn run(tool: Arc<dyn Tool>, call: Call) -> Result<Outcome> {
    let stop = call.stop.clone();
    let work = tokio::spawn(tool.run(call));
    let handle = work.abort_handle();
    select! {
        biased;
        () = stop.cancelled() => {
            handle.abort();
            Err(told("The learner stopped this before it was finished."))
        }
        done = work => done.unwrap_or_else(|_| Err(told("The tool stopped because of a fault in Keating."))),
    }
}

/// An answer that the learner stopped, as far as it came.
fn stopped(mut draft: Message) -> Message {
    draft.set("stopReason", json!(StopReason::Aborted));
    draft.set("errorMessage", STOPPED);
    draft
}

/// Passes on what changes in an answer, and keeps a copy that has every change.
struct Screen<'a>(&'a Lesson);

impl Live for Screen<'_> {
    fn changed(&mut self, change: Change) {
        let mut state = self.0.lock();
        if let Some(draft) = &mut state.draft {
            change.apply(draft);
        }
        state.tell(Event::Changed(change));
    }

    fn waits(&mut self, trouble: &Trouble, pause: Duration) {
        self.0.lock().tell(Event::Waiting(trouble.clone(), pause));
    }
}
