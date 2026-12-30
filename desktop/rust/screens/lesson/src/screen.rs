//! The lesson screen.

use std::collections::{HashMap, HashSet};

use gpui::{
    Context, Entity, IntoElement, Render, SharedString, Subscription, Task, WeakEntity, Window,
    component::message_scroller::{MessageScroller, MessageScrollerState},
    div,
    prelude::*,
};
use keating_activities::{Activity, Done, Known};
use keating_contracts::{
    document::Document,
    message::Message,
    model::{Model, ThinkingLevel},
    session_list,
};
use keating_frame::{ActiveKeating as _, Lesson, Lessons, Row, everywhere, models, now, sentence};
use keating_kit::{
    ActiveLook as _, Entry, Glyph, app_bar, button, headline, icon_button, item, loading_block, menu, rem, warning,
};

use crate::{
    NEW,
    composer::{Composer, ComposerEvent},
    connect::{Connect, ConnectedNow},
    list::{List, ListEvent},
    transcript,
};

pub struct LessonScreen {
    list: Entity<List>,
    is_list_open: bool,
    /// The lesson on the page. Nothing before the first message of a new one.
    lesson: Option<Entity<Lesson>>,
    /// Who was chosen here for a lesson that has not begun.
    next: Option<(Model, ThinkingLevel)>,
    composer: Entity<Composer>,
    /// Asks for a key, when there is nobody to answer or the learner wants another one.
    connect: Option<Entity<Connect>>,
    scroller: Entity<MessageScrollerState>,
    activities: HashMap<String, Entity<Activity>>,
    /// The thoughts that the learner opened, by message and piece.
    pub(crate) open_thoughts: HashSet<(usize, usize)>,
    problem: Option<SharedString>,
    _opening: Option<Task<()>>,
    _following: Option<Subscription>,
}

impl LessonScreen {
    pub(crate) fn new(detail: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let list = cx.new(|cx| List::new(window, cx));
        cx.subscribe_in(&list, window, |screen, _, event: &ListEvent, window, cx| match event {
            ListEvent::Open(id) => screen.open(id.clone(), window, cx),
            ListEvent::New => screen.begin(window, cx),
        })
        .detach();
        let composer = cx.new(|cx| Composer::new(window, cx));
        cx.subscribe_in(&composer, window, Self::hear_composer).detach();
        let mut screen = Self {
            list,
            is_list_open: true,
            lesson: None,
            next: None,
            composer,
            connect: None,
            scroller: cx.new(|cx| MessageScrollerState::new(0, cx)),
            activities: HashMap::new(),
            open_thoughts: HashSet::new(),
            problem: None,
            _opening: None,
            _following: None,
        };
        let sessions = cx.keating().store.sessions().list().borrow().clone();
        let last = || session_list::latest(&sessions, None).map(|session| session.id().to_owned());
        match detail {
            NEW => screen.begin(window, cx),
            "" => match last() {
                Some(id) => screen.open(id, window, cx),
                None => screen.begin(window, cx),
            },
            id => screen.open(id.to_owned(), window, cx),
        }
        screen
    }

