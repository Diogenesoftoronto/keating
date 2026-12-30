//! The conversation about the code, beside whatever is on the page. What the tutor is told and the tools with which it
//! reads the code are the web app's own, and the reader has them.

use std::{
    borrow::Cow,
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};

use gpui::{
    App, Context, Entity, EventEmitter, IntoElement, Render, SharedString, Task, WeakEntity, Window, div, prelude::*,
};
use keating_chat::{Chat, ChatEvent, Starter, Way, Ways, Welcome};
use keating_contracts::passage_quote::{Quote, Source, SourceKind};
use keating_core::failure::{Result, told};
use keating_frame::{ActiveKeating as _, Citations, Place, Subject, sentence};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, icon_button, loading_block, rem, sub_bar, warning, words,
};
use keating_tutor::{
    ask::ToolText,
    prompt::Beside,
    tool::{self, Call, Risk, Tool},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{
    mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    oneshot,
};

use crate::{Address, Study, StudyEvent, data::Spot, reader::Reader, workspace::view_of};

/// The names under which the web app keeps how it answers, and at which commits a conversation has stood.
const STANCE: &str = "keating:codebase-stance";
const STAYS: &str = "keating:codebase-stays:";
const LABEL: &str = "Ask Keating";

pub(crate) enum AskEvent {
    Close,
}

pub(crate) struct AskPane {
    study: Entity<Study>,
    state: State,
    /// The conversation to open first.
    lesson: Option<String>,
    /// What the learner asked for while it was opening.
    next: Vec<Request>,
    /// What the page looks like behind the questions to begin with.
    view: &'static str,
    _starting: Option<Task<()>>,
    _quoting: Option<Task<()>>,
}

enum State {
    Opening(#[expect(dead_code, reason = "it ends with the state")] Task<()>),
    Failed(SharedString),
    Open(Talk),
}

struct Talk {
    chat: Entity<Chat>,
    is_answering: Arc<AtomicBool>,
    _helping: [Task<()>; 2],
}

enum Request {
    Ask(String),
    Quote(Quote),
}

/// What a tool wants of the window.
enum Wish {
    /// What is in front of the learner, and what they have done.
    Look(oneshot::Sender<(Value, Value)>),
    Do(Acts),
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Acts {
    show: Option<String>,
    practise: Option<Value>,
}

/// All that a conversation needs before the first message.
struct Ready {
    guide: String,
    answer: String,
    tools: Vec<ToolText>,
    keeps: Vec<String>,
    stays: Value,
    starters: Vec<Starter>,
}

impl EventEmitter<AskEvent> for AskPane {}

impl AskPane {
    pub(crate) fn new(
        study: &Entity<Study>,
        lesson: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe(study, |pane, _, cx| pane.follow(cx)).detach();
        cx.subscribe_in(study, window, |pane, _, event: &StudyEvent, window, cx| {
            // The tools and the prompt are those of one commit.
            if let StudyEvent::Moved = event {
                pane.lesson = pane.lesson_now(cx).or(pane.lesson.take());
                pane.open(window, cx);
            }
        })
        .detach();
        let mut pane = Self {
            study: study.clone(),
            state: State::Failed(SharedString::default()),
            lesson: lesson.map(str::to_owned),
            next: Vec::new(),
            view: view_of(study.read(cx).here()).path,
            _starting: None,
            _quoting: None,
        };
        pane.open(window, cx);
        pane
    }

    fn lesson_now(&self, cx: &App) -> Option<String> {
        let State::Open(talk) = &self.state else { return None };
        Some(talk.chat.read(cx).lesson()?.read(cx).id().to_owned())
    }

    fn open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let (reader, key) = (study.reader().clone(), study.about().key.clone());
        let stays = format!("{STAYS}{}", study.about().chat);
        let settings = cx.keating().store.settings().clone();
        let (kept, view) = (settings.text(&stays), self.view);
        let getting = keating_frame::work(async move { get_ready(&reader, &key, kept, view).await }, cx);
        self.state = State::Opening(cx.spawn_in(window, async move |this, cx| {
            let ready = getting.await;
            this.update_in(cx, |pane, window, cx| {
                match ready {
                    Ok((ready, kept)) => {
                        if let Some(kept) = kept {
                            drop(settings.set_text(&stays, &kept));
                        }
                        pane.begin(ready, window, cx);
                    }
                    Err(failure) => {
                        pane.state =
                            State::Failed(sentence(failure, "The conversation could not be opened. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn begin(&mut self, ready: Ready, window: &mut Window, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let about = study.about().clone();
        let (wishes, mut wished) = unbounded_channel();
        let (asking, asked) = unbounded_channel();
        let known = Known::default();
        let helper = |text: ToolText| {
            let on = Helper {
                reader: study.reader().clone(),
                key: about.key.clone(),
                name: text.name.clone(),
                wishes: wishes.clone(),
            };
            tool::from_function(text, Risk::Informational, on, help)
        };
        let is_answering = Arc::new(AtomicBool::new(
            cx.keating().store.settings().text(STANCE).is_some_and(|stance| stance == "answer"),
        ));
        let tutor = CodeTutor {
            tools: ready.tools.into_iter().map(helper).collect(),
            guide: ready.guide,
            answer: ready.answer,
            is_answering: is_answering.clone(),
            keeps: keeps(ready.keeps),
        };
        let subject = Subject {
            about: about.chat.clone(),
            name: about.name.clone(),
            place: Place::new(crate::SCREEN.path, about.link.clone()),
            tutor: Arc::new(tutor),
            citations: Some(Rc::new(CodeCitations { study: self.study.downgrade(), known: known.clone(), asking })),
        };
        let lesson = self.lesson.take();
        let chat = cx.new(|cx| {
            let mut chat = Chat::beside(subject, welcome(ready.starters), lesson.as_deref(), window, cx);
            chat.set_ways(ways(is_answering.load(Ordering::Relaxed)), cx);
            chat
        });
        cx.subscribe(&chat, Self::hear).detach();
        let citing = cx.spawn({
            let (reader, key) = (study_reader(&self.study, cx), about.key.clone());
            let chat = chat.downgrade();
            async move |_, cx| cite(reader, key, ready.stays, asked, known, chat, cx).await
        });
        let helping = cx.spawn(async move |this, cx| {
            while let Some(wish) = wished.recv().await {
                if this.update(cx, |pane: &mut Self, cx| pane.grant(wish, cx)).is_err() {
                    return;
                }
            }
        });
        for request in std::mem::take(&mut self.next) {
            chat.update(cx, |chat, cx| send(chat, request, window, cx));
        }
        chat.update(cx, |chat, cx| chat.focus(window, cx));
        self.state = State::Open(Talk { chat, is_answering, _helping: [citing, helping] });
    }

    fn hear(&mut self, chat: Entity<Chat>, event: &ChatEvent, cx: &mut Context<Self>) {
        match event {
            ChatEvent::Way(way) => {
                let is_answer = *way == 1;
                if let State::Open(talk) = &self.state {
                    talk.is_answering.store(is_answer, Ordering::Relaxed);
                }
                let stance = if is_answer { "answer" } else { "guide" };
                drop(cx.keating().store.settings().set_text(STANCE, stance));
                chat.update(cx, |chat, cx| chat.set_ways(ways(is_answer), cx));
            }
            ChatEvent::Reveal(quote) => self.reveal(quote, cx),
            ChatEvent::Opened(_) => {
                // What was found while the lesson was being read is not in it yet.
                let lesson = chat.read(cx).lesson().cloned();
                if let Some(lesson) = lesson {
                    lesson.update(cx, |lesson, cx| lesson.cite_again(cx));
                }
                cx.notify();
            }
            ChatEvent::Sent(_) | ChatEvent::Rested => {}
        }
    }

    /// Opens the lines of a quote where they are now.
    fn reveal(&mut self, quote: &Quote, cx: &mut Context<Self>) {
        let params = json!({ "id": quote.source.id, "exact": quote.exact });
        let looking = self.study.read(cx).ask::<Option<String>>("code.tutor.reveal", params, cx);
        self._quoting = Some(cx.spawn(async move |this, cx| {
            let Ok(Some(address)) = looking.await else { return };
            this.update(cx, |pane, cx| pane.go(&address, cx)).ok();
        }));
    }

    fn go(&self, address: &str, cx: &mut Context<Self>) {
        if let Some(address) = Address::read(address) {
            self.study.update(cx, |study, cx| study.go(address, cx));
        }
    }

    fn grant(&mut self, wish: Wish, cx: &mut Context<Self>) {
        match wish {
            Wish::Look(tell) => {
                let study = self.study.read(cx);
                tell.send((study.sight().clone(), study.progress().clone())).ok();
            }
            Wish::Do(Acts { show, practise }) => {
                if let Some(address) = show {
                    self.go(&address, cx);
                }
                if let Some(round) = practise {
                    self.study.update(cx, |_, cx| cx.emit(StudyEvent::Practise(round)));
                }
            }
        }
    }

    fn take(&mut self, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        match &self.state {
            State::Open(talk) => talk.chat.update(cx, |chat, cx| send(chat, request, window, cx)),
            _ => self.next.push(request),
        }
    }

    pub(crate) fn ask(&mut self, question: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.take(Request::Ask(question.to_owned()), window, cx);
        self.focus(window, cx);
    }

    /// Takes lines along with the message that the learner writes next.
    pub(crate) fn quote(&mut self, spot: &Spot, window: &mut Window, cx: &mut Context<Self>) {
        #[derive(Deserialize)]
        struct Lines {
            id: String,
            label: String,
            exact: String,
        }
        let start = spot.start_line.unwrap_or(1);
        let params = json!({ "path": spot.path, "startLine": start, "endLine": spot.end_line.unwrap_or(start) });
        let reading = self.study.read(cx).ask::<Lines>("code.lines", params, cx);
        self._quoting = Some(cx.spawn_in(window, async move |this, cx| {
            let read = reading.await;
            this.update_in(cx, |pane, window, cx| match read {
                Ok(Lines { id, label, exact }) => {
                    let source = Source { kind: SourceKind::Document, id, revision: None, label: Some(label) };
                    pane.take(Request::Quote(Quote::new(source, exact)), window, cx);
                }
                Err(failure) => {
                    let says = sentence(failure, "These lines could not be taken along.");
                    pane.study.update(cx, |study, cx| study.say(says, true, cx));
                }
            })
            .ok();
        }));
        self.focus(window, cx);
    }

    pub(crate) fn open_lesson(&mut self, lesson: &str, window: &mut Window, cx: &mut Context<Self>) {
        match &self.state {
            State::Open(talk) => {
                if self.lesson_now(cx).as_deref() != Some(lesson) {
                    talk.chat.update(cx, |chat, cx| chat.open(lesson.to_owned(), window, cx));
                }
            }
            _ => self.lesson = Some(lesson.to_owned()),
        }
    }

    /// Puts the keyboard where the learner writes.
    pub(crate) fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if let State::Open(talk) = &self.state {
            talk.chat.update(cx, |chat, cx| chat.focus(window, cx));
        }
    }

    /// Other questions to begin with, when the learner looks at something else.
    fn follow(&mut self, cx: &mut Context<Self>) {
        let view = view_of(self.study.read(cx).here()).path;
        if std::mem::replace(&mut self.view, view) == view {
            return;
        }
        let asking = self.study.read(cx).ask::<Vec<Starter>>("code.tutor.starters", json!({ "view": view }), cx);
        self._starting = Some(cx.spawn(async move |this, cx| {
            let Ok(starters) = asking.await else { return };
            this.update(cx, |pane, cx| {
                if let State::Open(talk) = &pane.state {
                    talk.chat.update(cx, |chat, cx| chat.set_welcome(welcome(starters), cx));
                }
            })
            .ok();
        }));
    }
}

fn study_reader(study: &Entity<Study>, cx: &App) -> Reader {
    study.read(cx).reader().clone()
}

fn send(chat: &mut Chat, request: Request, window: &mut Window, cx: &mut Context<Chat>) {
    match request {
        Request::Ask(question) => chat.ask(&question, Vec::new(), window, cx),
        Request::Quote(quote) => chat.quote(quote, window, cx),
    }
}

fn welcome(starters: Vec<Starter>) -> Welcome {
    Welcome {
        title: "What do you want to understand here?".into(),
        description: "Keating reads the code before it answers, and links every claim to the lines behind it.".into(),
        starters,
    }
}

fn ways(is_answering: bool) -> Ways {
    let way = |name: &'static str, says: &'static str| Way { name: name.into(), says: says.into() };
    let ways = vec![
        way("Guide me", "Answers, then asks you to use it"),
        way("Just answer", "Answers with the lines, no questions"),
    ];
    Ways { label: "How Keating answers".into(), ways, chosen: usize::from(is_answering) }
}

/// Notes at which commit the conversation is now, and gets what the tutor is told. The second value is the note.
async fn get_ready(reader: &Reader, key: &str, kept: Option<String>, view: &str) -> Result<(Ready, Option<String>)> {
    #[derive(Deserialize)]
    struct Arrived {
        stays: Value,
        kept: Option<String>,
    }
    #[derive(Deserialize)]
    struct Text {
        text: String,
    }
    #[derive(Deserialize)]
    struct Tools {
        tools: Vec<ToolText>,
        keeps: Vec<String>,
    }
    let Arrived { stays, kept } = reader.find("code.tutor.arrive", json!({ "key": key, "kept": kept })).await?;
    let has_moved_on = stays.as_array().is_some_and(|stays| stays.len() > 1);
    let prompt = async |stance: &str| {
        let params = json!({ "key": key, "stance": stance, "hasMovedOn": has_moved_on });
        reader.find::<Text>("code.tutor.prompt", params).await
    };
    let (guide, answer) = (prompt("guide").await?.text, prompt("answer").await?.text);
    let Tools { tools, keeps } = reader.find("code.tutor.tools", json!({ "key": key })).await?;
    let starters = reader.find("code.tutor.starters", json!({ "key": key, "view": view })).await?;
    Ok((Ready { guide, answer, tools, keeps, stays, starters }, kept))
}

/// The general tools that stay beside code. They are the same for every codebase.
fn keeps(names: Vec<String>) -> &'static [&'static str] {
    static NAMES: OnceLock<Vec<&'static str>> = OnceLock::new();
    NAMES.get_or_init(|| names.into_iter().map(|name| &*name.leak()).collect())
}

struct CodeTutor {
    guide: String,
    answer: String,
    is_answering: Arc<AtomicBool>,
    tools: Vec<Arc<dyn Tool>>,
    keeps: &'static [&'static str],
}

impl Beside for CodeTutor {
    fn prompt(&self) -> String {
        if self.is_answering.load(Ordering::Relaxed) { &self.answer } else { &self.guide }.clone()
    }

    fn tools(&self) -> Vec<Arc<dyn Tool>> {
        self.tools.clone()
    }

    fn keeps(&self) -> Option<&'static [&'static str]> {
        Some(self.keeps)
    }
}

/// One tool that reads the code. The reader does the work.
#[derive(Clone)]
struct Helper {
    reader: Reader,
    key: String,
    name: String,
    wishes: UnboundedSender<Wish>,
}

async fn help(on: Helper, call: Call) -> Result<String> {
    #[derive(Deserialize)]
    struct Used {
        text: String,
        #[serde(default)]
        acts: Acts,
    }
    let (tell, hear) = oneshot::channel();
    on.wishes.send(Wish::Look(tell)).ok();
    let (sight, progress) = hear.await.map_err(|_| told("This code is not open any more."))?;
    let params = json!({
        "key": on.key, "name": on.name, "arguments": call.arguments, "sight": sight, "progress": progress,
    });
    let used = tokio::select! {
        used = on.reader.find::<Used>("code.tutor.use", params) => used?,
        () = call.stop.cancelled() => return Err(told("The learner stopped this.")),
    };
    // Strangers wrote the code, and what was said about it.
    call.trust.has_read_the_web();
    on.wishes.send(Wish::Do(used.acts)).ok();
    Ok(used.text)
}

/// The text of an answer, and when it was written.
type Written = (String, Option<i64>);

/// Answers whose references the reader has looked up.
type Known = Rc<RefCell<HashMap<Written, String>>>;

/// `[src/app.ts:12-30]` becomes a link when these lines exist. Only the reader can say so. Until it has, the text stays
/// as it is.
struct CodeCitations {
    study: WeakEntity<Study>,
    known: Known,
    asking: UnboundedSender<Written>,
}

impl Citations for CodeCitations {
    fn link<'a>(&self, markdown: &'a str, written_at: Option<i64>) -> Cow<'a, str> {
        if !markdown.contains('[') {
            return markdown.into();
        }
        let written = (markdown.to_owned(), written_at);
        let known = self.known.borrow();
        if let Some(cited) = known.get(&written) {
            return cited.clone().into();
        }
        self.asking.send(written).ok();
        // Of an answer that is still arriving, the beginning is known.
        let beginnings = known.iter().filter(|((text, at), _)| *at == written_at && markdown.starts_with(text));
        match beginnings.max_by_key(|((text, _), _)| text.len()) {
            Some(((text, _), cited)) => format!("{cited}{}", &markdown[text.len()..]).into(),
            None => markdown.into(),
        }
    }

    fn open(&self, link: &str, _: &mut Window, cx: &mut App) -> bool {
        match Address::read(link) {
            None | Some(Address::Web(_)) => false,
            Some(address) => self.study.update(cx, |study, cx| study.go(address, cx)).is_ok(),
        }
    }
}

async fn cite(
    reader: Reader,
    key: String,
    stays: Value,
    mut asked: UnboundedReceiver<Written>,
    known: Known,
    chat: WeakEntity<Chat>,
    cx: &mut gpui::AsyncApp,
) {
    #[derive(Deserialize)]
    struct Cited {
        markdown: String,
    }
    while let Some(first) = asked.recv().await {
        let mut all = vec![first];
        while let Ok(next) = asked.try_recv() {
            // An answer grows with every piece that arrives, and only the newest text of it matters.
            all.retain(|(text, at)| *at != next.1 || !next.0.starts_with(text.as_str()));
            all.push(next);
        }
        for (text, at) in all {
            if known.borrow().contains_key(&(text.clone(), at)) {
                continue;
            }
            let params = json!({ "key": key, "markdown": text, "stays": stays, "writtenAt": at });
            // Without an answer the references stay as they were written.
            let asking = cx.update(|cx| reader.ask::<Cited>("code.tutor.cite", params, cx));
            if let Ok(Cited { markdown }) = asking.await {
                let mut known = known.borrow_mut();
                known.retain(|(earlier, when), _| *when != at || !text.starts_with(earlier.as_str()));
                known.insert((text, at), markdown);
            }
        }
        let lesson = chat.update(cx, |chat, _| chat.lesson().cloned());
        match lesson {
            Ok(Some(lesson)) => lesson.update(cx, |lesson, cx| lesson.cite_again(cx)),
            Ok(None) => {}
            Err(_) => return,
        }
    }
}

impl Render for AskPane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let (page, others) = match &self.state {
            State::Opening(_) => {
                let page = div().flex_1().p(rem(0.8)).child(loading_block("Opening the conversation", cx));
                (page.into_any_element(), None)
            }
            State::Failed(says) => {
                let again =
                    button("ask-again", "Try again").on_click(cx.listener(|pane, _, window, cx| pane.open(window, cx)));
                let page = div().flex_1().p(rem(0.8)).flex().flex_col().items_start().gap(rem(0.5));
                (page.child(warning(says.clone(), cx)).child(again).into_any_element(), None)
            }
            State::Open(talk) => {
                let others = talk.chat.update(cx, |chat, cx| chat.others("this repository", cx));
                (div().flex_1().min_h_0().child(talk.chat.clone()).into_any_element(), others)
            }
        };
        let close = icon_button("close-ask", Glyph::X, "Close")
            .small()
            .on_click(cx.listener(|_, _, _, cx| cx.emit(AskEvent::Close)));
        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(of.paper)
            .child(
                sub_bar(cx)
                    .child(words(LABEL).flex_1().ui(0.625, cx).font_weight(dress::SEMIBOLD))
                    .children(others)
                    .child(close),
            )
            .child(page)
    }
}
