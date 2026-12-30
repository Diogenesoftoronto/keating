//! Keating beside a paper. What it is told about the paper and the tools that read it are the web app's own, and the
//! reader keeps them: `web/src/keating/papers/tutor.ts`.

use std::{
    borrow::Cow,
    rc::Rc,
    sync::{Arc, Mutex, OnceLock, PoisonError},
};

use gpui::{App, Context, Entity, IntoElement, Render, Task, Window, div, prelude::*};
use keating_chat::{Chat, ChatEvent, Starter, Way, Ways, Welcome};
use keating_contracts::{
    paper::{Mark, PaperQuestion, page_of_source, page_references, place_label, question_in},
    passage_quote::{Quote, QuotedTurn},
};
use keating_core::{failure::Result, host::Refusal, reader::Reader};
use keating_frame::{Citations, Place, Subject, work};
use keating_kit::{Glyph, button, loading_block, rem, warning};
use keating_tutor::{
    ask::ToolText,
    prompt::Beside,
    tool::{self, Call, Risk, Tool},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{
    mpsc::{UnboundedSender, unbounded_channel},
    oneshot,
};

use crate::{
    PATH,
    desk::{Desk, Request, Round, Target, Wish, ask},
    paper::Paper,
    reader,
};

const HINT: &str = "Give me a hint";
const TELL: &str = "Just tell me";
/// A reference to a page, as `page_references` writes it.
const PAGE: &str = "#paper-page-";
const NOT_READY: &str = "Keating could not get ready to talk about this paper. Try again.";

/// What the tutor is told, in both ways to teach: asking first, and answering first.
#[derive(Deserialize)]
struct Told {
    text: String,
    keeps: Vec<String>,
    conversation: String,
}

struct Known {
    prompts: [String; 2],
    /// Whether the learner reads it to use it.
    is_to_use: bool,
}

/// What a tool asks of the page.
enum Deed {
    /// What the learner has before them and did so far.
    Look(oneshot::Sender<(Value, Value)>),
    Show(Target),
    Pose(PaperQuestion),
}

#[derive(Clone)]
struct Beneath {
    reader: Reader,
    paper: Arc<Paper>,
    page: UnboundedSender<Deed>,
}

struct Reading {
    known: Arc<Mutex<Known>>,
    tools: Vec<ToolText>,
    keeps: &'static [&'static str],
    beneath: Beneath,
}

impl Beside for Reading {
    fn prompt(&self) -> String {
        let known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        known.prompts[usize::from(known.is_to_use)].clone()
    }

    fn tools(&self) -> Vec<Arc<dyn Tool>> {
        let tool = |text: &ToolText| {
            let on = (text.name.clone(), self.beneath.clone());
            tool::from_function(text.clone(), Risk::Informational, on, use_tool)
        };
        self.tools.iter().map(tool).collect()
    }

    fn keeps(&self) -> Option<&'static [&'static str]> {
        Some(self.keeps)
    }
}

/// What a tool did, in the reader's words.
#[derive(Deserialize)]
struct Done {
    text: String,
    show: Option<Shown>,
    pose: Option<PaperQuestion>,
}

#[derive(Deserialize)]
struct Shown {
    page: usize,
    quote: Option<String>,
}

async fn use_tool((name, beneath): (String, Beneath), call: Call) -> Result<String> {
    let Beneath { reader, paper, page } = beneath;
    let (answer, looked) = oneshot::channel();
    page.send(Deed::Look(answer)).ok();
    // Without a page there is nothing to say about it, and the tools that read the paper still work.
    let (sight, progress) = looked.await.unwrap_or_default();
    let asked = json!({ "name": name, "input": call.arguments, "sight": sight, "progress": progress });
    let done: Done = match ask(reader, paper, "paper.use_tool", asked).await {
        // What the reader refuses is told to the tutor, who can ask in another way.
        Err(Refusal::Said(words)) => return Ok(words),
        done => done?,
    };
    if let Some(Shown { page: at, quote }) = done.show {
        page.send(Deed::Show(Target { page: at, block: None, quote })).ok();
    }
    if let Some(question) = done.pose {
        page.send(Deed::Pose(question)).ok();
    }
    Ok(done.text)
}

/// `[p. 4]` opens page 4.
struct Pages {
    desk: Entity<Desk>,
    count: usize,
}

