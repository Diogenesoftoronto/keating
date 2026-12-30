//! Walks a real chain of calls: the learner says where it goes, and only then does the code move there.

use std::rc::Rc;

use gpui::{
    Context, Entity, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, Render, Role, SharedString, Subscription,
    Task as Doing, Window, div, prelude::*, px, relative,
};
use keating_activities::{QuestionEvent, QuestionView};
use keating_contracts::question::{Answer, Question};
use keating_frame::sentence;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, alarm, button, dress, icon, loading, named, rem};
use keating_screen_codebases::{
    Study,
    blocks::{self, Page},
    dress::Reading as _,
    inline::plain,
};
use serde_json::json;

use crate::{
    data::{AskTask, Told, Trace},
    excerpt::excerpt,
    learn::learn,
    parts::{doors, faint, leads, prompt, room},
    step::{Around, Onward, asked_again, deed},
    verdict::{Ways, verdict},
};

pub(crate) struct TraceStep {
    study: Entity<Study>,
    task: Trace,
    around: Around,
    /// The call that is asked about. After the last one the chain is summed up.
    at: usize,
    /// What was answered to each call so far. Empty for one that was not known.
    answers: Vec<String>,
    question: Option<Entity<QuestionView>>,
    /// What the whole chain came to.
    told: Option<Rc<Told>>,
    /// The chain was followed on an earlier visit.
    is_old: bool,
    is_again: bool,
    trouble: Option<SharedString>,
    keyboard: FocusHandle,
    _hearing: Option<Subscription>,
    _saving: Option<Doing<()>>,
}

impl EventEmitter<Onward> for TraceStep {}

impl TraceStep {
    pub(crate) fn new(
        study: &Entity<Study>,
        task: Trace,
        around: Around,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut step = Self {
            study: study.clone(),
            task,
            at: 0,
            answers: Vec::new(),
            question: None,
            is_old: around.before.is_some(),
            told: around.before.clone(),
            around,
            is_again: false,
            trouble: None,
            keyboard: cx.focus_handle(),
            _hearing: None,
            _saving: None,
        };
        step.ask(window, cx);
        step
    }

    pub(crate) fn set_around(&mut self, around: Around, cx: &mut Context<Self>) {
        self.around = around;
        cx.notify();
    }

    pub(crate) fn focus(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(question) = self.question.as_ref().filter(|_| !self.is_old && self.answers.len() == self.at) else {
            return false;
        };
        question.update(cx, |question, cx| question.focus(window, cx));
        true
    }

    /// Puts the question about the call that the learner stands at.
    fn ask(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let question = self.task.steps.get(self.at).and_then(|step| {
            let AskTask::Question(task) = &step.ask;
            Question::read(&task.question)
        });
        self.question = question.map(|question| cx.new(|cx| QuestionView::new(question, None, window, cx).bare()));
        self._hearing = self.question.as_ref().map(|question| {
            cx.subscribe_in(question, window, |step, _, event: &QuestionEvent, window, cx| match event {
                QuestionEvent::Confirmed => step.say(true, window, cx),
                _ => cx.notify(),
            })
        });
    }

    fn picked(&self, cx: &gpui::App) -> Option<String> {
        match self.question.as_ref()?.read(cx).answer() {
            Answer::Choice { option_ids, .. } => option_ids.into_iter().next(),
            _ => None,
        }
    }

