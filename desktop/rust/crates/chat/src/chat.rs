//! The view of a conversation.

use std::collections::{HashMap, HashSet};

use gpui::{
    AnyElement, App, Context, Entity, EntityId, EventEmitter, IntoElement, Pixels, Point, Render, Role, SharedString,
    Subscription, Task, WeakEntity, Window, anchored,
    base::TextViewState,
    component::message_scroller::{MessageScroller, MessageScrollerState},
    deferred, div,
    prelude::*,
    px,
};
use keating_activities::{Act, Activity, Ask, Known};
use keating_contracts::{
    message::Message,
    model::{Model, ThinkingLevel},
    passage_quote::{Passage, Quote, QuotedTurn, Source, SourceKind},
    session_list,
};
use keating_frame::{
    ActiveKeating as _, Draft, Exercise, ExerciseEvent, Keating, Lesson, LessonEvent, Lessons, Reply, Row, Subject,
    browse, models, offline, plans::Proposal, sentence,
};
use keating_kit::{
    ActiveLook as _, Entry, Glyph, alarm, button, choice, hint, icon_button, item, loading, loading_block, menu, named,
    rem, segmented,
};
use keating_tutor::{offline::ID as OFFLINE, trouble::Kind};

use crate::{
    Welcome,
    composer::{Composer, ComposerEvent},
    connect::{Connect, ConnectEvent},
    plan_change::PlanChange,
    transcript, welcome,
};

/// So many chats about the same thing the menu offers.
const MOST_OTHERS: usize = 8;

/// What a screen may want to know of the conversation in it.
pub enum ChatEvent {
    /// Another lesson is on the page. Nothing for a new one, until its first message.
    Opened(Option<String>),
    /// This was sent in the learner's name, with the quotes in it.
    Sent(SharedString),
    /// The tutor is done with its answer. [`Chat::last_answer`] has it.
    Rested,
    /// The learner chose another of the [`Ways`]. The screen keeps the choice, and says it with `set_ways`.
    Way(usize),
    /// The learner wants to see where a passage comes from. Those of an answer the chat shows itself.
    Reveal(Quote),
}

/// The ways in which the tutor can answer here, such as "Guide me" and "Just answer".
#[derive(Clone, Debug)]
pub struct Ways {
    /// What is chosen, such as "How Keating answers".
    pub label: SharedString,
    pub ways: Vec<Way>,
    pub chosen: usize,
}

#[derive(Clone, Debug)]
pub struct Way {
    pub name: SharedString,
    /// What it means, in a few words.
    pub says: SharedString,
}

pub struct Chat {
    subject: Option<Subject>,
    welcome: Welcome,
    ways: Option<Ways>,
    /// Short answers that the learner can send with one click.
    suggestions: Vec<SharedString>,
    /// The lesson on the page. Nothing before the first message of a new one.
    lesson: Option<Entity<Lesson>>,
    /// Who was chosen here for a lesson that has not begun.
    next_model: Option<(Model, ThinkingLevel)>,
    /// Under which name the unsent words on the page are remembered: that of the lesson, or what a new one is about.
    page: String,
    composer: Entity<Composer>,
    /// Asks for a key, when there is nobody to answer or the learner wants another one.
    connect: Option<Entity<Connect>>,
    /// It asks because there is nobody. It goes away when somebody is there, wherever the key was given.
    has_nobody: bool,
    scroller: Entity<MessageScrollerState>,
    exercises: HashMap<EntityId, Held>,
    /// The changes of a plan that the tutor proposed, by their names.
    plan_changes: HashMap<String, Entity<PlanChange>>,
    /// The thoughts that the learner opened, by message and piece.
    pub(crate) open_thoughts: HashSet<(usize, usize)>,
    marked: Option<Marked>,
    problem: Option<SharedString>,
    /// What the learner or the screen asked for while a lesson was being opened, or before it was known who can answer.
    next: Vec<Request>,
    _opening: Option<Task<()>>,
    _following: Vec<Subscription>,
}

/// What the page has of an activity.
enum Held {
    /// The learner's work is still being read.
    Reading {
        _waiting: Subscription,
    },
    View {
        activity: Entity<Activity>,
        _hearing: [Subscription; 3],
    },
}

/// A passage of an answer that the learner marked.
struct Marked {
    passage: Passage,
    at: Point<Pixels>,
    text: WeakEntity<TextViewState>,
}

