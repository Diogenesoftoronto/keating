//! A quick check: a few questions in a row, which are handed in together.

use gpui::{
    AppContext as _, Context, ElementId, Entity, EventEmitter, IntoElement, Render, Window, div, prelude::*, relative,
};
use keating_contracts::{activity::Deed, document::QuestionGroup, question::Response};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, hint, icon_button, meter, rem, words};

use crate::{
    Act, Known, Working, frame,
    parts::{fact, finished},
    question::{QuestionEvent, QuestionView},
};

pub struct GroupView {
    group: QuestionGroup,
    questions: Vec<Entity<QuestionView>>,
    place: usize,
    is_open: bool,
    is_saved: bool,
    /// Handed in and not kept yet. A second try hands in the same.
    handed_in: Option<Deed>,
    /// It could not be kept.
    is_refused: bool,
    shows_intro: bool,
    shows_answers: bool,
}

impl EventEmitter<Act> for GroupView {}

fn saved(group: &QuestionGroup, known: &Known) -> Option<Vec<Response>> {
    let receipt = known.work.done(&group.id, |deed| matches!(deed, Deed::SubmitQuestionGroup { .. }))?;
    match &receipt.action.deed {
        Deed::SubmitQuestionGroup { responses } => Some(responses.clone()),
        _ => None,
    }
}

impl GroupView {
    pub(crate) fn new(group: QuestionGroup, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (saved, is_open) = (saved(&group, known), known.is_open());
        let is_locked = saved.is_some() || !is_open;
        let questions = group.questions.iter().map(|question| {
            let given = saved.iter().flatten().find(|response| response.question_id == question.id);
            let answer = given.map(|response| response.answer.clone());
            let view = cx.new(|cx| {
                let mut view = QuestionView::new(question.clone(), answer, window, cx);
                view.set_locked(is_locked, cx);
                view
            });
            cx.subscribe_in(&view, window, |group: &mut Self, _, event: &QuestionEvent, window, cx| match event {
                QuestionEvent::Confirmed => group.go_on(window, cx),
                QuestionEvent::Changed | QuestionEvent::HintOpened => cx.notify(),
            })
            .detach();
            view
        });
        Self {
            questions: questions.collect(),
            group,
            place: 0,
            is_open,
            is_saved: saved.is_some(),
            handed_in: None,
            is_refused: false,
            shows_intro: false,
            shows_answers: false,
        }
    }

    fn move_to(&mut self, place: usize, window: &mut Window, cx: &mut Context<Self>) {
        self.place = place;
        self.questions[place].update(cx, |question, cx| question.focus(window, cx));
        cx.notify();
    }

    fn go_on(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.place + 1 < self.questions.len() {
            self.move_to(self.place + 1, window, cx);
        } else {
            self.finish(cx);
        }
    }

    fn is_ready(&self, cx: &Context<Self>) -> bool {
        self.questions.iter().all(|question| question.read(cx).is_ready())
    }

    fn finish(&mut self, cx: &mut Context<Self>) {
        if !self.is_open || self.is_saved || !self.is_ready(cx) {
            return;
        }
        let responses = || {
            let response = |view: &Entity<QuestionView>| {
                let question = view.read(cx);
                Response { question_id: question.question().id.clone(), answer: question.answer() }
            };
            self.questions.iter().map(response).collect()
        };
        let deed = self.handed_in.clone().unwrap_or_else(|| Deed::SubmitQuestionGroup { responses: responses() });
        (self.handed_in, self.is_refused) = (Some(deed.clone()), false);
        for question in &self.questions {
            question.update(cx, |question, cx| question.set_locked(true, cx));
        }
        let about = self.group.topic.as_ref().filter(|topic| !topic.is_empty());
        let about = about.map(|topic| format!(" about {topic}")).unwrap_or_default();
        let sentence = format!("Answered {} questions{about}", self.questions.len());
        keating_sound::play("question.complete");
        cx.emit(Act { node: self.group.id.clone(), deed, sentence });
        cx.notify();
    }
}

impl Working for GroupView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_saved = saved(&self.group, known).is_some();
        self.is_open = known.is_open();
        self.is_refused = !self.is_saved && self.handed_in.is_some();
        if self.is_saved {
            self.handed_in = None;
        }
        cx.notify();
    }
}

impl Render for GroupView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let name = |what: &str| ElementId::Name(format!("{what} {}", self.group.id).into());
        let fold = |what: &'static str, label: &'static str, is_open: bool| {
            button(name(what), label).ghost().small().after(if is_open { Glyph::Chevu } else { Glyph::Chev })
        };
        let intro = self.group.intro.clone().filter(|intro| !intro.trim().is_empty()).map(|intro| {
            let toggle = cx.listener(|group: &mut Self, _: &gpui::ClickEvent, _, cx| {
                group.shows_intro = !group.shows_intro;
                cx.notify();
            });
            div()
                .flex()
                .flex_col()
                .items_start()
                .child(fold("intro", "Before you start", self.shows_intro).on_click(toggle))
                .children(self.shows_intro.then(|| {
                    words(intro).px(rem(0.38)).ui(0.57, cx).line_height(relative(1.5)).text_color(of.ink_soft)
                }))
        });
        let title = self.group.title.clone().filter(|title| !title.is_empty());
        let card = frame(Glyph::Help, "Quick check").when_some(title, |card, title| card.title(title)).children(intro);
        if self.is_saved {
            let toggle = cx.listener(|group: &mut Self, _: &gpui::ClickEvent, _, cx| {
                group.shows_answers = !group.shows_answers;
                cx.notify();
            });
            let answers = if self.shows_answers { self.questions.clone() } else { Vec::new() };
            return card.child(finished("Check complete", "Answers saved.", cx)).child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.6))
                    .child(div().flex().child(fold("answers", "Your answers", self.shows_answers).on_click(toggle)))
                    .children(answers),
            );
        }
        let Some(question) = self.questions.get(self.place).cloned() else {
            return card.child(words("No questions in this check."));
        };
        let (count, is_last) = (self.questions.len(), self.place + 1 == self.questions.len());
        let ready = self.questions.iter().filter(|question| question.read(cx).is_ready()).count();
        let is_locked = !self.is_open || self.handed_in.is_some();
        let next = if is_last {
            let label = if self.is_refused { "Retry save answers" } else { "Finish check" };
            let is_sent = self.handed_in.is_some() && !self.is_refused;
            button(name("finish"), label)
                .primary()
                .after(Glyph::Check)
                .disabled(!self.is_open || is_sent || ready < count)
                .on_click(cx.listener(|group, _, _, cx| group.finish(cx)))
        } else {
            button(name("next"), "Next")
                .primary()
                .after(Glyph::Right)
                .disabled(is_locked || !question.read(cx).is_ready())
                .on_click(cx.listener(|group, _, window, cx| group.go_on(window, cx)))
        };
        let before = icon_button(name("before"), Glyph::Left, "Previous question")
            .disabled(is_locked || self.place == 0)
            .on_click(cx.listener(|group, _, window, cx| {
                group.move_to(group.place.saturating_sub(1), window, cx);
            }));
        card.child(
            div()
                .flex()
                .items_center()
                .gap(rem(0.5))
                .child(meter("Question progress", ready as f32, count as f32, of.green_deep, cx))
                .child(fact(format!("Question {} of {count}", self.place + 1), cx).flex_none()),
        )
        .child(question)
        .when(self.is_refused, |card| card.child(hint("Your answers are ready. Try saving again.", cx)))
        .footer(before)
        .footer(div().flex_1())
        .footer(next)
    }
}
