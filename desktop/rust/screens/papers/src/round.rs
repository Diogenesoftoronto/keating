//! A round of questions, over the paper, so that answering means remembering. Closing it to look something up is fine,
//! and counts as help.

use std::{collections::HashMap, rc::Rc, time::Duration};

use gpui::{
    AnyElement, Context, Div, Entity, FocusHandle, IntoElement, KeyDownEvent, Render, Role, ScrollHandle, Subscription,
    Window, div, prelude::*, px, relative,
};
use keating_activities::{QuestionEvent, QuestionView};
use keating_contracts::{
    paper::{Kind, Mark, PaperQuestion, origin_of},
    question::Question,
};
use keating_frame::now;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, eyebrow, icon, icon_button, named, question, rem,
    words,
};
use serde_json::Value;

use crate::{
    about::{faint, row},
    desk::{Desk, Request, Round, Wish},
    parts::{OnClick, passages},
};

/// Who gives an answer back this soon after seeing it shows that they saw it.
const FRESH: Duration = Duration::from_mins(10);

pub(crate) struct Questions {
    desk: Entity<Desk>,
    round: Round,
    at: usize,
    /// What each answer was worth.
    credits: HashMap<String, f64>,
    card: Option<Entity<QuestionView>>,
    /// They said that they do not know this one.
    was_skipped: bool,
    /// They saw the answer to this one not long ago.
    was_fresh: bool,
    focus: FocusHandle,
    scroll: ScrollHandle,
    _hearing: Option<Subscription>,
}

impl Questions {
    pub(crate) fn new(desk: Entity<Desk>, round: Round, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut layer = Self {
            desk,
            round,
            at: 0,
            credits: HashMap::new(),
            card: None,
            was_skipped: false,
            was_fresh: false,
            focus: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            _hearing: None,
        };
        layer.show(0, window, cx);
        layer
    }

    /// The question that waits for an answer, for the tutor to know about.
    pub(crate) fn waiting(&self) -> Option<&PaperQuestion> {
        self.round.questions.get(self.at).filter(|question| !self.credits.contains_key(&question.id))
    }

    fn show(&mut self, at: usize, window: &mut Window, cx: &mut Context<Self>) {
        (self.at, self.was_skipped, self.was_fresh) = (at, false, false);
        (self.card, self._hearing) = (None, None);
        self.scroll.set_offset(gpui::Point::default());
        window.focus(&self.focus, cx);
        if let Some(asked) = self.round.questions.get(at) {
            let id = asked.id.clone();
            self.desk.update(cx, |desk, _| desk.help.ask(&id));
            if let Some(question) = Question::read(&asked.question) {
                let card = cx.new(|cx| QuestionView::new(question, None, window, cx));
                let hearing =
                    cx.subscribe_in(&card, window, |layer, _, event: &QuestionEvent, window, cx| match event {
                        QuestionEvent::Confirmed => layer.check(window, cx),
                        _ => cx.notify(),
                    });
                (self.card, self._hearing) = (Some(card), Some(hearing));
            }
        }
        cx.notify();
    }

    fn check(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(card) = self.card.as_ref().map(|card| card.read(cx)).filter(|card| card.is_ready()) else { return };
        let answer = card.answer();
        let (words, credit) = (card.question().in_words(&answer), card.question().credit(&answer).unwrap_or(0.0));
        self.settle(credit, &words, window, cx);
    }

