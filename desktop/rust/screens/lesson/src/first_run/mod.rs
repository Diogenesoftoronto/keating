//! The first run: a question to begin with, who should answer it, and how Keating should teach. The native version of
//! `web/src/components/ChatOnboarding.tsx`. A learner can leave it at any step, and goes on there the next time.

mod you;

use gpui::{
    AnyElement, App, Context, Div, Entity, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, Pixels, Render, Role,
    ScrollHandle, Window, base,
    component::input::{InputState, TextareaState},
    div, point,
    prelude::*,
    px, relative,
};
use keating_chat::{Connect, ConnectEvent, starters_about};
use keating_contracts::{
    first_run::{Access, End, FIRST_RUN, Stand, Step, is_over},
    pursuit,
};
use keating_frame::{ActiveKeating as _, change_profile, models, now, profile};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, eyebrow, facts, heading, hint, icon, meter, named, pattern, rem,
    text_area, words,
};
use keating_tutor::{notorganic, offline};
use serde_json::{Value, json};

/// Below so many pixels the words about Keating stand above the step, not beside it.
const NARROW: Pixels = px(680.0);
/// The fields of knowledge from which the first step takes its examples.
const EXAMPLES: [&str; 3] = ["medicine", "civics", "biology"];
const LONGEST_GOAL: usize = 1_000;

pub(crate) struct FirstRun {
    stand: Stand,
    goal: Entity<TextareaState>,
    name: Entity<InputState>,
    /// The field for a language that is not in the list.
    language: Option<Entity<InputState>>,
    connect: Entity<Connect>,
    title: FocusHandle,
    scroll: ScrollHandle,
    is_over: bool,
}

/// The learner is through, or went past it. What they want to understand waits in the composer.
pub(crate) struct Over(pub Option<String>);

impl EventEmitter<Over> for FirstRun {}

fn record(cx: &App) -> Value {
    cx.keating().store.settings().get(FIRST_RUN).unwrap_or_default()
}

/// Whether this is somebody new: without a lesson, and without having been here.
pub(crate) fn is_wanted(cx: &App) -> bool {
    cx.keating().store.sessions().list().borrow().is_empty() && !is_over(&record(cx))
}

fn name_of(step: Step) -> &'static str {
    match step {
        Step::Question => "Question",
        Step::Model => "Model",
        Step::You => "You",
        Step::Ready => "Ready",
    }
}

