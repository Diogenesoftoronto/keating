//! The welcome of the first start, in the web app's four steps: what the learner wants to understand, who answers, how
//! Keating should teach them, and the first question, which is asked when they go on. Everything can be passed over.

use std::sync::{Arc, LazyLock};

use gpui::{
    AnyElement, App, AppContext as _, Context, Entity, FocusHandle, Image, ImageFormat, IntoElement, KeyDownEvent,
    Render, Role, ScrollHandle, Window, component::input::TextareaState, div, img, prelude::*, px, relative,
};
use keating_chat::{Connect, ConnectedNow};
use keating_contracts::{
    onboarding::{self, ONBOARDING, Step},
    pursuit, time,
};
use keating_frame::{
    ActiveKeating as _, Draft, Lessons, Place, Screen, change_profile, leave, models, now, place, profile,
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, chip, dress, eyebrow, facts, heading, hint, icon, named, pattern, rem,
    text_area, words,
};

use crate::{
    parts::sentence,
    profile::{Profile, taught},
};

pub const WELCOME: Screen = Screen {
    path: place::WELCOME,
    name: "Welcome to Keating",
    glyph: Glyph::Message,
    keys: None,
    open: |_, window, cx| cx.new(|cx| FirstStart::new(window, cx)).into(),
};

/// Below so many of the web app's rem one part stands above the other.
const BESIDE_NEEDS: f32 = 32.7;
/// The web app's own examples for a first question.
const EXAMPLES: [&str; 3] =
    ["How do vaccines train the immune system?", "How does a bill become law?", "Quiz me on the Krebs cycle"];

static WAVING: LazyLock<Arc<Image>> = LazyLock::new(|| still(include_bytes!("../assets/bot-wave.webp")));
static SITTING: LazyLock<Arc<Image>> = LazyLock::new(|| still(include_bytes!("../assets/bot-sit.webp")));

fn still(bytes: &[u8]) -> Arc<Image> {
    Arc::new(Image::from_bytes(ImageFormat::Webp, bytes.to_vec()))
}

/// Whether the learner went through the welcome, or past it, here or in the older app.
pub fn is_over(cx: &App) -> bool {
    onboarding::is_over(&cx.keating().store.settings().get(ONBOARDING).unwrap_or_default())
}

/// Whether a learner should be welcomed, once the store is open: nobody was here before.
pub fn is_due(cx: &App) -> bool {
    !is_over(cx) && cx.keating().store.sessions().list().borrow().is_empty()
}

pub(crate) struct FirstStart {
    step: Step,
    goal: Entity<TextareaState>,
    connect: Entity<Connect>,
    answers: Entity<Profile>,
    title: FocusHandle,
    scroll: ScrollHandle,
    is_over: bool,
}