    fn give_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.was_skipped = true;
        self.settle(0.0, "I don't know", window, cx);
    }

    fn settle(&mut self, credit: f64, answer: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(asked) = self.waiting().cloned() else { return };
        let now = now();
        let (is_fresh, helped) = self.desk.update(cx, |desk, cx| {
            let before = desk.progress().value()["answers"][&asked.id]["answeredAt"].as_i64().unwrap_or(0);
            let is_fresh = now - before < FRESH.as_millis() as i64;
            let helped = is_fresh || desk.help.since(&asked.id).was_given();
            desk.help.settle(&asked.id);
            let section = asked.section.and_then(|at| desk.paper.sections.get(at)).map(|section| section.id.clone());
            desk.change(
                |progress| {
                    progress.add_answer(&asked, credit, helped, now);
                    // A right answer from memory is the one thing here that checks a section.
                    if let Some(section) = section.filter(|_| credit >= 1.0 && !helped) {
                        progress.set_mark(&section, Mark::Checked);
                    }
                },
                cx,
            );
            let prompt = asked.question["prompt"].as_str().unwrap_or_default();
            desk.record_answer(prompt, answer, Some(credit), helped, cx);
            (is_fresh, helped)
        });
        self.was_fresh = is_fresh && helped;
        keating_sound::play(keating_sound::answer(credit));
        self.credits.insert(asked.id, credit);
        if let Some(card) = &self.card {
            card.update(cx, |card, cx| {
                card.set_locked(true, cx);
                card.set_checked(true, cx);
            });
        }
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn leave(&self) -> OnClick {
        let desk = self.desk.clone();
        Rc::new(move |_, cx| desk.update(cx, |_, cx| cx.emit(Wish::EndRound)))
    }

    fn pips(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (all, right) = (&self.round.questions, self.right());
        let pips = all.iter().enumerate().map(|(at, question)| {
            let pip = div().w(rem(0.7)).h(rem(0.3)).rounded(px(1.0)).border_color(of.ink_soft);
            let pip = if at == self.at { pip.border_2() } else { pip.border_1() };
            match self.credits.get(&question.id) {
                None => pip,
                Some(credit) if *credit >= 1.0 => pip.bg(of.green_deep).border_color(of.green_deep),
                // Not by its colour alone: a missed one is half empty.
                Some(_) => pip.border_color(of.red).child(div().h_full().w(relative(0.5)).bg(of.red)),
            }
        });
        named("pips", Role::Image, format!("{} answered, {right} right", self.credits.len()))
            .flex()
            .gap(px(3.0))
            .children(pips.collect::<Vec<_>>())
    }

    fn right(&self) -> usize {
        self.round.questions.iter().filter(|one| self.credits.get(&one.id).is_some_and(|credit| *credit >= 1.0)).count()
    }

    fn asked(&self, asked: &PaperQuestion, cx: &mut Context<Self>) -> Div {
        let Some(credit) = self.credits.get(&asked.id).copied() else {
            let is_ready = self.card.as_ref().is_some_and(|card| card.read(cx).is_ready());
            let desk = self.desk.read(cx);
            let card = desk.paper.entry.as_ref().filter(|_| desk.paper.prepared).map(|entry| &entry.card);
            let origin = origin_of(asked, &desk.progress().made(), card);
            return self
                .body(cx)
                .child(
                    row()
                        .child(
                            button("check", "Check")
                                .primary()
                                .disabled(!is_ready)
                                .on_click(cx.listener(|layer, _, window, cx| layer.check(window, cx))),
                        )
                        .child(
                            button("not-known", "I don't know")
                                .ghost()
                                .on_click(cx.listener(|layer, _, window, cx| layer.give_up(window, cx))),
                        ),
                )
                .child(faint(origin, cx));
        };
        self.body(cx).child(self.verdict(asked, credit, cx))
    }

    fn body(&self, cx: &Context<Self>) -> Div {
        let missing = "This question could not be shown. Go on to the next one.";
        let card = match &self.card {
            Some(card) => card.clone().into_any_element(),
            None => keating_kit::warning(missing, cx).into_any_element(),
        };
        div().flex().flex_col().gap(rem(0.6)).child(card)
    }

    /// The question settled by the words that decide it.
    fn verdict(&self, asked: &PaperQuestion, credit: f64, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_right = credit >= 1.0;
        let helped = {
            let desk = self.desk.read(cx);
            desk.progress().answer(&asked.id).is_some_and(|answer| answer.helped)
        };
        let (glyph, said) = match () {
            () if is_right => (Glyph::Check, "Right."),
            () if self.was_skipped => (Glyph::Bulb, "Here is the answer."),
            () if credit > 0.0 => (Glyph::X, "Partly right."),
            () => (Glyph::X, "Not quite."),
        };
        let why = asked.question["explanation"].as_str().unwrap_or_default().to_owned();
        let leave = self.leave();
        let (at, count) = (self.at, self.round.questions.len());
        let (label, goes_on) = match () {
            () if at + 1 < count => ("Next question".into(), true),
            () if count > 1 => ("See how it went".into(), true),
            () => (self.round.back.clone(), false),
        };
        let next = {
            let leave = leave.clone();
            let next = cx.listener(move |layer, _: &(), window, cx| layer.show(at + 1, window, cx));
            button("next", label)
                .primary()
                .glyph(Glyph::Right)
                .on_click(move |_, window, cx| if goes_on { next(&(), window, cx) } else { leave(window, cx) })
        };
        let work = asked.passages.first().filter(|_| !is_right).map(|proof| {
            let desk = self.desk.clone();
            let section = asked.section.unwrap_or(0);
            let quote = self.desk.read(cx).quote(proof.page, section, &proof.quote);
            let how = if self.was_skipped { "I did not know." } else { "I got it wrong." };
            let text = format!(
                "I was asked: \"{}\" {how} Help me see it from this passage, one step at a time.",
                asked.question["prompt"].as_str().unwrap_or_default()
            );
            let leave = leave.clone();
            button("work-through", "Work through it with Keating").ghost().glyph(Glyph::Message).on_click(
                move |_, window, cx| {
                    leave(window, cx);
                    let request = Request { text: Some(text.clone()), quote: quote.clone(), check: None };
                    desk.update(cx, |_, cx| cx.emit(Wish::Ask(request)));
                },
            )
        });
        let seen = if self.was_fresh { "You saw the answer not long ago" } else { "The paper or Keating was in view" };
        let seen = (helped && is_right).then(|| faint(format!("{seen}, so this counts as answered with help."), cx));
        named("verdict", Role::Status, format!("{said} {why}"))
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .px(rem(0.62))
            .py(rem(0.55))
            .border_l(px(3.0))
            .map(|this| if is_right { this.border_color(of.green) } else { this.border_dashed().border_color(of.red) })
            .bg(of.paper_deep)
            .child(
                div()
                    .flex()
                    .gap(rem(0.35))
                    .child(
                        div()
                            .flex_none()
                            .pt(px(3.0))
                            .text_color(if is_right { of.green_deep } else { of.red })
                            .child(icon(glyph).size(14.0)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(words(said).font_weight(SEMIBOLD))
                            .children((!why.is_empty()).then(|| words(why))),
                    ),
            )
            .children((!is_right).then(|| key(&asked.question, cx)).flatten())
            .child(passages(&self.desk, &asked.passages, Some(leave.clone()), cx))
            .children(seen)
            .child(row().child(next).children(work))
    }

    fn finished(&self, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let (right, count) = (self.right(), self.round.questions.len());
        let said = if right == count {
            "They come back in a few days, when recalling them is worth more."
        } else {
            "The ones you missed come back soon. Their passages are worth another look while the question is fresh."
        };
        let results = self.round.questions.iter().map(|one| {
            let is_right = self.credits.get(&one.id).is_some_and(|credit| *credit >= 1.0);
            let (glyph, word, colour) =
                if is_right { (Glyph::Check, "Right", of.green_deep) } else { (Glyph::X, "Missed", of.red) };
            div()
                .flex()
                .gap(rem(0.3))
                .pt(rem(0.3))
                .border_t_1()
                .border_color(of.line_soft)
                .child(div().flex_none().pt(px(3.0)).text_color(colour).child(icon(glyph).size(14.0).label(word)))
                .child(words(one.question["prompt"].as_str().unwrap_or_default().to_owned()).flex_1().min_w_0())
        });
        let leave = self.leave();
        let back = button("back", self.round.back.clone()).primary().on_click(move |_, window, cx| leave(window, cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.8))
            .child(question(format!("{right} of {count} right"), cx).text_size(rem(1.3462)).line_height(relative(1.18)))
            .child(words(said))
            .child(div().flex().flex_col().gap(rem(0.3)).children(results.collect::<Vec<_>>()))
            .child(row().child(back))
    }
}

/// The right answer spelled out, for the kinds whose own controls cannot show it.
fn key(question: &Value, cx: &Context<Questions>) -> Option<AnyElement> {
    let of = cx.colours();
    let texts = |field: &str| -> Vec<String> {
        question[field].as_array().into_iter().flatten().filter_map(|one| one.as_str().map(ToOwned::to_owned)).collect()
    };
    let list = div().flex().flex_col().gap(rem(0.2)).ui(0.625, cx);
    match question["kind"].as_str()? {
        "ordering" => {
            let steps = texts("correctAnswers").into_iter().enumerate().map(|(at, step)| {
                div()
                    .flex()
                    .gap(rem(0.35))
                    .child(div().flex_none().w(rem(0.9)).text_color(of.ink_faint).child(format!("{}.", at + 1)))
                    .child(words(step).flex_1().min_w_0())
            });
            Some(list.children(steps.collect::<Vec<_>>()).into_any_element())
        }
        "matching" | "classification" => {
            let named = |id: &str| {
                let choices = question["choices"].as_array().into_iter().flatten();
                let choice = choices.clone().find(|choice| choice["id"] == id)?;
                choice["label"].as_str().map(ToOwned::to_owned)
            };
            let pairs = texts("items").into_iter().zip(texts("correctMatches")).map(|(item, match_)| {
                div()
                    .flex()
                    .gap(rem(0.6))
                    .py(rem(0.18))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .child(words(item).w(relative(0.6)).min_w_0())
                    .child(words(named(&match_).unwrap_or_default()).flex_1().min_w_0().text_color(of.ink_soft))
            });
            Some(list.children(pairs.collect::<Vec<_>>()).into_any_element())
        }
        _ => None,
    }
}

/// What a kind of question is called.
fn name(kind: Kind) -> &'static str {
    kind.words().0
}

