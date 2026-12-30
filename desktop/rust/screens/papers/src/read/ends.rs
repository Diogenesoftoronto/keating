//! The end of a section: a place to stop and use what it said, for those who want to.

use gpui::{Context, Div, Entity, Focusable as _, Role, Window, component::input::TextareaState, div, prelude::*};
use keating_contracts::paper::{Mark, SavedAs, SavedPassage};
use keating_frame::now;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, named, question, rem, words};

use super::Read;
use crate::{
    about::row,
    desk::{Request, Round, Wish},
    parts::{cited, plural, writing},
};

/// An explanation that is being written.
pub(super) struct Saying {
    section: usize,
    text: Entity<TextareaState>,
}

impl Read {
    /// Nothing for a part that only says what is coming, for the sources, and for those who want no questions here.
    pub(super) fn end(&mut self, section: usize, window: &mut Window, cx: &mut Context<Self>) -> Option<Div> {
        let of = cx.colours();
        let part = self.paper.sections.get(section)?.clone();
        let desk = self.desk.read(cx);
        let progress = desk.progress();
        if part.back || progress.is_quiet() || matches!(part.title.as_ref(), "Abstract" | "Opening") {
            return None;
        }
        let own: Vec<_> =
            desk.questions().iter().filter(|question| question.section == Some(section)).cloned().collect();
        let answers: Vec<_> = own.iter().filter_map(|question| progress.answer(&question.id)).collect();
        let right = answers.iter().filter(|answer| answer.credit >= 1.0).count();
        let open: Vec<_> = own.iter().filter(|question| progress.answer(&question.id).is_none()).cloned().collect();
        let said = progress
            .passages()
            .into_iter()
            .rfind(|(_, passage)| passage.kind == SavedAs::Explained && passage.section == part.id)
            .and_then(|(_, passage)| passage.answer);
        let mark = progress.mark(&part.id);
        let small = |fact: String| words(fact).mono(0.5288, cx).text_color(of.ink_faint);
        let title = div()
            .flex()
            .flex_wrap()
            .items_baseline()
            .gap_x(rem(0.6))
            .child(words(format!("End of {}", part.name)).font_weight(SEMIBOLD))
            .children((mark != Mark::Unstarted).then(|| small(mark.words().1.to_owned())))
            .children(
                (!answers.is_empty()).then(|| small(format!("{right} of {} right", plural(answers.len(), "answer")))),
            );
        let saying = self.saying.as_ref().filter(|saying| saying.section == section).map(|saying| saying.text.clone());
        let is_saying = saying.is_some();
        let form = saying.map(|text| {
            let is_empty = text.read(cx).value().trim().is_empty();
            div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .child(
                    question("Why did the paper need this part? Say what it settles, and how.", cx)
                        .text_size(rem(0.8173)),
                )
                .child(writing("What this part was for", &text, window, cx))
                .child(
                    row()
                        .child(
                            button("keep-saying", "Keep it")
                                .primary()
                                .small()
                                .disabled(is_empty)
                                .on_click(cx.listener(move |read, _, _, cx| read.keep_saying(cx))),
                        )
                        .child(button("stop-saying", "Not now").ghost().small().on_click(cx.listener(
                            |read, _, _, cx| {
                                read.saying = None;
                                read.text.remeasure();
                                cx.notify();
                            },
                        ))),
                )
        });
        let buttons = (!is_saying).then(|| {
            let answer = (!open.is_empty()).then(|| {
                let label = if own.len() == 1 {
                    "Answer a question".to_owned()
                } else {
                    format!("Answer {}", plural(open.len(), "question"))
                };
                let (desk, title) = (self.desk.clone(), part.name.clone());
                button(("answer", section), label).primary().small().glyph(Glyph::Quiz).on_click(move |_, _, cx| {
                    let round =
                        Round { title: title.clone(), questions: open.clone(), back: "Back to the paper".into() };
                    desk.update(cx, |_, cx| cx.emit(Wish::Practise(round)));
                })
            });
            let say = if said.is_some() { "Say it better" } else { "Say what it was for" };
            let check = said.clone().map(|said| {
                let text = format!("Check my explanation of why the paper needed “{}”: {said}", part.name);
                let request = Request { text: Some(text), quote: None, check: Some(part.id.clone()) };
                let desk = self.desk.clone();
                button(("check", section), "Check it with Keating")
                    .small()
                    .glyph(Glyph::Message)
                    .on_click(move |_, _, cx| desk.update(cx, |_, cx| cx.emit(Wish::Ask(request.clone()))))
            });
            let before = said.clone();
            let say = button(("say", section), say).small().glyph(Glyph::Pen).on_click(
                cx.listener(move |read, _, window, cx| read.begin_saying(section, before.as_deref(), window, cx)),
            );
            let lost = (mark != Mark::Lost).then(|| {
                let text = format!("I'm lost in “{}” (p. {})", part.name, part.page);
                let (desk, id) = (self.desk.clone(), part.id.clone());
                button(("lost", section), "I'm lost").ghost().small().on_click(move |_, _, cx| {
                    let request = Request { text: Some(text.clone()), ..Request::default() };
                    desk.update(cx, |desk, cx| {
                        desk.change(|progress| progress.set_mark(&id, Mark::Lost), cx);
                        cx.emit(Wish::Ask(request));
                    });
                })
            });
            let skip = (mark == Mark::Unstarted).then(|| {
                let id = part.id.clone();
                button(("skip", section), "Not for me").ghost().small().on_click(cx.listener(move |read, _, _, cx| {
                    read.desk.update(cx, |desk, cx| desk.change(|progress| progress.set_mark(&id, Mark::Skipped), cx));
                }))
            });
            row().children(answer).children(check).child(say).children(lost).children(skip)
        });
        let card = named(("end", section), Role::Group, format!("After {}", part.name))
            .w_full()
            .flex()
            .flex_col()
            .gap(rem(0.45))
            .px(rem(0.62))
            .py(rem(0.55))
            .border_y_1()
            .border_color(of.line)
            .bg(of.paper)
            .ui(0.673, cx)
            .cursor_default()
            .child(title)
            .children(said.filter(|_| !is_saying).map(|said| cited(said, cx)))
            .children(form)
            .children(buttons);
        Some(div().pt(rem(1.4)).pb(rem(0.6)).child(card))
    }

    fn begin_saying(&mut self, section: usize, before: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        let before = before.unwrap_or_default().to_owned();
        let text = cx.new(|cx| TextareaState::new(window, cx).auto_grow(3, 10).default_value(before));
        cx.observe(&text, |read, _, cx| {
            read.text.remeasure();
            cx.notify();
        })
        .detach();
        window.focus(&text.focus_handle(cx), cx);
        self.saying = Some(Saying { section, text });
        self.text.remeasure();
        self.sheets.remeasure();
        cx.notify();
    }

    fn keep_saying(&mut self, cx: &mut Context<Self>) {
        let Some(Saying { section, text }) = &self.saying else { return };
        let written = text.read(cx).value().trim().to_owned();
        let Some(part) = self.paper.sections.get(*section).filter(|_| !written.is_empty()) else { return };
        let Some(quote) = self.desk.read(cx).quote(part.page, *section, &part.title) else { return };
        keating_sound::play("reader.passage.save");
        let passage = SavedPassage { quote, section: part.id.clone(), kind: SavedAs::Explained, answer: Some(written) };
        self.desk.update(cx, |desk, cx| desk.change(|progress| progress.add_passage(&passage, now()), cx));
        self.saying = None;
        self.text.remeasure();
        cx.notify();
    }
}