impl FirstStart {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let step = onboarding::resume(&cx.keating().store.settings().get(ONBOARDING).unwrap_or_default());
        let goal = profile(cx).text("goalText").to_owned();
        let goal = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(3, 8)
                .placeholder("I want to understand recursion well enough to explain it to someone else.")
                .default_value(goal)
        });
        cx.observe(&goal, |_, _, cx| cx.notify()).detach();
        cx.on_release(|page, cx| page.keep(cx)).detach();
        let page = Self {
            step,
            goal,
            connect: Self::ask_who(window, cx),
            answers: cx.new(|cx| Profile::quick(window, cx)),
            title: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            is_over: false,
        };
        page.arrive(window, cx);
        page
    }

    fn ask_who(window: &mut Window, cx: &mut Context<Self>) -> Entity<Connect> {
        let connect = cx.new(|cx| Connect::on_a_page(window, cx));
        cx.subscribe_in(&connect, window, |page, _, _: &ConnectedNow, window, cx| {
            if page.step == Step::Model {
                page.go_to(Step::You, window, cx);
            }
        })
        .detach();
        cx.observe(&connect, |_, _, cx| cx.notify()).detach();
        connect
    }

    fn arrive(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.scroll.set_offset(Default::default());
        match self.step {
            Step::Question => self.goal.update(cx, |goal, cx| goal.focus(window, cx)),
            // Whoever listens to the page hears what it asks now.
            _ => window.focus(&self.title, cx),
        }
    }

    fn goal(&self, cx: &App) -> String {
        self.goal.read(cx).value().trim().to_owned()
    }

    /// Saves what the learner said until now.
    fn keep(&self, cx: &mut App) {
        let goal = self.goal(cx);
        change_profile(|profile| profile.set("goalText", goal), cx);
        self.answers.update(cx, |answers, cx| answers.save(cx));
    }

    fn go_to(&mut self, step: Step, window: &mut Window, cx: &mut Context<Self>) {
        self.keep(cx);
        self.step = step;
        if step == Step::Model {
            self.connect = Self::ask_who(window, cx);
        }
        let record = onboarding::at(step, self.connect.read(cx).is_with_keating());
        // The shell says when something cannot be saved.
        drop(cx.keating().store.settings().set(ONBOARDING, &record));
        self.arrive(window, cx);
        cx.notify();
    }

    fn beside(&self, by: isize) -> Option<Step> {
        Step::ALL.get((self.step as usize).checked_add_signed(by)?).copied()
    }

    /// The welcome is over. `may_ask` sends the first question now; otherwise it waits where the learner writes.
    fn leave(&mut self, may_ask: bool, window: &mut Window, cx: &mut Context<Self>) {
        if std::mem::replace(&mut self.is_over, true) {
            return;
        }
        self.keep(cx);
        let (goal, now) = (self.goal(cx), now());
        if !goal.is_empty() {
            let begin = |profile: &mut keating_contracts::profile::Profile| {
                let pursuits = pursuit::start(&profile.pursuits(), &goal, profile.text("motivation"), now);
                profile.set("pursuits", serde_json::to_value(pursuits).unwrap_or_default());
            };
            change_profile(begin, cx);
        }
        let record = onboarding::over((!may_ask).then_some(self.step), &time::format(now).unwrap_or_default());
        drop(cx.keating().store.settings().set(ONBOARDING, &record));
        let who = models::chosen(cx).filter(|_| may_ask && !goal.is_empty());
        let lesson = match who {
            Some((model, thinking)) => {
                let lesson = Lessons::begin(model, thinking, None, cx);
                lesson.update(cx, |lesson, cx| {
                    lesson.ask(&goal, cx);
                    lesson.id().to_owned()
                })
            }
            None => {
                let draft = Draft { words: goal, ..Draft::default() };
                cx.keating().lessons.clone().update(cx, |lessons, _| lessons.keep_draft("", draft));
                String::new()
            }
        };
        leave(Place::new(cx.keating().screens[0].path, lesson), window, cx);
    }

    // What stands on the page.

    fn steps(&self, has_room: bool, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let steps = Step::ALL.map(|step| {
            let (is_here, is_done) = (step == self.step, step < self.step);
            let number = step as usize + 1;
            let name = match step {
                Step::Question => "Question",
                Step::Model => "Model",
                Step::You => "You",
                Step::Ready => "Ready",
            };
            let state = if is_here { ", now" } else { "" };
            named(step.id(), Role::ListItem, format!("Step {number} of 4: {name}{state}"))
                .flex()
                .flex_col()
                .gap(rem(0.16))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(rem(0.3))
                        .pr(rem(0.5))
                        .mono(0.53, cx)
                        .when(is_here, |this| this.font_weight(dress::BOLD))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_center()
                                .size(rem(0.88))
                                .rounded(px(3.0))
                                .border_1()
                                .border_color(if is_here { of.ink } else { of.line })
                                .when(is_here, |this| this.bg(of.ink).text_color(of.paper))
                                .child(number.to_string()),
                        )
                        .when(has_room, |this| this.child(name)),
                )
                .child(
                    div()
                        .h(rem(0.24))
                        .min_w(rem(1.4))
                        .bg(if is_done { of.ink } else { of.line_soft })
                        .when(is_here, |this| this.border_2().border_color(of.green_deep)),
                )
        });
        named("steps", Role::List, "Steps").flex().gap(rem(0.1)).children(steps)
    }

    fn top(&self, has_room: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        div()
            .flex_none()
            .flex()
            .items_center()
            .justify_between()
            .gap(rem(0.4))
            .px(rem(0.8))
            .py(rem(0.5))
            .border_b_1()
            .border_color(cx.colours().line)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.38))
                    .child(icon(Glyph::named("kmark").unwrap_or(Glyph::Message)).size(24.0))
                    .when(has_room, |this| this.child(words("Welcome to Keating").mono(0.53, cx))),
            )
            .child(self.steps(has_room, cx))
            .child(
                button("skip", if has_room { "Go straight to chat" } else { "Skip" })
                    .named("Go straight to chat")
                    .ghost()
                    .small()
                    .on_click(cx.listener(|page, _, window, cx| page.leave(false, window, cx))),
            )
    }

    /// What Keating does, beside the first three steps.
    fn poster(&self, is_beside: bool, cx: &App) -> impl IntoElement + use<> {
        let of = cx.colours();
        let title = heading(2, "Keating teaches by asking.", cx).font_weight(dress::BOLD);
        let bot = |size: f32| img(WAVING.clone()).flex_none().size(rem(size));
        let base = div().relative().flex_none().bg(of.paper_deep).border_color(of.line);
        if !is_beside {
            return base
                .flex()
                .items_center()
                .gap(rem(0.4))
                .px(rem(0.65))
                .py(rem(0.3))
                .border_b_1()
                .child(bot(2.1))
                .child(title);
        }
        let about =
            words("Rather than hand you answers, Keating works through a question with you, then checks what stuck.");
        base.w(relative(0.333)).h_full().border_r_1().child(
            div().absolute().bottom_0().left_0().right_0().px(rem(1.55)).pb(rem(2.0)).child(
                div()
                    .max_w(rem(13.0))
                    .flex()
                    .flex_col()
                    .items_start()
                    .gap(rem(0.55))
                    .child(bot(4.8))
                    .child(title.max_w(rem(9.0)).text_size(rem(1.06)).line_height(relative(1.18)))
                    .child(about.mono(0.6, cx).line_height(relative(1.45)).text_color(of.ink_soft).bg(of.paper_deep)),
            ),
        )
    }

    fn question(&self, cx: &mut Context<Self>) -> AnyElement {
        let goal = self.goal(cx);
        let examples = EXAMPLES.map(|example| {
            let view = cx.weak_entity();
            chip(example, example).chosen(goal == example).on_change(move |is_on, window, cx| {
                view.update(cx, |page, cx| {
                    let text = if is_on { example } else { "" };
                    page.goal.update(cx, |goal, cx| goal.set_value(text, window, cx));
                })
                .ok();
            })
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(text_area(title(Step::Question), &self.goal).bare())
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.3))
                    .child(words("or try").mono(0.53, cx))
                    .children(examples),
            )
            .into_any_element()
    }

    fn model(&self, cx: &mut Context<Self>) -> AnyElement {
        let answers = models::chosen(cx).map(|(model, _)| {
            words(format!("{} answers now. You can go on, or connect somebody else.", model.name())).ui(0.625, cx)
        });
        let later = answers.is_none().then(|| hint("Keating asks again when you send your first message.", cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .children(answers)
            .child(self.connect.clone())
            .children(later)
            .into_any_element()
    }

    fn ready(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let profile = profile(cx);
        let model = models::chosen(cx).map(|(model, _)| model.name().to_owned());
        let can_answer = model.is_some();
        let taught = taught(&profile);
        let mut list = vec![("Model", model.unwrap_or_else(|| "Nobody yet. Keating asks you in the chat.".to_owned()))];
        match profile.text("explainInLanguage") {
            "" => {}
            language => list.push(("Explains in", language.to_owned())),
        }
        if !taught.is_empty() {
            list.push(("Teaching", taught.join(" · ")));
        }
        let goal = self.goal(cx);
        let question = (!goal.is_empty()).then(|| {
            let about = if can_answer { "Your first question" } else { "Your question is waiting in the composer" };
            div()
                .relative()
                .overflow_hidden()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.35))
                .p(rem(0.6))
                .framed(of.line)
                .child(pattern::grid(cx))
                .child(words(about).mono(0.5, cx).bg(of.paper))
                .child(
                    words(goal)
                        .w_full()
                        .px(rem(0.4))
                        .py(rem(0.35))
                        .bg(of.paper)
                        .ui(0.72, cx)
                        .line_height(relative(1.5)),
                )
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.7))
            .child(facts(list.into_iter().map(|(name, fact)| (name, words(fact))), cx))
            .children(question)
            .into_any_element()
    }

    fn stage(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (step, name) = (self.step, profile(cx).text("preferredName").trim().to_owned());
        let said = match (step, name.as_str()) {
            (Step::Ready, "") | (Step::Question | Step::Model | Step::You, _) => title(step).to_owned(),
            (Step::Ready, name) => format!("You are set, {name}."),
        };
        let about = match step {
            Step::Question => "A starting point, not a contract. Keating begins with it when you are set up.",
            Step::Model => "You can change this later at the top of a chat.",
            Step::You => "Preferences, not a test. Keating follows them.",
            Step::Ready => "Saved on this computer. Change any of it in Settings, under Learning.",
        };
        let label = ["Your question", "Model", "You", "Ready"][step as usize];
        let head = div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap(rem(0.4))
            .child(eyebrow(format!("{} of 4 · {label}", step as usize + 1), cx))
            .child(heading(1, said, cx).track_focus(&self.title).text_size(rem(1.15)).line_height(relative(1.15)))
            .child(words(about).mono(0.64, cx).line_height(relative(1.45)).text_color(of.ink_soft));
        let head = div()
            .flex()
            .items_center()
            .gap(rem(0.8))
            .when(step == Step::Ready, |this| this.child(img(SITTING.clone()).flex_none().size(rem(3.4))))
            .child(head);
        div().flex().flex_col().gap(rem(0.7)).child(head).child(match step {
            Step::Question => self.question(cx),
            Step::Model => self.model(cx),
            Step::You => self.answers.clone().into_any_element(),
            Step::Ready => self.ready(cx),
        })
    }

    fn foot(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_connected = models::chosen(cx).is_some();
        let back = self.beside(-1).map(|before| {
            button("back", "Back")
                .line()
                .on_click(cx.listener(move |page, _, window, cx| page.go_to(before, window, cx)))
                .into_any_element()
        });
        let private = || {
            div()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .text_color(of.ink_soft)
                .child(icon(Glyph::Lock).size(14.0))
                .child(sentence("Stored only on this computer", cx))
                .into_any_element()
        };
        let next = match self.beside(1) {
            // The way on is behind the question who answers. It can be left open, but does not ask for it.
            Some(after) if self.step == Step::Model && !is_connected => button("later", "Skip this for now")
                .ghost()
                .on_click(cx.listener(move |page, _, window, cx| page.go_to(after, window, cx))),
            Some(after) => button("continue", "Continue")
                .primary()
                .after(Glyph::Right)
                .on_click(cx.listener(move |page, _, window, cx| page.go_to(after, window, cx))),
            None => button("start", "Start chatting")
                .primary()
                .after(Glyph::Right)
                .on_click(cx.listener(|page, _, window, cx| page.leave(true, window, cx))),
        };
        div()
            .flex_none()
            .flex()
            .items_center()
            .justify_between()
            .gap(rem(0.4))
            .pt(rem(0.6))
            .border_t_1()
            .border_color(of.line)
            .child(back.unwrap_or_else(private))
            .child(next)
    }
}