enum Request {
    Send(String),
    Quote(Passage),
}

impl EventEmitter<ChatEvent> for Chat {}

impl Chat {
    /// The ordinary lesson. Nothing is open yet: call [`Chat::open`] or [`Chat::begin`].
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::make(None, Welcome::of_a_lesson(), window, cx)
    }

    /// A conversation about something that a screen shows. It opens the given lesson when that is about the same
    /// thing, else the last one that is, else it begins a new one.
    pub fn beside(
        subject: Subject,
        welcome: Welcome,
        lesson: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let sessions = cx.keating().store.sessions().list().borrow().clone();
        let there = session_list::chosen_or_latest(&sessions, Some(&subject.about), lesson.unwrap_or_default());
        let there = there.map(|session| session.id().to_owned());
        let mut chat = Self::make(Some(subject), welcome, window, cx);
        if let Some(id) = there {
            chat.open(id, window, cx);
        }
        chat
    }

    fn make(subject: Option<Subject>, welcome: Welcome, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| Composer::new(window, cx));
        cx.subscribe_in(&composer, window, Self::hear_composer).detach();
        cx.observe_global_in::<Keating>(window, Self::go_on).detach();
        cx.on_release(|chat, cx| chat.keep_draft(cx)).detach();
        let mut chat = Self {
            subject,
            welcome,
            ways: None,
            suggestions: Vec::new(),
            lesson: None,
            next_model: None,
            page: String::new(),
            composer,
            connect: None,
            has_nobody: false,
            scroller: cx.new(|cx| MessageScrollerState::new(0, cx)),
            exercises: HashMap::new(),
            plan_changes: HashMap::new(),
            open_thoughts: HashSet::new(),
            marked: None,
            problem: None,
            next: Vec::new(),
            _opening: None,
            _following: Vec::new(),
        };
        // Nothing is written here yet. What the learner began before and did not send comes back.
        chat.page = chat.new_page();
        let draft = cx.keating().lessons.read(cx).draft(&chat.page);
        chat.composer.update(cx, |composer, cx| composer.go_on_with(draft, window, cx));
        chat
    }

    /// The lesson on the page. Nothing before the first message of a new one.
    pub fn lesson(&self) -> Option<&Entity<Lesson>> {
        self.lesson.as_ref()
    }

    /// The title of the lesson, once it has one.
    pub fn title(&self, cx: &App) -> Option<SharedString> {
        let title = self.lesson.as_ref()?.read(cx).title();
        (!title.is_empty()).then(|| title.to_owned().into())
    }

    pub fn is_busy(&self, cx: &App) -> bool {
        self.lesson.as_ref().is_some_and(|lesson| lesson.read(cx).is_busy())
    }

    /// The text of the tutor's last answer. Empty when there is none, or it broke off before it said anything.
    pub fn last_answer(&self, cx: &App) -> String {
        let reply = self.lesson.as_ref().and_then(|lesson| lesson.read(cx).last_reply().cloned());
        reply.map(|reply| reply.read(cx).text()).unwrap_or_default()
    }

    /// Puts the keyboard where the learner writes.
    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.update(cx, |composer, cx| composer.focus(window, cx));
    }

    pub fn set_welcome(&mut self, welcome: Welcome, cx: &mut Context<Self>) {
        self.welcome = welcome;
        cx.notify();
    }

    pub(crate) fn refresh_welcome(&mut self, cx: &mut Context<Self>) {
        self.welcome.refresh();
        cx.notify();
    }

    /// Offers the ways in which the tutor can answer here, under the field.
    pub fn set_ways(&mut self, ways: Ways, cx: &mut Context<Self>) {
        self.ways = Some(ways);
        cx.notify();
    }

    /// Offers short answers above the field while the tutor waits for one, such as "Give me a hint".
    pub fn suggest(&mut self, answers: Vec<SharedString>, cx: &mut Context<Self>) {
        self.suggestions = answers;
        cx.notify();
    }

    /// Sends this in the learner's name, about these passages. While the tutor is busy it waits until the next step.
    pub fn ask(&mut self, words: &str, about: Vec<Quote>, window: &mut Window, cx: &mut Context<Self>) {
        let quotes = about.into_iter().filter_map(|quote| Some(quote.within_limits()?.quote)).collect();
        let turn = QuotedTurn { quotes, question: words.to_owned() };
        self.take(Request::Send(turn.write()), window, cx);
    }

    /// Puts words into the field. The learner reads them first, and sends them.
    pub fn propose(&mut self, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.update(cx, |composer, cx| {
            composer.give_back(words, window, cx);
            composer.focus(window, cx);
        });
    }

    /// Takes a passage or some lines along with the message that the learner writes next.
    pub fn quote(&mut self, quote: Quote, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(passage) = quote.within_limits() {
            self.take(Request::Quote(passage), window, cx);
        }
    }

    fn take(&mut self, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        if self.must_wait(cx) {
            cx.notify();
            return self.next.push(request);
        }
        match request {
            Request::Send(message) => self.send(message, window, cx),
            Request::Quote(passage) => {
                self.composer.update(cx, |composer, cx| composer.quote(passage, window, cx));
            }
        }
    }

    fn must_wait(&self, cx: &App) -> bool {
        self._opening.is_some() || (self.model(cx).is_none() && !is_known(cx))
    }

    /// Does what had to wait, if it need not wait any more.
    fn go_on(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.next.is_empty() && !self.must_wait(cx) {
            for request in std::mem::take(&mut self.next) {
                self.take(request, window, cx);
            }
        }
    }

    /// Clears the page for a new lesson. It is kept from the first message on.
    pub fn begin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self._opening = None;
        self.turn_to(self.new_page(), window, cx);
        self.show(None, cx);
        self.focus(window, cx);
    }

    pub fn open(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let opening = Lessons::open(&id, self.subject.as_ref(), cx);
        self.turn_to(id, window, cx);
        self._opening = Some(cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let opened = opening.await;
            this.update_in(cx, |chat, window, cx| {
                chat._opening = None;
                match opened {
                    Ok(Some(lesson)) => chat.show(Some(lesson), cx),
                    Ok(None) => {
                        chat.show(None, cx);
                        chat.problem = Some("This lesson is not here any more. It may have been deleted.".into());
                    }
                    Err(failure) => {
                        chat.problem = Some(sentence(failure, "This lesson could not be opened. Try again."));
                    }
                }
                chat.go_on(window, cx);
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn show(&mut self, lesson: Option<Entity<Lesson>>, cx: &mut Context<Self>) {
        (self.problem, self.marked) = (None, None);
        (self.exercises, self.open_thoughts) = (HashMap::new(), HashSet::new());
        let count = lesson.as_ref().map_or(0, |lesson| lesson.read(cx).rows().len());
        self.scroller.update(cx, |scroller, cx| {
            scroller.reset(count, cx);
            scroller.scroll_to_end(cx);
        });
        let following = lesson.iter().flat_map(|lesson| {
            let following = cx.observe(lesson, |chat, _, cx| chat.follow(cx));
            let hearing = cx.subscribe(lesson, |_, _, event: &LessonEvent, cx| match event {
                LessonEvent::Rested => cx.emit(ChatEvent::Rested),
            });
            [following, hearing]
        });
        self._following = following.collect();
        let id = lesson.as_ref().map(|lesson| lesson.read(cx).id().to_owned());
        (self.lesson, self.next_model) = (lesson, None);
        cx.emit(ChatEvent::Opened(id));
        cx.notify();
    }

    /// The name of the page on which a new lesson begins.
    fn new_page(&self) -> String {
        self.subject.as_ref().map(|subject| subject.about.clone()).unwrap_or_default()
    }

    /// Remembers what the learner began to write here, and goes on with what they began there.
    fn turn_to(&mut self, page: String, window: &mut Window, cx: &mut Context<Self>) {
        self.keep_draft(cx);
        let draft = cx.keating().lessons.read(cx).draft(&page);
        self.page = page;
        self.composer.update(cx, |composer, cx| composer.go_on_with(draft, window, cx));
    }

    fn keep_draft(&self, cx: &mut App) {
        let draft = self.composer.read(cx).draft(cx);
        cx.keating().lessons.clone().update(cx, |lessons, _| lessons.keep_draft(&self.page, draft));
    }

    /// Something in the lesson changed: a new row, more of an answer, or an answer that is gone.
    fn follow(&mut self, cx: &mut Context<Self>) {
        let count = self.lesson.as_ref().map_or(0, |lesson| lesson.read(cx).rows().len());
        self.scroller.update(cx, |scroller, cx| {
            let before = scroller.item_count();
            if count < before {
                scroller.reset(count, cx);
            } else {
                scroller.append(count - before, cx);
                // The last answer grows, and what a tool gave back can change the one before.
                scroller.remeasure_items(count.saturating_sub(2)..count, cx);
            }
        });
        cx.notify();
    }

    fn hear_composer(
        &mut self,
        _: &Entity<Composer>,
        event: &ComposerEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            ComposerEvent::Send(message) => self.take(Request::Send(message.clone()), window, cx),
            ComposerEvent::Stop => {
                let unread =
                    self.lesson.as_ref().map(|lesson| lesson.update(cx, |lesson, _| lesson.stop())).unwrap_or_default();
                self.give_back(&unread, window, cx);
            }
            ComposerEvent::Think(level) => {
                if let Some((model, _)) = self.model(cx) {
                    self.choose(model, *level, cx);
                }
            }
            ComposerEvent::Reveal(quote) => self.reveal(quote, cx),
        }
    }

    /// Puts messages that the tutor has not read back into the field.
    fn give_back(&mut self, messages: &[Message], window: &mut Window, cx: &mut Context<Self>) {
        let words: Vec<_> = messages.iter().flat_map(Message::texts).collect();
        if !words.is_empty() {
            self.composer.update(cx, |composer, cx| composer.give_back(&words.join("\n\n"), window, cx));
        }
    }

    fn send(&mut self, message: String, window: &mut Window, cx: &mut Context<Self>) {
        let lesson = self.lesson.clone().or_else(|| {
            let (model, thinking) = self.model(cx)?;
            Some(Lessons::begin(model, thinking, self.subject.as_ref(), cx))
        });
        let message = Message::typed(&message, keating_frame::now());
        let Some(lesson) = lesson else {
            // Nobody can answer yet. The words must not be lost while the learner looks for a key.
            self.give_back(&[message], window, cx);
            // The card may be at work, with a sign-in or a download.
            if self.connect.is_none() {
                self.connect(None, window, cx);
            }
            return;
        };
        if self.lesson.is_none() {
            // What stands in the field from now on belongs to this lesson.
            let page = std::mem::replace(&mut self.page, lesson.read(cx).id().to_owned());
            cx.keating().lessons.clone().update(cx, |lessons, _| lessons.keep_draft(&page, Draft::default()));
            self.show(Some(lesson.clone()), cx);
        }
        let sent = message.texts().collect::<String>();
        lesson.update(cx, |lesson, cx| lesson.send(message, cx));
        self.scroller.update(cx, |scroller, cx| scroller.scroll_to_end(cx));
        cx.emit(ChatEvent::Sent(sent.into()));
    }

    pub(crate) fn retry(&mut self, cx: &mut Context<Self>) {
        if let Some(lesson) = &self.lesson {
            lesson.update(cx, |lesson, cx| lesson.retry(cx));
        }
    }

    /// Asks the learner who should answer. `wanted` is the model that cannot answer yet, when there is one.
    pub(crate) fn connect(
        &mut self,
        wanted: Option<Model>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<Connect> {
        let connect = cx.new(|cx| Connect::new(wanted, window, cx));
        cx.subscribe_in(&connect, window, |chat, _, event: &ConnectEvent, window, cx| {
            chat.connect = None;
            chat.focus(window, cx);
            if let ConnectEvent::Connected(model) = event {
                // With a new key for the same provider the lesson stays with its own model.
                let is_new = |now: &Model| {
                    now.provider() != model.provider() || (model.provider() == OFFLINE && now.id() != model.id())
                };
                if let Some((_, thinking)) = chat.model(cx).filter(|(now, _)| is_new(now)) {
                    chat.choose(model.clone(), thinking, cx);
                }
                // The question that could not be answered is still there.
                if chat.is_not_let_in(cx) {
                    chat.retry(cx);
                }
            }
            cx.notify();
        })
        .detach();
        self.connect = Some(connect.clone());
        cx.notify();
        connect
    }

    /// Sends the learner to their browser to sign in, and then asks again.
    pub(crate) fn sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let connect = self.connect(None, window, cx);
        connect.update(cx, |connect, cx| connect.sign_in(cx));
    }

    /// Asks for what the model of this lesson needs before it can answer.
    pub(crate) fn connect_wanted(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let wanted = self.model(cx).map(|(model, _)| model);
        self.connect(wanted, window, cx);
    }

    /// Whether the last question failed because there was no key, no sign-in or no download for it.
    fn is_not_let_in(&self, cx: &App) -> bool {
        let trouble = self.lesson.as_ref().and_then(|lesson| lesson.read(cx).trouble());
        trouble.is_some_and(|trouble| matches!(trouble.kind, Kind::Auth | Kind::SignIn | Kind::Download))
    }

    /// Who answers here: the model of the lesson, or the one a new lesson would begin with.
    fn model(&self, cx: &App) -> Option<(Model, ThinkingLevel)> {
        let of_lesson = self.lesson.as_ref().map(|lesson| lesson.read(cx)).filter(|lesson| lesson.has_model());
        of_lesson.map(Lesson::model).or_else(|| self.next_model.clone()).or_else(|| models::chosen(cx))
    }

    fn choose(&mut self, model: Model, thinking: ThinkingLevel, cx: &mut Context<Self>) {
        let thinking = model.nearest_thinking_level(thinking);
        models::remember(&model, thinking, cx);
        if let Some(lesson) = &self.lesson {
            lesson.update(cx, |lesson, cx| lesson.choose(model, thinking, cx));
        } else {
            self.next_model = Some((model, thinking));
        }
        cx.notify();
    }

    /// The card for a change of a plan that the tutor proposed. What the learner says to it is kept in the store.
    pub(crate) fn plan_change(&mut self, proposal: Proposal, cx: &mut App) -> Entity<PlanChange> {
        let entry = self.plan_changes.entry(proposal.id.clone());
        entry.or_insert_with(|| cx.new(|cx| PlanChange::new(proposal, cx))).clone()
    }

    /// The view of an activity. It is made once the learner's work in it is read, and stays as long as the lesson
    /// is on the page.
    pub(crate) fn activity(
        &mut self,
        exercise: &Entity<Exercise>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let id = exercise.entity_id();
        if let Some(Held::View { activity, .. }) = self.exercises.get(&id) {
            return activity.clone().into_any_element();
        }
        let waiting = cx.observe(exercise, |_, _, cx| cx.notify());
        self.exercises.insert(id, Held::Reading { _waiting: waiting });
        let there = exercise.read(cx);
        if let Some(trouble) = there.trouble().cloned() {
            let exercise = exercise.clone();
            let again = button(("read again", id), "Try again")
                .small()
                .on_click(move |_, _, cx| exercise.update(cx, |exercise, cx| exercise.open(cx)));
            return div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.4))
                .child(alarm(trouble, cx))
                .child(again)
                .into_any_element();
        }
        let Some(now) = known(there) else { return loading_block("Reading your work", cx).into_any_element() };
        let activity = cx.new(|cx| Activity::new(now, window, cx));
        let acting = cx.subscribe(&activity, {
            let exercise = exercise.downgrade();
            move |_, _, act: &Act, cx| {
                let Act { node, deed, sentence } = act.clone();
                exercise.update(cx, |exercise, cx| exercise.act(node, deed, sentence, cx)).ok();
            }
        });
        let hearing = cx.subscribe(exercise, {
            let activity = activity.downgrade();
            move |_, exercise, event: &ExerciseEvent, cx| {
                let known = known(exercise.read(cx));
                activity
                    .update(cx, |activity, cx| match (event, known) {
                        (ExerciseEvent::Refused(reason), _) => activity.refuse(reason.clone(), cx),
                        (ExerciseEvent::Changed, Some(known)) => activity.take(known, cx),
                        (ExerciseEvent::Changed, None) => {}
                    })
                    .ok();
            }
        });
        let asking = cx.subscribe_in(&activity, window, |chat, _, ask: &Ask, window, cx| {
            chat.propose(&ask.0, window, cx);
        });
        self.exercises.insert(id, Held::View { activity: activity.clone(), _hearing: [acting, hearing, asking] });
        activity.into_any_element()
    }

    /// A link in an answer: a reference that the screen beside the chat opens, or an address for the browser.
    pub(crate) fn follow_link(&mut self, link: &str, window: &mut Window, cx: &mut Context<Self>) {
        let citations = self.subject.as_ref().and_then(|subject| subject.citations.clone());
        if citations.is_some_and(|citations| citations.open(link, window, cx)) {
            return;
        }
        browse(link, cx);
    }

    /// Shows where a passage comes from.
    pub(crate) fn reveal(&mut self, quote: &Quote, cx: &mut Context<Self>) {
        if quote.source.kind != SourceKind::Message {
            return cx.emit(ChatEvent::Reveal(quote.clone()));
        }
        let Some(lesson) = &self.lesson else { return };
        let is_source = |row: &Row| matches!(row, Row::Reply(reply) if reply.read(cx).name() == quote.source.id);
        if let Some(index) = lesson.read(cx).rows().iter().position(is_source) {
            self.scroller.update(cx, |scroller, cx| scroller.scroll_to_item(index, cx));
        }
    }

    /// The learner marked something in an answer, or nothing any more.
    pub(crate) fn mark(
        &mut self,
        passage: Option<(String, Option<Point<Pixels>>)>,
        reply: &Entity<Reply>,
        text: WeakEntity<TextViewState>,
        cx: &mut Context<Self>,
    ) {
        self.marked = passage.and_then(|(words, at)| {
            let passage = Quote::new(source_of(reply.read(cx)), words).within_limits()?;
            Some(Marked { passage, at: at?, text })
        });
        cx.notify();
    }

    /// Quotes what is marked in this answer, or all of it.
    pub(crate) fn quote_reply(&mut self, reply: &Entity<Reply>, window: &mut Window, cx: &mut Context<Self>) {
        let source = source_of(reply.read(cx));
        let marked = self.marked.take_if(|marked| marked.passage.quote.source == source);
        let passage = match marked {
            Some(marked) => Some(marked.passage),
            None => Quote::new(source, reply.read(cx).text()).within_limits(),
        };
        if let Some(passage) = passage {
            self.take(Request::Quote(passage), window, cx);
        }
    }

    /// The small bar beside a passage that the learner marked.
    fn quote_bar(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let marked = self.marked.as_ref()?;
        let of = cx.colours();
        let quote = cx.listener(|chat, _, window, cx| {
            if let Some(marked) = chat.marked.take() {
                marked.text.update(cx, |text, cx| text.clear_selection(cx)).ok();
                chat.take(Request::Quote(marked.passage), window, cx);
            }
        });
        let bar = named("marked", Role::Toolbar, "Selected text")
            .occlude()
            .p(rem(0.15))
            .rounded(rem(0.1923))
            .border_1()
            .border_color(of.line_strong)
            .bg(of.card)
            .child(button("quote-marked", "Quote").ghost().small().glyph(Glyph::Quote).on_click(quote));
        let below = Point { x: marked.at.x, y: marked.at.y + px(14.0) };
        Some(deferred(anchored().position(below).snap_to_window().child(bar)))
    }

    fn row(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(lesson) = self.lesson.clone() else { return div().into_any_element() };
        let rows = lesson.read(cx).rows();
        let is_last = index + 1 == rows.len();
        // What the tutor says after it used a tool belongs to the same answer.
        let goes_on = index > 0 && matches!(rows.get(index - 1), Some(Row::Reply(_)));
        let is_mended = matches!(rows.get(index + 1), Some(Row::Mending));
        let row = match rows.get(index) {
            Some(Row::Learner(said)) => {
                let said = said.clone();
                transcript::learner(&said, index, cx)
            }
            Some(Row::Deed(deed)) => transcript::deed(deed, index, cx),
            Some(Row::Reply(reply)) => {
                let reply = reply.clone();
                let place = transcript::Place { index, goes_on, is_last, is_mended };
                transcript::reply(self, &reply, place, window, cx)
            }
            // The answer before it says so. It can still be the last one, with a trouble under it.
            Some(Row::Mending) if is_last => div().into_any_element(),
            Some(Row::Mending) | None => return div().into_any_element(),
        };
        let trouble = lesson.read(cx).trouble().filter(|_| is_last).cloned();
        let mood = transcript::mood(lesson.read(cx), cx).filter(|_| is_last);
        div()
            .flex()
            .justify_center()
            .child(
                div()
                    .w_full()
                    .max_w(rem(33.0))
                    .px(rem(0.8))
                    .pt(rem(if goes_on { 0.0 } else { 0.45 }))
                    .pb(rem(0.45))
                    .flex()
                    .flex_col()
                    .gap(rem(0.4))
                    .child(row)
                    .children(mood)
                    .children(trouble.map(|trouble| transcript::trouble(&trouble, cx))),
            )
            .into_any_element()
    }

    /// The menu with everybody who can answer. An ordinary lesson has it in its bar.
    pub fn model_menu(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let (now, thinking) = self.model(cx)?;
        let mut entries = Vec::new();
        let mut last = None;
        for (provider, models) in models::offered(cx) {
            // Each tutor for this computer is a group of its own.
            let id = models[0].provider().to_owned();
            if last.as_ref().is_some_and(|last| *last != id) {
                entries.push(Entry::Line);
            }
            last = Some(id);
            entries.extend(models.into_iter().map(|model| {
                let is_now = (model.provider(), model.id()) == (now.provider(), now.id());
                let (view, name) = (cx.weak_entity(), model.name().to_owned());
                let choose = item(name, move |window, cx| {
                    view.update(cx, |chat, cx| {
                        if offline::is_missing(&model, cx) {
                            chat.connect(Some(model.clone()), window, cx);
                        } else {
                            chat.choose(model.clone(), thinking, cx);
                        }
                    })
                    .ok();
                });
                choose.description(provider.clone()).chosen(is_now).into()
            }));
        }
        let view = cx.weak_entity();
        entries.push(Entry::Line);
        entries.push(
            item("Connect another provider", move |window, cx| {
                view.update(cx, |chat, cx| drop(chat.connect(None, window, cx))).ok();
            })
            .glyph(Glyph::Key)
            .into(),
        );
        let trigger = button("model", now.name().to_owned()).ghost().after(Glyph::Chev);
        let trigger = if self.subject.is_some() { trigger.small() } else { trigger };
        // Models that came out since stand there a moment later.
        let look = |cx: &mut App| models::refresh(false, cx).detach();
        Some(menu("models", "Who answers", trigger, entries).on_open(look))
    }

    /// The learner's other chats about the same thing, for the head of the pane. `what` is it called in a sentence,
    /// such as "this paper".
    pub fn others(&self, what: &str, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let about = &self.subject.as_ref()?.about;
        let now = self.lesson.as_ref().map(|lesson| lesson.read(cx).id().to_owned());
        let sessions = cx.keating().store.sessions().list().borrow().clone();
        let mut chats: Vec<_> =
            sessions.iter().filter(|session| session.document_id() == Some(about) && !session.is_hidden()).collect();
        chats.sort_by_key(|session| std::cmp::Reverse(session.last_modified()));
        let view = cx.weak_entity();
        let is_saved = chats.iter().any(|session| now.as_deref() == Some(session.id()));
        let begin = item("New chat", {
            let view = view.clone();
            move |window, cx| {
                view.update(cx, |chat, cx| chat.begin(window, cx)).ok();
            }
        });
        let mut entries = vec![Entry::from(begin.glyph(Glyph::Plus).disabled(!is_saved))];
        if !chats.is_empty() {
            entries.push(Entry::Line);
        }
        entries.extend(chats.into_iter().take(MOST_OTHERS).map(|session| {
            let is_now = now.as_deref() == Some(session.id());
            let (view, id) = (view.clone(), session.id().to_owned());
            let when = if is_now { "Open now".to_owned() } else { keating_frame::day_or_time(session.last_modified()) };
            let open = item(session.title().to_owned(), move |window, cx| {
                view.update(cx, |chat, cx| chat.open(id.clone(), window, cx)).ok();
            });
            Entry::from(open.description(when).disabled(is_now))
        }));
        let label = format!("Your chats about {what}");
        let trigger = icon_button("other-chats-button", Glyph::Clock, label.clone()).small();
        Some(menu("other-chats", label, trigger, entries))
    }

    /// Under the field of a chat beside something: how the tutor answers, and who it is.
    fn foot(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let ways = self.ways.as_ref().map(|ways| {
            let choices = ways.ways.iter().enumerate().map(|(index, way)| choice(index, way.name.clone()));
            let view = cx.weak_entity();
            segmented("ways", ways.label.clone(), choices, ways.chosen, move |way, _, cx| {
                view.update(cx, |_, cx| cx.emit(ChatEvent::Way(way))).ok();
            })
            .small()
        });
        let says = self.ways.as_ref().and_then(|ways| ways.ways.get(ways.chosen)).map(|way| way.says.clone());
        div()
            .flex_none()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.4))
            .px(rem(0.62))
            .py(rem(0.3))
            .border_t_1()
            .border_color(of.line)
            .children(ways)
            .child(div().flex_1().min_w(rem(4.0)).children(says.map(|says| hint(says, cx))))
            .children(self.model_menu(cx))
    }
}

