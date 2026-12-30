//! A lesson that is open: the conversation with the tutor, what there is to see
//! of it, and that it is saved.

use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use gpui::{
    App, AppContext as _, AsyncApp, Context, Entity, EventEmitter, SharedString, Task, TaskExt as _, WeakEntity,
};
use keating_contracts::{
    activity::{
        keep::{REPAIRS_KEY, Repairs},
        message::{self as news, repair},
    },
    chat_home::Home,
    message::{Message, Role},
    model::{Model, ThinkingLevel},
    openui::{
        State,
        tags::{self, TagKind},
    },
    question::Grade,
    quote_draft::QuoteDraft,
    session::{Session, TitleSource},
};
use keating_core::failure::{Failure, Result};
use keating_tutor::{
    answers::Boxed,
    conversation::{Brief, Conversation, Desk, Event, Setup},
    titles,
    trouble::{Kind, Trouble},
};
use serde::Deserialize as _;

use crate::{ActiveKeating as _, Citations, Exercise, Reply, Row, Subject, reply::Standing, work};

/// While an answer arrives, the lesson is saved so often. Each time all of it is written anew.
const SAVE_EVERY: Duration = Duration::from_secs(5);
/// How the name of a deed begins in the lesson. The rest is the name of its receipt.
const DEED: &str = "openui:";

/// What the tutor is doing.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Mood {
    #[default]
    Resting,
    Working,
    /// The provider could not answer now, and is asked again after the pause.
    Waiting(Trouble, Duration),
}

pub struct Lesson {
    session: Session,
    conversation: Conversation,
    desk: Arc<Desks>,
    citations: Option<Rc<dyn Citations>>,
    rows: Vec<Row>,
    /// The place of each row among the messages.
    places: Vec<usize>,
    /// How many messages there are, with those that are no rows.
    count: usize,
    mood: Mood,
    /// Why the last answer is not whole.
    trouble: Option<Trouble>,
    /// Why the lesson is not saved, for the learner.
    not_saved: Option<SharedString>,
    saved_at: Instant,
    /// What activities told the tutor, by its name.
    news: HashMap<String, News>,
    /// What the tutor had not heard of it when the learner stopped it. It goes with the next message.
    put_off: Vec<Message>,
    /// A model is asked for a title once, whatever comes of it.
    has_asked_for_title: bool,
    /// Words of the tutor have arrived since it began to work.
    is_replying: bool,
    _hearing: Task<()>,
}

/// How far a message from an activity has come.
#[derive(Clone, Copy, PartialEq)]
enum News {
    Sent,
    InLesson,
    Saved,
}

/// Something in the lesson changed that others may care about.
pub enum LessonEvent {
    /// The tutor is done with its answer.
    Rested,
}

impl EventEmitter<LessonEvent> for Lesson {}