impl Render for Questions {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let asked = self.round.questions.get(self.at).cloned();
        let count = self.round.questions.len();
        let title = match &asked {
            None => "Finished".to_owned(),
            Some(asked) if count > 1 => format!("Question {} of {count} · {}", self.at + 1, name(asked.kind)),
            Some(asked) => name(asked.kind).to_owned(),
        };
        let body = match &asked {
            Some(asked) => self.asked(asked, cx),
            None => self.finished(cx),
        };
        let (close, escape) = (self.leave(), self.leave());
        let back = self.round.back.clone();
        named("questions", Role::Region, format!("Questions: {}", self.round.title))
            .size_full()
            .flex()
            .flex_col()
            .occlude()
            .bg(of.paper)
            .ui(0.673, cx)
            .line_height(relative(1.5))
            .on_key_down(move |event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "escape" {
                    cx.stop_propagation();
                    escape(window, cx);
                }
            })
            .child(
                div()
                    .flex_none()
                    .flex()
                    .items_center()
                    .gap(rem(0.6))
                    .min_h(rem(1.8269))
                    .pl(rem(0.8))
                    .pr(rem(0.5))
                    .py(rem(0.3))
                    .border_b_1()
                    .border_color(of.line_soft)
                    .child(eyebrow(title, cx).text_color(of.ink_soft))
                    .children((count > 1).then(|| self.pips(cx)))
                    .child(div().flex_1())
                    .child(
                        icon_button("leave-round", Glyph::X, format!("Close: {back}"))
                            .small()
                            .on_click(move |_, window, cx| close(window, cx)),
                    ),
            )
            .child(
                div().id("round").flex_1().min_h_0().overflow_y_scroll().track_scroll(&self.scroll).child(
                    div()
                        .track_focus(&self.focus)
                        .w_full()
                        .max_w(rem(35.0))
                        .mx_auto()
                        .px(rem(1.0))
                        .pt(rem(1.3))
                        .pb(rem(3.0))
                        .child(body),
                ),
            )
    }
}