/// Whether everybody who can answer has been found.
fn is_known(cx: &App) -> bool {
    offline::is_known(cx) && cx.keating().connected.as_ref().is_some_and(|connected| !connected.is_asking)
}

/// What the exercise knows, in the form in which its view takes it. Nothing while it is still being read.
fn known(exercise: &Exercise) -> Option<Known> {
    let session = exercise.session().to_owned();
    Some(Known { work: exercise.work()?.clone(), grades: exercise.grades().to_vec(), session })
}

fn source_of(reply: &Reply) -> Source {
    Source { kind: SourceKind::Message, id: reply.name().to_owned(), revision: None, label: None }
}

impl Render for Chat {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        // The trouble with the last question has its own way out.
        let has_nobody = is_known(cx) && models::chosen(cx).is_none() && !self.is_not_let_in(cx);
        if has_nobody && self.connect.is_none() {
            // The tutor of this lesson may only have to be downloaded.
            let wanted = self.model(cx).map(|(model, _)| model).filter(|model| offline::is_missing(model, cx));
            self.connect(wanted, window, cx);
        } else if self.has_nobody && !has_nobody && !self.connect.as_ref().is_some_and(|it| it.read(cx).is_waiting()) {
            self.connect = None;
            self.focus(window, cx);
        }
        self.has_nobody = has_nobody;
        let (is_busy, model) = (self.is_busy(cx), self.model(cx));
        let thinking =
            model.filter(|(model, _)| model.can_think()).map(|(model, level)| (level, model.thinking_levels()));
        self.composer.update(cx, |composer, cx| composer.set_state(is_busy, thinking, cx));
        let is_beside = self.subject.is_some();
        let has_rows = self.scroller.read(cx).item_count() > 0;
        let page = if self._opening.is_some() {
            div().p(rem(0.8)).child(loading_block("Opening the lesson", cx)).into_any_element()
        } else if has_rows {
            let rows = cx.processor(|chat, index: usize, window, cx| chat.row(index, window, cx));
            MessageScroller::new("transcript", self.scroller.clone(), rows).into_any_element()
        } else {
            div()
                .id("welcome")
                .size_full()
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .p(rem(0.8))
                .child(
                    // It stands in the middle, and scrolls when the window is too low for it.
                    div()
                        .flex_1()
                        .flex_shrink_0()
                        .flex()
                        .flex_col()
                        .items_center()
                        .justify_center()
                        .child(welcome::welcome(&self.welcome, is_beside, cx)),
                )
                .into_any_element()
        };
        let is_looking = !self.next.is_empty() && self._opening.is_none();
        let not_saved = self.lesson.as_ref().and_then(|lesson| lesson.read(cx).not_saved().cloned());
        let suggestions = (!is_busy && has_rows && !self.suggestions.is_empty()).then(|| {
            let answers = self.suggestions.iter().map(|answer| {
                let words = answer.clone();
                button(SharedString::from(format!("suggestion {answer}")), answer.clone())
                    .small()
                    .on_click(cx.listener(move |chat, _, window, cx| chat.ask(&words, Vec::new(), window, cx)))
            });
            div().flex().flex_wrap().gap(rem(0.3)).children(answers.collect::<Vec<_>>())
        });
        div()
            .size_full()
            .min_w_0()
            .flex()
            .flex_col()
            .bg(of.paper)
            .children(self.problem.clone().or(not_saved).map(|problem| div().px(rem(0.8)).child(alarm(problem, cx))))
            .child(div().flex_1().min_h_0().child(page))
            .child(
                div().flex_none().flex().justify_center().px(rem(0.8)).pb(rem(0.5)).child(
                    div()
                        .w_full()
                        .max_w(rem(31.4))
                        .flex()
                        .flex_col()
                        .gap(rem(0.5))
                        .children(suggestions)
                        .children(is_looking.then(|| loading("Looking for who can answer", cx)))
                        .children(self.connect.clone())
                        .child(self.composer.clone()),
                ),
            )
            .when(is_beside, |this| this.child(self.foot(cx)))
            .children(self.quote_bar(cx))
    }
}
