//! What the learner can do without the paper in front of them.

use gpui::{
    Context, Div, Entity, IntoElement, Render, Role, SharedString, Window, component::input::TextareaState, div,
    prelude::*, relative,
};
use keating_contracts::paper::{KindRow, PaperQuestion, ROUND_SIZE};
use keating_frame::now;
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, eyebrow, meter, question, rem, words};

use crate::{
    about::{expectation, faint, part, row},
    desk::{Desk, Request, Round, Wish},
    parts::{cited, plural, writing},
};

const ASKED: &str = "Say this paper back in three sentences: what they asked, what they did, and what they found.";
const BACK: &str = "Back to your results";

pub(crate) struct Check {
    desk: Entity<Desk>,
    words: Entity<TextareaState>,
    is_editing: bool,
}

impl Check {
    pub(crate) fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let retold = desk.read(cx).progress().retold().to_owned();
        let is_editing = retold.is_empty();
        let words = cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 14).default_value(retold));
        cx.observe(&words, |_, _, cx| cx.notify()).detach();
        Self { desk, words, is_editing }
    }

    fn practise(&self, title: SharedString, questions: Vec<PaperQuestion>, cx: &mut Context<Self>) {
        if !questions.is_empty() {
            let round = Round { title, questions, back: BACK.into() };
            self.desk.update(cx, |_, cx| cx.emit(Wish::Practise(round)));
        }
    }

    fn keep(&mut self, cx: &mut Context<Self>) {
        let text = self.words.read(cx).value().trim().to_owned();
        if text.is_empty() {
            return;
        }
        self.desk.update(cx, |desk, cx| {
            keating_sound::play("reader.passage.save");
            desk.change(|progress| progress.set_retold(&text, now()), cx);
            desk.record_answer(ASKED, &text, None, false, cx);
        });
        self.is_editing = false;
        cx.notify();
    }

    /// The whole paper in the learner's own words. Nobody but them can mark it, so it is kept without a mark.
    fn say_it_back(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let desk = self.desk.read(cx);
        let retold = desk.progress().retold().to_owned();
        let after = desk.paper.entry.as_ref().map(|entry| entry.after.clone()).unwrap_or_default();
        let box_ = part("Say it back", cx);
        if self.is_editing || retold.is_empty() {
            let is_empty = self.words.read(cx).value().trim().is_empty();
            let before = retold.clone();
            let leave = (!retold.is_empty()).then(|| {
                button("leave-retold", "Leave it as it was").ghost().on_click(cx.listener(
                    move |check, _, window, cx| {
                        let before = before.clone();
                        check.words.update(cx, |words, cx| words.set_value(before, window, cx));
                        check.is_editing = false;
                        cx.notify();
                    },
                ))
            });
            let asks = "In three sentences: what did they ask, what did they do, and what did they find?";
            return box_
                .child(question(asks, cx).text_size(rem(0.8173)))
                .child(writing("The paper in three sentences", &self.words, window, cx))
                .child(
                    row()
                        .child(
                            button("keep-retold", "Keep it")
                                .primary()
                                .disabled(is_empty)
                                .on_click(cx.listener(|check, _, _, cx| check.keep(cx))),
                        )
                        .children(leave),
                );
        }
        let of = cx.colours();
        let hold = (!after.is_empty()).then(|| {
            let lines = after.into_iter().map(|line| {
                div()
                    .flex()
                    .gap(rem(0.35))
                    .text_color(of.ink_soft)
                    .child(div().flex_none().text_color(of.ink_faint).child("–"))
                    .child(words(line).flex_1().min_w_0())
            });
            div()
                .flex()
                .flex_col()
                .gap(rem(0.3))
                .child(words("Hold it against what the paper lets you explain:"))
                .children(lines.collect::<Vec<_>>())
        });
        let compare = {
            let desk = self.desk.clone();
            let text = format!(
                "Compare my summary with the paper. Say what holds, what is missing and what is wrong: {retold}"
            );
            button("compare", "Ask Keating to compare it with the paper").glyph(Glyph::Message).on_click(
                move |_, _, cx| {
                    let request = Request { text: Some(text.clone()), ..Request::default() };
                    desk.update(cx, |_, cx| cx.emit(Wish::Ask(request)));
                },
            )
        };
        let again =
            button("retell", "Say it better").ghost().glyph(Glyph::Pen).on_click(cx.listener(|check, _, _, cx| {
                check.is_editing = true;
                cx.notify();
            }));
        box_.child(cited(retold, cx)).children(hold).child(row().child(compare).child(again))
    }

    fn kinds(&self, rows: Vec<KindRow>, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let head =
            |label: &'static str| div().mono(0.5048, cx).font_weight(SEMIBOLD).text_color(of.ink_soft).child(label);
        let lines = rows.into_iter().enumerate().map(|(at, row)| {
            let (name, does) = row.kind.words();
            let count = row.all.len();
            let how = if row.answered > 0 {
                let label = format!("{name}: {} of {count} right", row.right);
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.2))
                    .child(div().w(rem(5.0)).flex().child(meter(label, row.right as f32, count as f32, of.green, cx)))
                    .child(words(format!("{} of {count}", row.right)))
            } else {
                div().child(words(plural(count, "question")))
            };
            let due = (row.due > 0).then(|| faint(format!("{} due again", row.due), cx));
            let label = if row.answered == count && row.due == 0 { "Again" } else { "Start" };
            let start = {
                let all = row.all;
                cx.listener(move |check, _, _, cx| {
                    let desk = check.desk.read(cx);
                    let next = desk.progress().round(&all, desk.now, ROUND_SIZE);
                    let next = if next.is_empty() { all.iter().take(ROUND_SIZE).cloned().collect() } else { next };
                    check.practise(name.into(), next, cx);
                })
            };
            gpui_row(cx)
                .child(div().flex_1().min_w_0().child(words(name)).child(faint(does, cx)))
                .child(div().flex_none().w(rem(6.6)).child(how).children(due))
                .child(
                    div()
                        .flex_none()
                        .w(rem(3.4))
                        .flex()
                        .justify_end()
                        .child(button(("start", at), label).named(format!("{label}: {name}")).small().on_click(start)),
                )
        });
        let lines: Vec<_> = lines.collect();
        let title = gpui_row(cx)
            .border_t_0()
            .child(div().flex_1().child(head("Kind")))
            .child(div().flex_none().w(rem(6.6)).child(head("Right from memory")))
            .child(div().flex_none().w(rem(3.4)));
        let small = "This counts answers. It cannot tell whether you will remember them next month, or use them elsewhere, \
                     which is why right answers come back later.";
        part("Kinds of question", cx)
            .child(div().flex().flex_col().child(title).children(lines))
            .child(faint(small, cx))
    }
}