    fn say(&mut self, is_known: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.answers.len() > self.at {
            return;
        }
        let choice = match (is_known, self.picked(cx)) {
            (true, Some(choice)) => choice,
            (true, None) => return,
            (false, _) => String::new(),
        };
        self.answers.push(choice);
        if let Some(question) = &self.question {
            question.update(cx, |question, cx| {
                question.set_locked(true, cx);
                question.set_checked(true, cx);
            });
        }
        // The last answer completes the chain, so it is written down even if the learner leaves before reading how it
        // ends.
        if self.answers.len() == self.task.steps.len() {
            self.save(window, cx);
        }
        window.focus(&self.keyboard, cx);
        cx.notify();
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.trouble = None;
        let id = self.task.id.clone();
        let help = self.study.read(cx).help_since(&id);
        let learning =
            learn(&self.study, deed("answer", &id, json!({ "choices": self.answers, "help": help })), cx);
        self._saving = Some(cx.spawn_in(window, async move |this, cx| {
            let learnt = learning.await;
            this.update(cx, |step, cx| {
                match learnt.map(|learnt| learnt.told) {
                    Ok(Some(told)) => {
                        step.study.update(cx, |study, _| study.help().settle(&id));
                        step.told = Some(Rc::new(told));
                    }
                    Ok(None) => step.trouble = Some("Your answers could not be judged. Try to save them again.".into()),
                    Err(failure) => {
                        step.trouble = Some(sentence(failure, "Your answers could not be saved. Try it again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn walk(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.at += 1;
        self.ask(window, cx);
        if !self.focus(window, cx) {
            window.focus(&self.keyboard, cx);
        }
        cx.notify();
    }

    fn again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let id = self.task.id.clone();
        self.study.update(cx, |study, _| study.help().reveal(&id));
        (self.at, self.is_old, self.is_again, self.told, self.trouble) = (0, false, true, None, None);
        self.answers.clear();
        self.ask(window, cx);
        self.focus(window, cx);
        cx.notify();
    }

    /// The calls made so far, as a trail that ends where the learner is standing.
    fn trail(&self, is_finished: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let go = Study::goes(&self.study);
        let steps = self.task.steps.iter().map(|step| (&step.symbol, &step.go));
        let mut names: Vec<_> = steps.take(if is_finished { usize::MAX } else { self.at + 1 }).collect();
        if is_finished {
            names.push((&self.task.end.symbol, &self.task.end.go));
        }
        let count = names.len();
        let mut trail = Vec::new();
        for (index, (symbol, address)) in names.into_iter().enumerate() {
            if index > 0 {
                trail.push(div().mx(rem(0.38)).text_color(of.ink_faint).child("→").into_any_element());
            }
            let is_here = !is_finished && index + 1 == count;
            trail.push(if is_here {
                named("trail-here", Role::Label, format!("You are at {symbol}"))
                    .px(rem(0.29))
                    .py(rem(0.1))
                    .rounded(rem(0.1923))
                    .bg(of.ink)
                    .text_color(of.paper)
                    .child(symbol.clone())
                    .into_any_element()
            } else {
                let code = format!("`{symbol}`");
                leads(format!("trail {index}"), &code, address, &go, cx).into_any_element()
            });
        }
        if !is_finished {
            trail.push(div().mx(rem(0.38)).text_color(of.ink_faint).child("→").into_any_element());
            trail.push(div().text_color(of.ink_faint).font_weight(dress::SEMIBOLD).child("?").into_any_element());
        }
        named("trail", Role::List, "The path so far")
            .flex()
            .flex_wrap()
            .items_baseline()
            .gap_y(rem(0.24))
            .code(0.625, cx)
            .line_height(relative(1.4))
            .children(trail)
    }

    fn label(&self, at: usize) -> String {
        let AskTask::Question(task) = &self.task.steps[at].ask;
        let choices = task.question["choices"].as_array().into_iter().flatten();
        let answer = self.answers.get(at).map(String::as_str).unwrap_or_default();
        let label = choices.filter(|choice| choice["id"] == answer).find_map(|choice| choice["label"].as_str());
        label.map_or_else(|| "I don't know".to_owned(), |label| label.replace('`', ""))
    }

    /// The whole chain, with what each call does and what the learner said.
    fn summed_up(&self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let go = Study::goes(&self.study);
        let page =
            |name: String, window: &Window| Page::new(name, go.clone(), room(window, 0.0, crate::parts::WIDEST));
        let rows: Vec<_> = self
            .task
            .steps
            .iter()
            .enumerate()
            .map(|(index, step)| {
                let is_right = self.is_old || self.answers.get(index) == Some(&step.right);
                let colour = if is_right { of.green_deep } else { of.red };
                let number = div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .mt(rem(0.08))
                    .size(rem(0.9))
                    .rounded_full()
                    .border(px(if is_right { 1.0 } else { 1.5 }))
                    .when(!is_right, |this| this.border_dashed())
                    .border_color(colour)
                    .text_color(colour)
                    .mono(0.4808, cx)
                    .font_weight(dress::SEMIBOLD)
                    .child((index + 1).to_string());
                let said = (!is_right).then(|| format!("You said {}.", self.label(index)));
                let name = [Some(plain(&step.md)), said.clone()].into_iter().flatten().collect::<Vec<_>>().join(" ");
                let words = blocks::text(&step.md, &page(format!("call {index}"), window), cx)
                    .text_size(rem(0.673))
                    .line_height(relative(1.5));
                named(("told", index), Role::ListItem, name).flex().gap(rem(0.45)).child(number).child(
                    div().flex_1().min_w_0().child(words).children(said.map(|said| {
                        div().ui(0.5769, cx).line_height(relative(1.5)).text_color(of.ink_soft).child(said)
                    })),
                )
            })
            .collect();
        named("chain", Role::List, "The calls, one after the other")
            .flex()
            .flex_col()
            .gap(rem(0.43))
            .children(rows)
    }

    /// Whether this call was right, and where it leads.
    fn turn(&self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let step = &self.task.steps[self.at];
        let answer = &self.answers[self.at];
        let is_right = *answer == step.right;
        let (glyph, colour, says) = match () {
            () if is_right => (Glyph::Check, of.green_deep, "Right."),
            () if answer.is_empty() => (Glyph::Bulb, of.ink_soft, "Here is the answer."),
            () => (Glyph::X, of.red, "Not quite."),
        };
        let page = Page::new(
            format!("turn {}", self.at),
            Study::goes(&self.study),
            room(window, 0.0, crate::parts::WIDEST),
        );
        let words = format!("**{says}** {}", step.md);
        let is_last = self.at + 1 == self.task.steps.len();
        named("turn", Role::Status, plain(&words))
            .track_focus(&self.keyboard)
            .on_key_down(cx.listener(|step, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "enter" && !event.is_held && step.keyboard.is_focused(window) {
                    cx.stop_propagation();
                    step.walk(window, cx);
                }
            }))
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .px(rem(0.62))
            .py(rem(0.53))
            .border_l(px(3.0))
            .map(|this| if is_right { this.border_color(of.green) } else { this.border_dashed().border_color(of.red) })
            .bg(of.paper_deep)
            .child(
                div()
                    .flex()
                    .gap(rem(0.34))
                    .child(div().flex_none().pt(rem(0.17)).text_color(colour).child(icon(glyph).size(14.0)))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(blocks::text(&words, &page, cx).text_size(rem(0.673)).line_height(relative(1.5))),
                    ),
            )
            .child(
                doors().child(
                    button("walk", if is_last { "See where it ends" } else { "Go there" })
                        .primary()
                        .glyph(Glyph::Right)
                        .on_click(cx.listener(|step, _, window, cx| step.walk(window, cx))),
                ),
            )
    }
}

impl Render for TraceStep {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = div().flex().flex_col().gap(rem(0.53)).w_full();
        let trouble = self.trouble.clone().map(|trouble| {
            div().flex().flex_col().items_start().gap(rem(0.34)).child(alarm(trouble, cx)).child(
                button("save-again", "Save it again")
                    .glyph(Glyph::Refresh)
                    .on_click(cx.listener(|step, _, window, cx| step.save(window, cx))),
            )
        });
        if self.is_old || self.at >= self.task.steps.len() {
            let end = match self.told.clone() {
                Some(told) => {
                    let page = Page::new(
                        format!("told {}", self.task.id),
                        Study::goes(&self.study),
                        room(window, 0.0, crate::parts::WIDEST),
                    );
                    let ways = Ways {
                        next: self.around.next.clone(),
                        on_next: Box::new(cx.listener(|_, _, _, cx| cx.emit(Onward))),
                        again: Some((
                            "Do it again",
                            Box::new(cx.listener(|step, _, window, cx| step.again(window, cx))),
                        )),
                    };
                    Some(verdict(&told, &self.keyboard, &page, ways, window, cx).into_any_element())
                }
                None if trouble.is_none() => Some(loading("Looking where it ends", cx).into_any_element()),
                None => None,
            };
            return page
                .child(prompt(&self.task.md, cx))
                .child(self.trail(true, cx))
                .child(self.summed_up(window, cx))
                .children(end)
                .children(trouble);
        }
        let step = &self.task.steps[self.at];
        let is_told = self.answers.len() > self.at;
        let AskTask::Question(task) = &step.ask;
        let asked = task.question["prompt"].as_str().unwrap_or_default();
        let shown = excerpt(format!("call {}", self.at), if is_told { &step.told } else { &step.code }, None, cx);
        let place = faint(&format!("{} · `{}`", step.says, step.path), cx);
        let question = prompt(&keating_screen_codebases::inline::spans(asked), cx);
        let below = if is_told {
            self.turn(window, cx).into_any_element()
        } else {
            let has_picked = self.picked(cx).is_some();
            doors()
                .child(
                    button("check", "Check")
                        .primary()
                        .disabled(!has_picked)
                        .on_click(cx.listener(|step, _, window, cx| step.say(true, window, cx))),
                )
                .child(
                    button("not-known", "I don't know")
                        .ghost()
                        .on_click(cx.listener(|step, _, window, cx| step.say(false, window, cx))),
                )
                .into_any_element()
        };
        let is_first = self.at == 0;
        let rested = self.around.rested.clone().filter(|_| is_first && !is_told && !self.is_again);
        let rested = rested.map(|says| asked_again(&says, cx).into_any_element());
        page.children(rested)
            .when(is_first, |this| this.child(prompt(&self.task.md, cx)))
            .child(self.trail(false, cx))
            .child(place)
            .child(shown)
            .child(div().ui(0.673, cx).child(question.text_size(rem(0.7212))))
            .children(self.question.clone())
            .child(below)
            .children(trouble)
    }
}