impl Citations for Pages {
    fn link<'a>(&self, markdown: &'a str, _: Option<i64>) -> Cow<'a, str> {
        page_references(markdown, self.count).into()
    }

    fn open(&self, link: &str, _: &mut Window, cx: &mut App) -> bool {
        let Some(page) = link.strip_prefix(PAGE).and_then(|page| page.parse().ok()) else { return false };
        let target = Target { page, ..Target::default() };
        self.desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target, returns: true }));
        true
    }
}

enum State {
    /// Nobody has looked at the conversation yet.
    Still,
    Opening,
    Failed,
    Open(Entity<Chat>),
}

/// A message that waits for its answer.
struct Sent {
    words: String,
    /// The section on the page when it was sent. They may have read on since.
    section: usize,
}

pub(crate) struct Tutor {
    desk: Entity<Desk>,
    /// What the learner has before them, as the tools hear it.
    sight: Rc<dyn Fn(&App) -> Value>,
    state: State,
    /// The lesson to open first.
    lesson: Option<String>,
    /// What was asked for before the conversation was there.
    waiting: Vec<Request>,
    known: Arc<Mutex<Known>>,
    sent: Option<Sent>,
    /// An explanation that the tutor checks, and the section it is about.
    checking: Option<(String, String)>,
    /// The section whose question they gave up.
    telling: Option<String>,
    _working: [Task<()>; 2],
}

impl Tutor {
    pub(crate) fn new(
        desk: Entity<Desk>,
        lesson: Option<String>,
        sight: Rc<dyn Fn(&App) -> Value>,
        cx: &mut Context<Self>,
    ) -> Self {
        let is_to_use = desk.read(cx).progress().wants_to_use();
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self {
            desk,
            sight,
            state: State::Still,
            lesson,
            waiting: Vec::new(),
            known: Arc::new(Mutex::new(Known { prompts: Default::default(), is_to_use })),
            sent: None,
            checking: None,
            telling: None,
            _working: [Task::ready(()), Task::ready(())],
        }
    }

    /// Whether it still has to begin.
    pub(crate) fn is_still(&self) -> bool {
        matches!(self.state, State::Still)
    }

    pub(crate) fn chat(&self) -> Option<&Entity<Chat>> {
        if let State::Open(chat) = &self.state { Some(chat) } else { None }
    }