fn gpui_row(cx: &gpui::App) -> Div {
    div().flex().items_start().gap(rem(0.5)).py(rem(0.38)).border_t_1().border_color(cx.colours().line_soft)
}

impl Render for Check {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let desk = self.desk.read(cx);
        let (paper, progress) = (desk.paper.clone(), desk.progress());
        let rows = progress.by_kind(desk.questions(), desk.now);
        let round = progress.round(desk.questions(), desk.now, ROUND_SIZE);
        let sum = |count: fn(&KindRow) -> usize| rows.iter().map(count).sum::<usize>();
        let (due, answered, all) = (sum(|row| row.due), sum(|row| row.answered), sum(|row| row.all.len()));
        let about = match () {
            () if paper.scanned => "This file has no text, so there is nothing to ask about it here.".to_owned(),
            () => {
                let made = "Nobody has prepared this paper, so the questions come from how it is built: they show \
                            whether you read it with attention, not whether you understood it.";
                let made = if paper.prepared { "" } else { made };
                format!(
                    "Each question is settled by words of the paper, and you see them once you have answered. {made}"
                )
            }
        };
        let start = (all > 0).then(|| {
            let label = if round.is_empty() {
                "Nothing is due".to_owned()
            } else {
                format!("Start {}", plural(round.len(), "question"))
            };
            let state = [
                (due > 0).then(|| format!("{due} due again")),
                Some(if all > answered {
                    format!("{} not asked yet", all - answered)
                } else {
                    "all asked once".into()
                }),
            ];
            let state = state.into_iter().flatten().collect::<Vec<_>>().join(" · ");
            let is_empty = round.is_empty();
            let title = paper.title.clone();
            let start = cx.listener(move |check, _, _, cx| check.practise(title.clone(), round.clone(), cx));
            row()
                .child(button("start-round", label).primary().glyph(Glyph::Play).disabled(is_empty).on_click(start))
                .child(faint(state, cx))
        });
        let head = div()
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .child(eyebrow("Check yourself", cx))
            .child(
                question("What can you do without the paper in front of you?", cx)
                    .role(Role::Heading)
                    .aria_level(2)
                    .text_size(rem(1.3462))
                    .line_height(relative(1.18)),
            )
            .child(words(about.trim_end().to_owned()).text_color(of.ink_soft));
        let expected = self.desk.read(cx).progress().expected().is_some();
        let expected = expected.then(|| expectation(&self.desk, false, cx));
        let retell = self.say_it_back(window, cx);
        let kinds = (!rows.is_empty()).then(|| self.kinds(rows, cx));
        div().id("check-page").size_full().overflow_y_scroll().child(
            div()
                .w_full()
                .max_w(rem(35.0))
                .mx_auto()
                .px(rem(1.0))
                .pt(rem(1.35))
                .pb(rem(4.0))
                .flex()
                .flex_col()
                .gap(rem(1.4))
                .ui(0.673, cx)
                .line_height(relative(1.5))
                .child(head)
                .children(start)
                .children(expected)
                .child(retell)
                .children(kinds),
        )
    }
}