impl Lesson {
    /// Goes on with a saved session, or begins with an empty one.
    pub fn new(
        session: Session,
        model: Model,
        thinking: ThinkingLevel,
        desk: Arc<dyn Desk>,
        citations: Option<Rc<dyn Citations>>,
        cx: &mut Context<Self>,
    ) -> Self {
        let keating = cx.keating();
        let desk = Arc::new(Desks(Mutex::new(desk)));
        let conversation = Conversation::new(Setup {
            runtime: keating.runtime.clone(),
            session: session.id().to_owned(),
            messages: session.messages().to_vec(),
            model,
            thinking,
            answers: keating.answers.clone(),
            desk: desk.clone(),
        });
        let (messages, mut events) = conversation.watch();
        let hearing = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while let Some(event) = events.recv().await {
                if this.update(cx, |lesson, cx| lesson.hear(event, cx)).is_err() {
                    return;
                }
            }
        });
        cx.on_release(|lesson, cx| {
            cx.keating().runtime.spawn(lesson.leave(cx));
        })
        .detach();
        let mut lesson = Self {
            session,
            conversation,
            desk,
            citations,
            rows: Vec::new(),
            places: Vec::new(),
            count: 0,
            mood: Mood::Resting,
            trouble: messages.last().and_then(Trouble::of_answer),
            not_saved: None,
            saved_at: Instant::now(),
            news: HashMap::new(),
            put_off: Vec::new(),
            has_asked_for_title: false,
            is_replying: false,
            _hearing: hearing,
        };
        for message in messages {
            lesson.add(message, false, cx);
        }
        lesson.news.values_mut().for_each(|news| *news = News::Saved);
        lesson
    }

    pub fn id(&self) -> &str {
        self.session.id()
    }

    pub fn title(&self) -> &str {
        self.session.title()
    }

    pub fn session(&self) -> &Session {
        &self.session
    }

    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    /// The last answer of the tutor, also while it arrives.
    pub fn last_reply(&self) -> Option<&Entity<Reply>> {
        self.rows.iter().rev().find_map(|row| if let Row::Reply(reply) = row { Some(reply) } else { None })
    }

    pub fn mood(&self) -> &Mood {
        &self.mood
    }

    pub fn is_busy(&self) -> bool {
        self.mood != Mood::Resting
    }

    pub fn trouble(&self) -> Option<&Trouble> {
        self.trouble.as_ref()
    }

    pub fn not_saved(&self) -> Option<&SharedString> {
        self.not_saved.as_ref()
    }

    pub fn model(&self) -> (Model, ThinkingLevel) {
        self.conversation.model()
    }

    /// Whether there is anybody to ask in this lesson.
    pub fn has_model(&self) -> bool {
        !self.model().0.id().is_empty()
    }

    /// The next step is made with this model.
    pub fn choose(&mut self, model: Model, thinking: ThinkingLevel, cx: &mut Context<Self>) {
        self.conversation.choose(model, thinking);
        cx.notify();
    }

    /// The learner says something.
    pub fn send(&mut self, message: Message, cx: &mut Context<Self>) {
        keating_sound::play("chat.send");
        self.deliver(message, cx);
    }

    fn deliver(&mut self, message: Message, cx: &mut Context<Self>) {
        self.trouble = None;
        for message in self.put_off.drain(..) {
            self.conversation.send(message);
        }
        self.conversation.send(message);
        cx.notify();
    }

    pub fn ask(&mut self, words: &str, cx: &mut Context<Self>) {
        self.send(Message::typed(words, crate::clock::now()), cx);
    }

    /// Asks again after an answer that broke off.
    pub fn retry(&mut self, cx: &mut Context<Self>) {
        if self.conversation.retry() {
            self.trouble = None;
            cx.notify();
        }
    }

    /// Stops the tutor. Gives back what the learner had written in the meantime, so that it is not lost.
    pub fn stop(&mut self) -> Vec<Message> {
        let (words, news) = self.conversation.stop().into_iter().partition(|message| name_of_news(message).is_none());
        self.put_off.extend::<Vec<_>>(news);
        words
    }

    /// An activity tells the tutor what the learner did in it. True when the lesson is saved with it already.
    pub(crate) fn take_news(&mut self, news: &news::Message, cx: &mut Context<Self>) -> bool {
        let known = self.news.get(&news.id).copied();
        if known.is_none() {
            self.news.insert(news.id.clone(), News::Sent);
            self.deliver(Message::typed(&news.text, crate::clock::now()), cx);
        }
        known == Some(News::Saved)
    }

    /// Asks for the links in every answer again. A screen that looks references up somewhere else calls it when it
    /// has found them, and gives the text back as it is until then.
    pub fn cite_again(&self, cx: &mut Context<Self>) {
        for row in &self.rows {
            if let Row::Reply(reply) = row {
                reply.update(cx, |reply, cx| reply.cite_again(cx));
            }
        }
    }

    /// From now on this desk prepares the tutor. The screen beside the lesson was opened anew, and its tools with it.
    fn change_desk(&mut self, desk: Arc<dyn Desk>, citations: Option<Rc<dyn Citations>>, cx: &mut Context<Self>) {
        *self.desk.0.lock().unwrap_or_else(PoisonError::into_inner) = desk;
        self.citations = citations;
        for row in &self.rows {
            if let Row::Reply(reply) = row {
                reply.update(cx, |reply, cx| reply.cite_with(self.citations.clone(), cx));
            }
        }
    }

    fn hear(&mut self, event: Event, cx: &mut Context<Self>) {
        match event {
            Event::Working => (self.mood, self.is_replying) = (Mood::Working, false),
            Event::Waiting(trouble, pause) => self.mood = Mood::Waiting(trouble, pause),
            Event::Added(message) => {
                if message.role() == Role::ToolResult && !message.is_tool_error() {
                    keating_sound::play("chat.tool.complete");
                }
                self.add(message, false, cx);
                self.save(cx);
            }
            Event::Answering(message) => {
                self.mood = Mood::Working;
                self.add(message, true, cx);
            }
            Event::Changed(change) => {
                self.mood = Mood::Working;
                if let Some(Row::Reply(reply)) = self.rows.last() {
                    reply.update(cx, |reply, cx| reply.change(&change, cx));
                    if !self.is_replying && reply.read(cx).message().texts().any(|text| !text.is_empty()) {
                        self.is_replying = true;
                        keating_sound::play("chat.reply.start");
                    }
                }
                if self.saved_at.elapsed() >= SAVE_EVERY {
                    self.save(cx);
                }
            }
            Event::Answered(message) => {
                match self.rows.last() {
                    Some(Row::Reply(reply)) if reply.read(cx).is_arriving() => {
                        reply.update(cx, |reply, cx| reply.finish(message, cx));
                    }
                    _ => self.add(message, false, cx),
                }
                self.save(cx);
                self.record_shown(cx);
                self.mend(cx);
            }
            // What it gives back is added as a message.
            Event::ToolStarted { .. } => return,
            Event::Rewound(count) => self.rewind(count),
            Event::Resting(trouble) => {
                if trouble.as_ref().is_some_and(|trouble| trouble.kind == Kind::SignIn) {
                    // The learner is not signed in any more.
                    crate::keys::refresh(cx).detach_and_log_err(cx);
                }
                (self.mood, self.trouble) = (Mood::Resting, trouble);
                // Who stopped the tutor knows it already.
                match &self.trouble {
                    Some(trouble) if trouble.kind == Kind::Aborted => {}
                    Some(_) => keating_sound::play("chat.error"),
                    None if self.is_replying => keating_sound::play("chat.reply.complete"),
                    None => {}
                }
                self.save(cx);
                self.save_remarks(cx);
                self.ask_for_title(cx);
                cx.emit(LessonEvent::Rested);
            }
        }
        cx.notify();
    }

    fn add(&mut self, message: Message, is_arriving: bool, cx: &mut Context<Self>) {
        let index = self.count;
        self.count += 1;
        let row = match message.role() {
            Role::User => {
                if let Some(name) = name_of_news(&message) {
                    self.news.insert(name, News::InLesson);
                }
                Row::of_learner(&message)
            }
            Role::Assistant => {
                let (lesson, session) = (cx.weak_entity(), self.session.id().to_owned());
                let stands = Standing { lesson, session, index, citations: self.citations.clone() };
                Row::Reply(cx.new(|cx| Reply::new(message, stands, is_arriving, cx)))
            }
            Role::ToolResult => return self.take_result(&message, cx),
            Role::Other => return,
        };
        self.rows.push(row);
        self.places.push(index);
    }

    fn take_result(&mut self, message: &Message, cx: &mut Context<Self>) {
        // It belongs to the answer that asked for it, which is mostly the last one.
        for row in self.rows.iter().rev() {
            let Row::Reply(reply) = row else { continue };
            if reply.update(cx, |reply, cx| reply.take_result(message, cx)) {
                break;
            }
        }
        // The tutor changed a plan. The page of it is in this lesson, which is at work just now.
        if let Some(plan) = message.get("details")["plan"]["documentId"].as_str().map(str::to_owned) {
            cx.defer(move |cx| Lessons::read_again(&plan, cx));
        }
        for (quiz, grades) in grades_in(message) {
            for exercise in self.exercises(cx) {
                exercise.update(cx, |exercise, cx| exercise.grade(&quiz, &grades, cx));
            }
        }
    }

    fn exercises(&self, cx: &App) -> Vec<Entity<Exercise>> {
        let replies = self.rows.iter().filter_map(|row| if let Row::Reply(reply) = row { Some(reply) } else { None });
        replies.flat_map(|reply| reply.read(cx).exercises().cloned().collect::<Vec<_>>()).collect()
    }

    /// Forgets everything behind the first messages, because the learner asks for another answer.
    fn rewind(&mut self, count: usize) {
        let left = self.places.partition_point(|place| *place < count);
        self.rows.truncate(left);
        self.places.truncate(left);
        self.count = count;
        let (messages, _) = self.conversation.watch();
        let there: HashSet<_> = messages.iter().take(count).filter_map(name_of_news).collect();
        self.news.retain(|name, state| *state == News::Sent || there.contains(name));
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let (model, thinking) = self.conversation.model();
        self.session.update(self.conversation.to_save(), &model, thinking, &keating_store::now());
        self.saved_at = Instant::now();
        let new = self.news.iter().filter(|(_, state)| **state == News::InLesson);
        let new: Vec<_> = new.map(|(name, _)| name.clone()).collect();
        let saving = cx.keating().store.sessions().save(self.session.clone());
        cx.spawn(async move |this, cx| {
            let failure = saving.await.err();
            this.update(cx, |lesson, cx| {
                if failure.is_none() {
                    lesson.settle(new, cx);
                }
                lesson.not_saved = failure
                    .map(|failure| sentence(failure, "This lesson could not be saved. Your words are still here."));
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// The lesson is saved with these messages of activities, so they need not be told again.
    fn settle(&mut self, names: Vec<String>, cx: &mut Context<Self>) {
        let exercises = self.exercises(cx);
        for name in names {
            if let Some(receipt) = name.strip_prefix(DEED) {
                for exercise in &exercises {
                    exercise.update(cx, |exercise, cx| exercise.was_heard(receipt, cx));
                }
            }
            self.news.insert(name, News::Saved);
        }
    }

    /// Remembers the activities of the last answer, so that the learner finds a task again without the chat.
    fn record_shown(&self, cx: &App) {
        let exercises = self.last_reply().into_iter().flat_map(|reply| reply.read(cx).exercises());
        let documents = exercises.filter_map(|exercise| match &exercise.read(cx).activity().state {
            State::Ready(document) => Some(document.clone()),
            _ => None,
        });
        let documents: Vec<_> = documents.collect();
        let (store, session) = (cx.keating().store.clone(), self.id().to_owned());
        cx.keating().runtime.spawn(async move {
            for document in documents {
                if let Err(failure) = store.learning().present(&document, &session).await {
                    // Like every change it is kept in memory, and written when the disk allows it.
                    keating_core::note!("an activity of a lesson was not recorded: {failure}");
                }
            }
        });
    }

    /// Reads what the learner said about the teaching, such as "I'm lost".
    fn save_remarks(&self, cx: &App) {
        let (store, session) = (cx.keating().store.clone(), self.session.clone());
        cx.keating().runtime.spawn(async move {
            let title = (session.title_source() != TitleSource::Messages).then(|| session.title());
            let saved = store.learning().save_remarks(session.messages(), session.id(), title).await;
            if let Err(failure) = saved {
                // Every save reads all messages again.
                keating_core::note!("the remarks in a lesson were not saved: {failure}");
            }
        });
    }

    /// Lets the model name a lesson that has only the learner's first words for a title.
    fn ask_for_title(&mut self, cx: &mut Context<Self>) {
        let is_whole = self.trouble.is_none() && self.last_reply().is_some_and(|reply| !reply.read(cx).was_stopped());
        if self.has_asked_for_title || !is_whole || !self.session.wants_title() {
            return;
        }
        self.has_asked_for_title = true;
        let suggesting = work(titles::suggest(&cx.keating().answers, &self.session, &self.model().0), cx);
        cx.spawn(async move |this, cx| {
            let Some(title) = suggesting.await else { return };
            this.update(cx, |lesson, cx| {
                // The learner may have named it in the meantime.
                if lesson.session.wants_title() {
                    lesson.session.rename(&title, true, &keating_store::now());
                    drop(cx.keating().store.sessions().rename(lesson.id(), &title, true));
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }

    /// Asks the tutor to write an activity again that cannot be shown. That is its
    /// mistake and not the learner's. After a few times in a row the learner has to ask.
    fn mend(&self, cx: &mut Context<Self>) {
        let Some(reply) = self.last_reply().map(|reply| reply.read(cx)) else { return };
        // An answer that was stopped or broke off is asked for again by the learner.
        if Trouble::of_answer(reply.message()).is_some() {
            return;
        }
        let is_one_right = reply.exercises().next().is_some();
        let failed: Vec<_> = reply.failed().map(|(header, problem)| (header.clone(), problem.clone())).collect();
        if !is_one_right && failed.is_empty() {
            return;
        }
        let store = cx.keating().store.clone();
        let reading = work(async move { store.activities().texts([REPAIRS_KEY.to_owned()]).await }, cx);
        cx.spawn(async move |this, cx| {
            // Without the list a broken activity is asked for once more, nothing worse.
            let saved = reading.await.unwrap_or_default();
            this.update(cx, |lesson, cx| {
                let session = lesson.id().to_owned();
                let requests = cx.keating().lessons.clone().update(cx, |lessons, cx| {
                    let repairs = lessons
                        .repairs
                        .get_or_insert_with(|| Repairs::read(saved.get(REPAIRS_KEY).map(String::as_str)));
                    if is_one_right {
                        repairs.succeeded();
                    }
                    let now = keating_store::now();
                    let requests = failed.iter().filter_map(|(header, problem)| {
                        let attempt = repairs.claim(&header.id, problem, false)?;
                        let name = format!("{DEED}{}", keating_store::new_id());
                        repair(header, &session, problem, attempt, &name, &now)
                    });
                    let requests: Vec<_> = requests.collect();
                    if !requests.is_empty() {
                        let list = repairs.json().to_string();
                        drop(cx.keating().store.activities().set(REPAIRS_KEY, &list));
                    }
                    requests
                });
                for request in requests {
                    lesson.take_news(&request, cx);
                }
            })
            .ok();
        })
        .detach();
    }

    /// Notes that the learner left the lesson.
    fn leave(&self, cx: &App) -> impl Future<Output = ()> + Send + use<> {
        let (store, session) = (cx.keating().store.clone(), self.id().to_owned());
        async move {
            if let Err(failure) = store.learning().end_visit(Some(&session)).await {
                keating_core::note!("the end of a visit was not saved: {failure}");
            }
        }
    }
}

/// The name of what an activity told the tutor. Nothing for the learner's own words.
fn name_of_news(message: &Message) -> Option<String> {
    let response = message.texts().find_map(keating_contracts::learner_response::read)?;
    response["id"].as_str().map(str::to_owned)
}

/// The grades that a tool of the tutor gave, by the quiz that they belong to.
fn grades_in(result: &Message) -> Vec<(String, Vec<Grade>)> {
    let tags = result.texts().flat_map(tags::split).filter_map(|part| match part {
        tags::Part::Tag(tag) if tag.kind == TagKind::QuizGrade => tag.data(),
        _ => None,
    });
    let grades = tags.filter_map(|data| {
        let quiz = data["resultId"].as_str()?.to_owned();
        Some((quiz, Vec::<Grade>::deserialize(&data["grades"]).ok()?))
    });
    grades.collect()
}

/// The desk of a lesson, which can change while the lesson goes on.
struct Desks(Mutex<Arc<dyn Desk>>);

impl Desk for Desks {
    fn brief(&self) -> Boxed<'_, Result<Brief>> {
        let now = self.0.lock().unwrap_or_else(PoisonError::into_inner).clone();
        Box::pin(async move { now.brief().await })
    }
}

/// The lessons that are open. One in which the tutor still works stays open while the learner looks at something else.
#[derive(Default)]
pub struct Lessons {
    open: Vec<Entity<Lesson>>,
    /// The broken activities that the tutor was asked for again. Nothing until the first one.
    repairs: Option<Repairs>,
    drafts: HashMap<String, Draft>,
}

/// What the learner began to write and has not sent.
#[derive(Clone, Default)]
pub struct Draft {
    pub words: String,
    pub quotes: QuoteDraft,
}

impl Lessons {
    /// The lesson that was opened last.
    #[cfg(feature = "driver")]
    pub(crate) fn last(&self) -> Option<&Entity<Lesson>> {
        self.open.last()
    }

    /// Every place on a page that shows this document.
    pub(crate) fn exercises<'a>(document: &'a str, cx: &'a App) -> impl Iterator<Item = Entity<Exercise>> + 'a {
        let lessons = cx.keating().lessons.read(cx);
        let exercises = lessons.open.iter().flat_map(|lesson| lesson.read(cx).exercises(cx));
        exercises.filter(move |exercise| exercise.read(cx).work().is_some_and(|work| work.document.id == document))
    }

    /// Shows a document as it is kept now, wherever it is on a page. Not for a caller that an exercise calls.
    pub(crate) fn read_again(document: &str, cx: &mut App) {
        for exercise in Self::exercises(document, cx).collect::<Vec<_>>() {
            exercise.update(cx, |exercise, cx| exercise.read_again(cx));
        }
    }

    /// Remembers a draft until the app ends, under the name of its lesson or of what a new one is about.
    pub fn keep_draft(&mut self, name: &str, draft: Draft) {
        if draft.words.trim().is_empty() && draft.quotes.quotes().is_empty() {
            self.drafts.remove(name);
        } else {
            self.drafts.insert(name.to_owned(), draft);
        }
    }

    pub fn draft(&self, name: &str) -> Draft {
        self.drafts.get(name).cloned().unwrap_or_default()
    }

    /// Opens a saved lesson, or gives back the one that is open already. Nothing when it does not exist any more.
    pub fn open(id: &str, beside: Option<&Subject>, cx: &mut App) -> Task<Result<Option<Entity<Lesson>>>> {
        let lessons = cx.keating().lessons.clone();
        if let Some(lesson) = lessons.read(cx).open.iter().find(|lesson| lesson.read(cx).id() == id).cloned() {
            if let Some(subject) = beside {
                let desk = crate::models::desk(id, beside, cx);
                lesson.update(cx, |lesson, cx| lesson.change_desk(desk, subject.citations.clone(), cx));
            }
            return Task::ready(Ok(Some(lesson)));
        }
        let (store, id, beside) = (cx.keating().store.clone(), id.to_owned(), beside.cloned());
        let reading = work(async move { tokio::try_join!(store.sessions().get(&id), store.providers().all()) }, cx);
        cx.spawn(async move |cx: &mut AsyncApp| {
            let (Some(mut session), servers) = reading.await? else { return Ok(None) };
            if let Some(subject) = &beside {
                session = about(session, subject);
            }
            Ok(Some(cx.update(|cx| {
                let model = session.model().and_then(|saved| crate::models::of_lesson(&saved, &servers, cx));
                let model = model.or_else(|| crate::models::chosen(cx).map(|(model, _)| model));
                let thinking = session.thinking_level();
                // Without anybody to ask it can still be read. `find_models` gives it a model later.
                let model = model.unwrap_or_else(|| Model::new(Default::default()));
                Self::keep(session, model, thinking, beside.as_ref(), cx)
            })))
        })
    }

    /// Gives a model to the lessons that were opened while there was nobody to ask.
    pub(crate) fn find_models(cx: &mut App) {
        let Some((model, thinking)) = crate::models::chosen(cx) else { return };
        for lesson in cx.keating().lessons.read(cx).open.clone() {
            if !lesson.read(cx).has_model() {
                lesson.update(cx, |lesson, cx| lesson.choose(model.clone(), thinking, cx));
            }
        }
    }

    /// Begins a new lesson. It is saved with the first message.
    pub fn begin(model: Model, thinking: ThinkingLevel, beside: Option<&Subject>, cx: &mut App) -> Entity<Lesson> {
        let mut session = Session::new(&keating_store::new_id(), &keating_store::now(), &model, thinking);
        if let Some(subject) = beside {
            session = about(session, subject);
        }
        Self::keep(session, model, thinking, beside, cx)
    }

    /// Opens the lesson. Those in which the tutor is still at work stay, the others are left.
    fn keep(
        session: Session,
        model: Model,
        thinking: ThinkingLevel,
        beside: Option<&Subject>,
        cx: &mut App,
    ) -> Entity<Lesson> {
        let desk = crate::models::desk(session.id(), beside, cx);
        let citations = beside.and_then(|subject| subject.citations.clone());
        let lesson = cx.new(|cx| Lesson::new(session, model, thinking, desk, citations, cx));
        cx.keating().lessons.clone().update(cx, |lessons, cx| {
            lessons.open.retain(|lesson| lesson.read(cx).is_busy());
            lessons.open.push(lesson.clone());
        });
        lesson
    }

    /// Notes for every open lesson that the learner left it, because the app ends.
    pub(crate) fn leave_all(cx: &App) -> impl Future<Output = ()> + Send + use<> {
        let open = cx.keating().lessons.read(cx).open.iter();
        let leaving: Vec<_> = open.map(|lesson| lesson.read(cx).leave(cx)).collect();
        async move {
            for leaving in leaving {
                leaving.await;
            }
        }
    }
}

/// Notes what the lesson is about, so that the list leads back to it. Older ones may not say it yet.
fn about(session: Session, subject: &Subject) -> Session {
    session.about(&subject.about, Home::new(&subject.name, &subject.place.page()).as_ref())
}

/// A failure in the words of the learner, for a screen.
pub fn sentence(failure: Failure, general: &'static str) -> SharedString {
    failure.for_learner(general).into_owned().into()
}