impl FirstRun {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let known = profile(cx);
        let goal = cx.new(|cx| {
            let example = "I want to understand recursion well enough to explain it to someone else.";
            TextareaState::new(window, cx).auto_grow(3, 8).placeholder(example).default_value(known.text("goalText"))
        });
        let name =
            cx.new(|cx| InputState::new(window, cx).placeholder("Sam").default_value(known.text("preferredName")));
        let connect = cx.new(|cx| Connect::new(None, window, cx).without_card());
        cx.subscribe_in(&connect, window, |first, _, event: &ConnectEvent, window, cx| {
            if let ConnectEvent::Connected(model) = event {
                first.stand.access = match model.provider() {
                    notorganic::ID => Access::Keating,
                    offline::ID => Access::Offline,
                    _ => Access::OwnKey,
                };
                first.go_to(Step::You, window, cx);
            }
        })
        .detach();
        // What the learner typed is kept, also when they close the window in the middle.
        cx.on_release(|first, cx| first.keep_texts(cx)).detach();
        let mut first = Self {
            stand: Stand::read(&record(cx)),
            goal,
            name,
            language: None,
            connect,
            title: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            is_over: false,
        };
        first.open_language(window, cx);
        first.focus(window, cx);
        first
    }

    /// The first step begins with writing. At the others a screen reader reads the title first.
    fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        match self.stand.step {
            Step::Question => self.goal.update(cx, |goal, cx| goal.focus(window, cx)),
            _ => window.focus(&self.title, cx),
        }
    }

    fn write(record: &Value, cx: &App) {
        // The shell says when something cannot be saved.
        drop(cx.keating().store.settings().set(FIRST_RUN, record));
    }

    fn goal(&self, cx: &App) -> String {
        self.goal.read(cx).value().trim().chars().take(LONGEST_GOAL).collect()
    }

    fn keep_texts(&self, cx: &mut App) {
        if self.is_over {
            return;
        }
        let (goal, name) = (self.goal(cx), self.name.read(cx).value().to_string());
        let language = self.language.as_ref().map(|language| language.read(cx).value().to_string());
        change_profile(
            |profile| {
                profile.set("goalText", goal);
                profile.set("preferredName", name);
                if let Some(language) = language {
                    profile.set("explainInLanguage", language);
                }
            },
            cx,
        );
    }

    fn go_to(&mut self, step: Step, window: &mut Window, cx: &mut Context<Self>) {
        self.keep_texts(cx);
        self.stand.step = step;
        Self::write(&self.stand.to_value(), cx);
        self.scroll.set_offset(point(px(0.0), px(0.0)));
        self.focus(window, cx);
        cx.notify();
    }

    fn go_by(&mut self, steps: isize, window: &mut Window, cx: &mut Context<Self>) {
        let place = self.stand.step.index().saturating_add_signed(steps).min(Step::ALL.len() - 1);
        self.go_to(Step::ALL[place], window, cx);
    }

    fn end(&mut self, end: End, cx: &mut Context<Self>) {
        if self.is_over {
            return;
        }
        self.keep_texts(cx);
        self.is_over = true;
        let goal = self.goal(cx);
        if !goal.is_empty() {
            // From now on it is what the learner works on, until they say something else.
            change_profile(
                |profile| {
                    let pursuits = pursuit::start(&profile.pursuits(), &goal, profile.text("motivation"), now());
                    profile.set("pursuits", json!(pursuits));
                },
                cx,
            );
        }
        Self::write(&end.to_value(now()), cx);
        cx.emit(Over(Some(goal).filter(|goal| !goal.is_empty())));
    }

    // The page.

    fn top(&self, is_narrow: bool, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let now = self.stand.step;
        let steps = Step::ALL.map(|step| {
            let is_now = step == now;
            let number = div()
                .flex()
                .items_center()
                .justify_center()
                .size(rem(0.88))
                .rounded(px(3.0))
                .border_1()
                .border_color(if is_now { of.ink } else { of.line })
                .when(is_now, |this| this.bg(of.ink).text_color(of.paper))
                .child((step.index() + 1).to_string());
            named(("step", step.index()), Role::ListItem, format!("Step {} of 4: {}", step.index() + 1, name_of(step)))
                .aria_selected(is_now)
                .flex()
                .items_center()
                .gap(rem(0.3))
                .when(is_now, |this| this.font_weight(dress::BOLD))
                .when(step != Step::Question, |this| {
                    this.child(div().w(rem(if is_narrow { 0.35 } else { 0.9 })).h(px(1.0)).bg(of.line))
                })
                .child(number)
                .when(!is_narrow, |this| this.child(name_of(step)))
        });
        let done = now.index();
        let steps = div()
            .flex()
            .flex_col()
            .gap(rem(0.16))
            .child(named("steps", Role::List, "Steps").flex().items_center().gap(rem(0.3)).children(steps))
            .child(div().flex().child(meter(format!("{done} of 4 steps done"), done as f32, 4.0, of.green_deep, cx)));
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap(rem(0.38))
            .px(rem(0.8))
            .py(rem(0.55))
            .border_b_1()
            .border_color(of.line)
            .mono(0.53, cx)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.38))
                    .child(icon(Glyph::Kmark).size(24.0))
                    .when(!is_narrow, |this| this.child(words("Welcome to Keating"))),
            )
            .child(steps)
            .child(
                button("skip", if is_narrow { "Skip" } else { "Go straight to chat" })
                    .named("Go straight to chat")
                    .ghost()
                    .small()
                    .on_click(cx.listener(|first, _, _, cx| first.end(End::Skipped(first.stand.step), cx))),
            )
    }

    fn about_keating(is_narrow: bool, cx: &App) -> Div {
        let of = cx.colours();
        let promise =
            "Rather than hand you answers, Keating works through a question with you, then checks what stuck.";
        div()
            .relative()
            .flex()
            .bg(of.paper_deep)
            .border_color(of.line)
            .when(is_narrow, |this| this.items_center().p(rem(0.65)).border_b_1())
            .when(!is_narrow, |this| this.flex_1().min_w_0().items_end().px(rem(1.55)).py(rem(2.0)).border_r_1())
            .child(pattern::grid(cx))
            .child(
                div()
                    .relative()
                    .w_full()
                    .flex()
                    .when(is_narrow, |this| this.items_center())
                    .when(!is_narrow, |this| this.flex_col().items_start())
                    .gap(rem(0.55))
                    .child(icon(Glyph::Kmark).size(if is_narrow { 44.0 } else { 92.0 }))
                    .child(
                        heading(2, "Keating teaches by asking.", cx)
                            .ui(if is_narrow { 0.78 } else { 1.06 }, cx)
                            .line_height(relative(1.15))
                            .bg(of.paper_deep),
                    )
                    .when(!is_narrow, |this| {
                        this.child(
                            words(promise)
                                .ui(0.675, cx)
                                .line_height(relative(1.45))
                                .text_color(of.ink_soft)
                                .bg(of.paper_deep),
                        )
                    }),
            )
    }

    fn question(&self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let examples = starters_about(&EXAMPLES).enumerate().map(|(index, starter)| {
            let text = starter.text.clone();
            base::Button::new(("example", index))
                .accessibility_label(text.clone())
                .min_h(rem(1.2))
                .px(rem(0.4))
                .py(rem(0.15))
                .framed(of.line)
                .mono(0.53, cx)
                .line_height(relative(1.35))
                .text_color(of.ink_soft)
                .hover(|style| style.border_color(of.green_deep).text_color(of.ink))
                .focus_visible(|style| style.focus_line(cx))
                .cursor_pointer()
                .on_click(cx.listener(move |first, _, window, cx| {
                    first.goal.update(cx, |goal, cx| {
                        goal.set_value(text.clone(), window, cx);
                        goal.focus(window, cx);
                    });
                }))
                .child(starter.text.clone())
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(text_area("Your question", &self.goal).bare())
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.3))
                    .child(words("or try").mono(0.53, cx))
                    .children(examples.collect::<Vec<_>>()),
            )
            .into_any_element()
    }

    fn model(&self, cx: &App) -> AnyElement {
        let answers = models::chosen(cx).map(|(model, _)| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .text_color(cx.colours().green_deep)
                .child(icon(Glyph::Check).size(13.0))
                .child(words(format!("{} answers you.", model.name())).ui(0.625, cx))
        });
        div().flex().flex_col().gap(rem(0.6)).children(answers).child(self.connect.clone()).into_any_element()
    }

    fn ready(&self, cx: &App) -> AnyElement {
        let of = cx.colours();
        let known = profile(cx);
        let model = models::chosen(cx).map_or_else(
            || "Not chosen yet. The chat asks you for one.".to_owned(),
            |(model, _)| model.name().to_owned(),
        );
        let teaching: Vec<_> = you::teaching(&known).collect();
        let language = known.text("explainInLanguage");
        let lines = [("Model", model), ("Explains in", language.to_owned()), ("Teaching", teaching.join(" · "))];
        let lines = lines.into_iter().filter(|(_, fact)| !fact.is_empty()).map(|(name, fact)| (name, words(fact)));
        let goal = self.goal(cx);
        let waiting = (!goal.is_empty()).then(|| {
            div()
                .relative()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .p(rem(0.6))
                .framed(of.line)
                .child(pattern::grid(cx))
                .child(div().relative().flex().child(hint("Your question is waiting in the composer", cx).bg(of.paper)))
                .child(
                    div()
                        .relative()
                        .flex()
                        .items_end()
                        .gap(rem(0.55))
                        .child(words(goal).flex_1().min_w_0().ui(0.72, cx).line_height(relative(1.45)).bg(of.paper))
                        .child(div().flex_none().text_color(of.ink_soft).child(icon(Glyph::Send))),
                )
        });
        div().flex().flex_col().gap(rem(0.8)).child(facts(lines, cx)).children(waiting).into_any_element()
    }

    fn foot(&self, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let step = self.stand.step;
        let back = (step != Step::Question).then(|| {
            button("back", "Back").line().on_click(cx.listener(|first, _, window, cx| first.go_by(-1, window, cx)))
        });
        let private = (step == Step::Question).then(|| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .text_color(of.ink_soft)
                .child(icon(Glyph::Lock).size(13.0))
                .child(words("Stored only on this computer").mono(0.53, cx))
        });
        let has_nobody = step == Step::Model && models::chosen(cx).is_none();
        let on = match step {
            Step::Ready => button("start", "Start chatting")
                .primary()
                .on_click(cx.listener(|first, _, _, cx| first.end(End::Completed, cx))),
            // Nobody can answer yet. The card above has the way to change that.
            _ if has_nobody => button("later", "Skip this for now")
                .line()
                .on_click(cx.listener(|first, _, window, cx| first.go_by(1, window, cx))),
            _ => button("continue", "Continue")
                .primary()
                .after(Glyph::Right)
                .on_click(cx.listener(|first, _, window, cx| first.go_by(1, window, cx))),
        };
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.38))
            .mt_auto()
            .pt(rem(0.65))
            .border_t_1()
            .border_color(of.line)
            .children(back)
            .children(private)
            .child(div().ml_auto().child(on))
    }
}