    /// Gets the conversation ready. It is only done once the learner looks at it.
    pub(crate) fn begin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !matches!(self.state, State::Still | State::Failed) {
            return;
        }
        self.state = State::Opening;
        let desk = self.desk.read(cx);
        let (reader, paper) = (reader(cx), desk.paper.clone());
        let (one, other) = (reader.clone(), paper.clone());
        let getting = work(
            async move {
                let told = async |stance: &str| {
                    ask::<Told>(one.clone(), other.clone(), "paper.prompt", json!({ "stance": stance })).await
                };
                let (learn, to_use) = (told("learn").await?, told("use").await?);
                let tools = ask::<Vec<ToolText>>(one.clone(), other.clone(), "paper.tools", json!({})).await?;
                Ok::<_, Refusal>((learn, to_use, tools))
            },
            cx,
        );
        self._working[0] = cx.spawn_in(window, async move |this, cx| {
            let ready = getting.await;
            this.update_in(cx, |tutor, window, cx| {
                match ready {
                    Ok((learn, to_use, tools)) => tutor.open(reader, paper, (learn, to_use), tools, window, cx),
                    Err(cause) => {
                        eprintln!("keating: the tutor beside a paper: {cause}");
                        tutor.state = State::Failed;
                    }
                }
                cx.notify();
            })
            .ok();
        });
        cx.notify();
    }

    fn open(
        &mut self,
        reader: Reader,
        paper: Arc<Paper>,
        (learn, to_use): (Told, Told),
        tools: Vec<ToolText>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.known.lock().unwrap_or_else(PoisonError::into_inner).prompts = [learn.text, to_use.text];
        // The same for every paper, so the list is made once.
        static KEEPS: OnceLock<Vec<&'static str>> = OnceLock::new();
        let keeps = KEEPS.get_or_init(|| learn.keeps.into_iter().map(|name| &*name.leak()).collect());
        let (page, mut deeds) = unbounded_channel();
        self._working[1] = cx.spawn(async move |this, cx| {
            while let Some(deed) = deeds.recv().await {
                if this.update(cx, |tutor, cx| tutor.act(deed, cx)).is_err() {
                    return;
                }
            }
        });
        let subject = Subject {
            about: learn.conversation,
            name: paper.title.to_string(),
            place: Place::new(PATH, paper.path.clone()),
            tutor: Arc::new(Reading {
                known: self.known.clone(),
                tools,
                keeps,
                beneath: Beneath { reader, paper: paper.clone(), page },
            }),
            citations: Some(Rc::new(Pages { desk: self.desk.clone(), count: paper.pages.len() })),
        };
        let route = format!("Give me a route through {} pages", paper.pages.len());
        let welcome = Welcome {
            title: "What do you want to understand here?".into(),
            description: "Ask in your own words, quote a passage, or pick a starting point.".into(),
            starters: vec![
                Starter::new("Start here", "What do I need to know first?", "three questions, then we begin"),
                Starter::new(
                    "Predict",
                    "Guess the main claim from the title",
                    "Keating holds the answer until you have read it",
                ),
                Starter::new("Plan", route, "what to read closely, what to skim"),
                Starter::new("Rebuild", "Hide the main result until I've guessed it", "you sketch it, then compare"),
            ],
        };
        let lesson = self.lesson.take();
        let is_to_use = self.known.lock().unwrap_or_else(PoisonError::into_inner).is_to_use;
        let chat = cx.new(|cx| {
            let mut chat = Chat::beside(subject, welcome, lesson.as_deref(), window, cx);
            chat.set_ways(ways(is_to_use), cx);
            chat
        });
        cx.observe(&chat, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&chat, window, Self::hear).detach();
        self.state = State::Open(chat);
        for request in std::mem::take(&mut self.waiting) {
            self.ask(request, window, cx);
        }
    }

    /// Opens one of the learner's chats about this paper.
    pub(crate) fn open_lesson(&mut self, lesson: &str, window: &mut Window, cx: &mut Context<Self>) {
        match self.chat().cloned() {
            Some(chat) => chat.update(cx, |chat, cx| chat.open(lesson.to_owned(), window, cx)),
            None => self.lesson = Some(lesson.to_owned()),
        }
    }

    /// Puts something from the page to the tutor.
    pub(crate) fn ask(&mut self, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        let Some(chat) = self.chat().cloned() else {
            self.waiting.push(request);
            return self.begin(window, cx);
        };
        let Request { text, quote, check } = request;
        if let Some(text) = text {
            self.checking = check.map(|section| (text.clone(), section));
            chat.update(cx, |chat, cx| chat.ask(&text, quote.into_iter().collect(), window, cx));
            return;
        }
        chat.update(cx, |chat, cx| {
            if let Some(quote) = quote {
                chat.quote(quote, window, cx);
            }
            chat.focus(window, cx);
        });
    }

    /// Does what one of the tutor's tools asks for.
    fn act(&mut self, deed: Deed, cx: &mut Context<Self>) {
        match deed {
            Deed::Look(answer) => {
                let progress = self.desk.read(cx).progress().value().clone();
                // The tool may have been stopped in the meantime.
                _ = answer.send(((self.sight)(cx), progress));
            }
            Deed::Show(target) => {
                self.desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target, returns: true }));
            }
            Deed::Pose(question) => self.desk.update(cx, |desk, cx| {
                desk.change(|progress| progress.add_made(&question), cx);
                cx.emit(Wish::Practise(Round {
                    title: "Written by Keating".into(),
                    questions: vec![question],
                    back: "Back to the paper".into(),
                }));
            }),
        }
    }

    fn hear(&mut self, chat: &Entity<Chat>, event: &ChatEvent, _: &mut Window, cx: &mut Context<Self>) {
        match event {
            ChatEvent::Opened(_) => {}
            ChatEvent::Sent(words) => {
                let section = (self.sight)(cx)["section"].as_u64().unwrap_or(0) as usize;
                if words == TELL {
                    self.telling = self.open_section(cx).or_else(|| self.id_of(section, cx));
                }
                self.sent = Some(Sent { words: words.to_string(), section });
                chat.update(cx, |chat, cx| chat.suggest(Vec::new(), cx));
            }
            ChatEvent::Rested => {
                let answer = chat.read(cx).last_answer(cx);
                self.note(&answer, cx);
                let answers = if answer.is_empty() || question_in(&answer).is_empty() {
                    Vec::new()
                } else {
                    vec![HINT.into(), TELL.into()]
                };
                chat.update(cx, |chat, cx| chat.suggest(answers, cx));
            }
            ChatEvent::Way(way) => {
                let is_to_use = *way == 1;
                self.known.lock().unwrap_or_else(PoisonError::into_inner).is_to_use = is_to_use;
                self.desk.update(cx, |desk, cx| desk.change(|progress| progress.set_wants_to_use(is_to_use), cx));
                chat.update(cx, |chat, cx| chat.set_ways(ways(is_to_use), cx));
            }
            ChatEvent::Reveal(quote) => {
                let page = page_of_source(&self.desk.read(cx).paper.key, &quote.source.id);
                if let Some(page) = page {
                    let target = Target { page, block: None, quote: Some(quote.exact.clone()) };
                    self.desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target, returns: true }));
                }
            }
        }
    }

    fn id_of(&self, section: usize, cx: &App) -> Option<String> {
        self.desk.read(cx).paper.sections.get(section).map(|section| section.id.clone())
    }

    /// The section that the tutor's open question is about.
    fn open_section(&self, cx: &App) -> Option<String> {
        self.desk.read(cx).progress().open_question().map(|(_, section)| section.to_owned())
    }

    /// Keeps what came of an exchange: the question that is open now, and what the tutor told or checked.
    fn note(&mut self, answer: &str, cx: &mut Context<Self>) {
        let Some(Sent { words, section }) = self.sent.take() else { return };
        if answer.is_empty() {
            return;
        }
        let turn = QuotedTurn::read(&words);
        let own = turn.as_ref().map_or(words.as_str(), |turn| turn.question.as_str());
        let checked = self.checking.take_if(|(text, _)| text == own).map(|(_, section)| section);
        let told = self.telling.take().filter(|_| own == TELL);
        let quoted = turn.as_ref().and_then(|turn| section_of(turn.quotes.first()?, &self.desk.read(cx).paper));
        let about = match quoted {
            Some(section) => self.id_of(section, cx),
            None if checked.is_some() => checked.clone(),
            None if own == HINT || own == TELL => self.open_section(cx).or_else(|| self.id_of(section, cx)),
            None => self.id_of(section, cx),
        };
        let question = question_in(answer).to_owned();
        self.desk.update(cx, |desk, cx| {
            desk.change(
                |progress| {
                    let open = progress.open_question().map(|(open, _)| open.to_owned()).unwrap_or_default();
                    if let Some(about) = about.as_deref().filter(|_| open != question) {
                        progress.set_open_question((!question.is_empty()).then_some((question.as_str(), about)));
                    }
                    if let Some(told) = &told {
                        progress.set_mark(told, Mark::Told);
                    }
                    if let Some(checked) = &checked {
                        keating_sound::play("reader.section.complete");
                        progress.set_mark(checked, Mark::Checked);
                    }
                },
                cx,
            );
        });
    }
}