fn title(step: Step) -> &'static str {
    match step {
        Step::Question => "What would you like to understand?",
        Step::Model => "How would you like to chat?",
        Step::You => "How should Keating teach you?",
        Step::Ready => "You are set.",
    }
}

impl Render for FirstStart {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let room = window.viewport_size().width / (window.rem_size() * 1.3);
        let is_beside = room >= BESIDE_NEEDS;
        let is_ready = self.step == Step::Ready;
        let main = div()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .when(is_ready, |this| this.max_w(rem(34.0)).mx_auto().w_full())
            .flex()
            .flex_col()
            .pt(rem(if is_beside { 1.6 } else { 0.8 }))
            .pb(rem(0.7))
            .px(rem(if is_beside { 2.2 } else { 0.8 }))
            .child(
                div()
                    .id("stage")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll)
                    // Room for the line around what has the keyboard.
                    .px(rem(0.15))
                    .pb(rem(0.8))
                    .child(self.stage(cx)),
            )
            .child(self.foot(cx));
        div()
            .size_full()
            .flex()
            .justify_center()
            .items_start()
            .p(rem(if is_beside { 0.8 } else { 0.4 }))
            .on_key_down(cx.listener(|page, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" && !event.keystroke.modifiers.modified() {
                    page.leave(false, window, cx);
                }
            }))
            .child(
                named("welcome", Role::Group, "Welcome to Keating")
                    .w_full()
                    .max_w(rem(58.0))
                    .h_full()
                    .max_h(rem(36.0))
                    .flex()
                    .flex_col()
                    .overflow_hidden()
                    .framed(of.line)
                    .bg(of.paper)
                    .child(self.top(is_beside, cx))
                    .child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .flex()
                            .when(!is_beside, |this| this.flex_col())
                            .when(!is_ready, |this| this.child(self.poster(is_beside, cx)))
                            .child(main),
                    ),
            )
    }
}