impl Render for FirstRun {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_narrow = window.viewport_size().width < NARROW;
        let step = self.stand.step;
        let name = profile(cx).text("preferredName").to_owned();
        let (title, about) = match step {
            Step::Question => (
                "What would you like to understand?".to_owned(),
                "A starting point, not a contract. It goes into the composer for you to review and send.",
            ),
            Step::Model => {
                ("How would you like to chat?".to_owned(), "You can change this later at the top of a chat.")
            }
            Step::You => ("How should Keating teach you?".to_owned(), "Preferences, not a test. Keating follows them."),
            Step::Ready => (
                if name.is_empty() { "You are set.".to_owned() } else { format!("You are set, {name}.") },
                "Saved on this computer. Change any of it in Settings, under Learning.",
            ),
        };
        let place = if step == Step::Question { "Your question" } else { name_of(step) };
        let inside = match step {
            Step::Question => self.question(cx),
            Step::Model => self.model(cx),
            Step::You => self.you(cx),
            Step::Ready => self.ready(cx),
        };
        let stage = div()
            .flex()
            .flex_col()
            .min_w_0()
            .gap(rem(0.6))
            .pb(rem(1.0))
            .child(eyebrow(format!("{} of 4 · {place}", step.index() + 1), cx))
            .child(
                heading(2, title, cx)
                    .track_focus(&self.title)
                    .ui(if is_narrow { 0.92 } else { 1.15 }, cx)
                    .line_height(relative(1.15)),
            )
            .child(words(about).ui(0.675, cx).line_height(relative(1.45)).text_color(of.ink_soft))
            .child(inside);
        let is_ready = step == Step::Ready;
        let main =
            div()
                .flex()
                .flex_col()
                .min_w_0()
                .map(|this| {
                    if is_narrow {
                        this.px(rem(0.65)).py(rem(0.8))
                    } else {
                        this.px(rem(2.0)).pt(rem(1.6)).pb(rem(0.8))
                    }
                })
                // The last step stands alone in the middle.
                .map(|this| {
                    if is_ready {
                        this.w_full().max_w(rem(34.0)).mx_auto()
                    } else {
                        this.flex_grow(2.0).flex_basis(px(0.0))
                    }
                })
                .child(stage)
                .child(self.foot(cx));
        let body = div()
            .flex()
            .when(is_narrow, |this| this.flex_col())
            .when(!is_narrow, |this| this.min_h(rem(24.0)))
            .when(!is_ready, |this| this.child(Self::about_keating(is_narrow, cx)))
            .child(main);
        div()
            .id("first-run")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .bg(of.paper)
            .text_color(of.ink)
            .on_key_down(cx.listener(|first, event: &KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    first.end(End::Skipped(first.stand.step), cx);
                }
            }))
            .child(
                div()
                    .w_full()
                    .max_w(rem(58.0))
                    .mx_auto()
                    .p(rem(if is_narrow { 0.3 } else { 0.8 }))
                    .child(div().flex().flex_col().framed(of.line).child(self.top(is_narrow, cx)).child(body)),
            )
    }
}