/// The section that a quote was taken from.
fn section_of(quote: &Quote, paper: &Paper) -> Option<usize> {
    let page = page_of_source(&paper.key, &quote.source.id)?;
    let label = quote.source.label.as_deref().unwrap_or_default();
    let named = paper.sections.iter().position(|section| place_label(page, &section.name) == label);
    named.or_else(|| {
        let begins: String = quote.exact.chars().take(60).collect();
        let blocks = &paper.pages.get(page - 1)?.blocks;
        let block = blocks.iter().position(|block| block.text.contains(&begins)).unwrap_or(0);
        Some(paper.section_at(page, block))
    })
}

fn ways(is_to_use: bool) -> Ways {
    let way = |name: &'static str, says: &'static str| Way { name: name.into(), says: says.into() };
    Ways {
        label: "I'm reading this to".into(),
        ways: vec![way("Learn it", "Keating asks first"), way("Use it", "Keating answers first, with pages")],
        chosen: usize::from(is_to_use),
    }
}

impl Render for Tutor {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = div().size_full();
        match &self.state {
            State::Open(chat) => page.child(chat.clone()),
            State::Still | State::Opening => page.child(loading_block("Opening the conversation", cx)),
            State::Failed => {
                page.p(rem(0.7)).flex().flex_col().items_start().gap(rem(0.6)).child(warning(NOT_READY, cx)).child(
                    button("ready-again", "Try again")
                        .small()
                        .glyph(Glyph::Refresh)
                        .on_click(cx.listener(|tutor, _, window, cx| tutor.begin(window, cx))),
                )
            }
        }
    }
}