    /// Clears the page for a new lesson. It is kept from the first message on.
    fn begin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show(None, cx);
        self.composer.update(cx, |composer, cx| composer.focus(window, cx));
    }

    fn open(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        self.list.update(cx, |list, cx| list.set_current(Some(id.clone()), cx));
        let opening = Lessons::open(&id, cx);
        self._opening = Some(cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let opened = opening.await;
            this.update_in(cx, |screen, window, cx| {
                screen._opening = None;
                match opened {
                    Ok(Some(lesson)) => {
                        screen.show(Some(lesson), cx);
                        screen.composer.update(cx, |composer, cx| composer.focus(window, cx));
                    }
                    Ok(None) => {
                        screen.show(None, cx);
                        screen.problem = Some("This lesson is not here any more. It may have been deleted.".into());
                    }
                    Err(failure) => {
                        screen.problem = Some(sentence(failure, "This lesson could not be opened. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn show(&mut self, lesson: Option<Entity<Lesson>>, cx: &mut Context<Self>) {
        (self.problem, self.activities, self.open_thoughts) = (None, HashMap::new(), HashSet::new());
        let count = lesson.as_ref().map_or(0, |lesson| lesson.read(cx).rows().len());
        self.scroller.update(cx, |scroller, cx| {
            scroller.reset(count, cx);
            scroller.scroll_to_end(cx);
        });
        self._following = lesson.as_ref().map(|lesson| cx.observe(lesson, |screen, _, cx| screen.follow(cx)));
        let id = lesson.as_ref().map(|lesson| lesson.read(cx).id().to_owned());
        self.list.update(cx, |list, cx| list.set_current(id, cx));
        (self.lesson, self.next) = (lesson, None);
        cx.notify();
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
            ComposerEvent::Send(words) => {
                let lesson = self.lesson.clone().or_else(|| {
                    let (model, thinking) = self.model(cx)?;
                    Some(Lessons::begin(model, thinking, cx))
                });
                let Some(lesson) = lesson else {
                    // Nobody can answer yet. The words must not be lost while the learner looks for a key.
                    self.composer.update(cx, |composer, cx| composer.give_back(words, window, cx));
                    self.connect(window, cx);
                    return;
                };
                if self.lesson.is_none() {
                    self.show(Some(lesson.clone()), cx);
                }
                lesson.update(cx, |lesson, cx| lesson.ask(words, cx));
                self.scroller.update(cx, |scroller, cx| scroller.scroll_to_end(cx));
            }
            ComposerEvent::Stop => {
                let unread =
                    self.lesson.as_ref().map(|lesson| lesson.update(cx, |lesson, _| lesson.stop())).unwrap_or_default();
                let words: Vec<_> = unread.iter().flat_map(Message::texts).collect();
                if !words.is_empty() {
                    self.composer.update(cx, |composer, cx| composer.give_back(&words.join("\n\n"), window, cx));
                }
            }
            ComposerEvent::Think(level) => {
                if let Some((model, _)) = self.model(cx) {
                    self.choose(model, *level, cx);
                }
            }
        }
    }

    pub(crate) fn retry(&mut self, cx: &mut Context<Self>) {
        if let Some(lesson) = &self.lesson {
            lesson.update(cx, |lesson, cx| lesson.retry(cx));
        }
    }

    pub(crate) fn connect(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let connect = cx.new(|cx| Connect::new(window, cx));
        cx.subscribe_in(&connect, window, |screen, _, _: &ConnectedNow, window, cx| {
            screen.connect = None;
            screen.composer.update(cx, |composer, cx| composer.focus(window, cx));
            cx.notify();
        })
        .detach();
        self.connect = Some(connect);
        cx.notify();
    }

    /// Who answers here: the model of the lesson, or the one a new lesson would begin with.
    fn model(&self, cx: &gpui::App) -> Option<(Model, ThinkingLevel)> {
        let of_lesson = self.lesson.as_ref().map(|lesson| lesson.read(cx).model());
        of_lesson.or_else(|| self.next.clone()).or_else(|| models::chosen(cx))
    }

    fn choose(&mut self, model: Model, thinking: ThinkingLevel, cx: &mut Context<Self>) {
        let thinking = model.nearest_thinking_level(thinking);
        models::remember(&model, thinking, cx);
        if let Some(lesson) = &self.lesson {
            lesson.update(cx, |lesson, cx| lesson.choose(model, thinking, cx));
        } else {
            self.next = Some((model, thinking));
        }
        cx.notify();
    }

    /// The view of an activity. It is made when it is first drawn, and stays as long as the lesson is on the page.
    pub(crate) fn activity(
        &mut self,
        document: &std::sync::Arc<Document>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<Activity> {
        if let Some(activity) = self.activities.get(&document.id) {
            return activity.clone();
        }
        let activity = cx.new(|cx| Activity::new(document.clone(), &Known::default(), window, cx));
        cx.subscribe(&activity, Self::hear_activity).detach();
        self.activities.insert(document.id.clone(), activity.clone());
        activity
    }

    /// The learner finished something, and the tutor should know.
    fn hear_activity(&mut self, activity: Entity<Activity>, done: &Done, cx: &mut Context<Self>) {
        if let Some(lesson) = &self.lesson {
            let words = done.words(activity.read(cx).document());
            lesson.update(cx, |lesson, cx| lesson.send(Message::typed(&words, now()), cx));
        }
    }

    fn row(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) -> gpui::AnyElement {
        let Some(lesson) = self.lesson.clone() else { return div().into_any_element() };
        let row = match lesson.read(cx).rows().get(index) {
            Some(Row::Learner(message)) => transcript::learner(message, index, cx),
            Some(Row::Reply(reply)) => {
                let (reply, is_last) = (reply.clone(), index + 1 == lesson.read(cx).rows().len());
                transcript::reply(self, &reply, index, is_last, window, cx)
            }
            None => return div().into_any_element(),
        };
        let is_last = index + 1 == lesson.read(cx).rows().len();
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
                    .py(rem(0.45))
                    .flex()
                    .flex_col()
                    .gap(rem(0.4))
                    .child(row)
                    .children(mood)
                    .children(trouble.map(|trouble| transcript::trouble(&trouble, cx))),
            )
            .into_any_element()
    }

    fn model_menu(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let (now, thinking) = self.model(cx)?;
        let mut entries = Vec::new();
        for (index, (provider, models)) in models::offered(cx).into_iter().enumerate() {
            if index > 0 {
                entries.push(Entry::Line);
            }
            entries.extend(models.into_iter().map(|model| {
                let is_now = (model.provider(), model.id()) == (now.provider(), now.id());
                let (view, name) = (cx.weak_entity(), model.name().to_owned());
                let choose = item(name, move |_, cx| {
                    view.update(cx, |screen, cx| screen.choose(model.clone(), thinking, cx)).ok();
                });
                choose.description(provider.clone()).chosen(is_now).into()
            }));
        }
        let view = cx.weak_entity();
        entries.push(Entry::Line);
        entries.push(
            item("Connect another provider", move |window, cx| {
                view.update(cx, |screen, cx| screen.connect(window, cx)).ok();
            })
            .glyph(Glyph::Key)
            .into(),
        );
        let trigger = button("model", now.name().to_owned()).ghost().after(Glyph::Chev);
        Some(menu("models", "Who answers", trigger, entries))
    }
}

impl Render for LessonScreen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        // Once it is known that nobody can answer, the learner is asked for a key.
        if self.connect.is_none() && cx.keating().connected.is_some() && models::chosen(cx).is_none() {
            self.connect(window, cx);
        }
        let (is_busy, model) = (self.lesson.as_ref().is_some_and(|lesson| lesson.read(cx).is_busy()), self.model(cx));
        let thinking =
            model.filter(|(model, _)| model.can_think()).map(|(model, level)| (level, model.thinking_levels()));
        self.composer.update(cx, |composer, cx| composer.set_state(is_busy, thinking, cx));
        let title =
            self.lesson.as_ref().map(|lesson| lesson.read(cx).title().to_owned()).filter(|title| !title.is_empty());
        let is_list_open = self.is_list_open;
        let bar = app_bar(title.unwrap_or_else(|| "New lesson".to_owned()))
            .start(
                icon_button("list", Glyph::Panel, if is_list_open { "Hide the lessons" } else { "Show the lessons" })
                    .pressed(is_list_open)
                    .on_click(cx.listener(|screen, _, _, cx| {
                        screen.is_list_open = !screen.is_list_open;
                        cx.notify();
                    })),
            )
            .children(self.model_menu(cx))
            .child(everywhere(cx));
        let has_rows = self.scroller.read(cx).item_count() > 0;
        let page = if self._opening.is_some() {
            div().p(rem(0.8)).child(loading_block("Opening the lesson", cx)).into_any_element()
        } else if has_rows {
            let rows = cx.processor(|screen, index: usize, window, cx| screen.row(index, window, cx));
            MessageScroller::new("transcript", self.scroller.clone(), rows).into_any_element()
        } else {
            div()
                .size_full()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(rem(0.8))
                .p(rem(0.8))
                .child(headline("What would you like to understand?", cx).text_center())
                .into_any_element()
        };
        let not_saved = self.lesson.as_ref().and_then(|lesson| lesson.read(cx).not_saved().cloned());
        div().size_full().flex().flex_col().child(bar).child(
            div()
                .flex_1()
                .min_h_0()
                .flex()
                .when(is_list_open, |this| this.child(div().w(rem(13.0)).flex_none().h_full().child(self.list.clone())))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .h_full()
                        .flex()
                        .flex_col()
                        .bg(of.paper)
                        .children(
                            self.problem
                                .clone()
                                .or(not_saved)
                                .map(|problem| div().px(rem(0.8)).child(warning(problem, cx))),
                        )
                        .child(div().flex_1().min_h_0().child(page))
                        .child(
                            div().flex_none().flex().justify_center().px(rem(0.8)).pb(rem(0.5)).child(
                                div()
                                    .w_full()
                                    .max_w(rem(31.4))
                                    .flex()
                                    .flex_col()
                                    .gap(rem(0.5))
                                    .children(self.connect.clone())
                                    .child(self.composer.clone()),
                            ),
                        ),
                ),
        )
    }
}
