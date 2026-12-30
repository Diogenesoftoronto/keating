//! One question, and the ways to answer it: choose, write, fill gaps, sort rows, put things in order.

use gpui::{
    AnyElement, App, Context, ElementId, Entity, EventEmitter, FocusHandle, Focusable as _, Hsla, IntoElement,
    KeyDownEvent, Render, SharedString, Styled, Subscription, Window,
    base::{self, input::InputEvent},
    component::{
        Sizable as _,
        input::{Input, InputState, Textarea, TextareaState},
    },
    div,
    prelude::*,
    px, relative,
};
use keating_contracts::{
    activity::Deed,
    number::text,
    question::{Answer, Choice, Draft, Kind, Piece, Question, Row, pieces},
};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, dress, glyph, hint, icon, icon_button, item, menu, named, rem,
};

use crate::{
    Act, Known, Working, frame,
    spans::{self, WithCode, bare, with_code},
};

/// The learner changed something in a question.
pub enum QuestionEvent {
    Changed,
    HintOpened,
    /// Enter was pressed in a question that is ready.
    Confirmed,
}

pub struct QuestionView {
    question: Question,
    draft: Draft,
    /// The field for a free text, and for the words beside the choices.
    words: Option<Entity<TextareaState>>,
    gaps: Vec<Entity<InputState>>,
    reasons: Vec<Entity<InputState>>,
    /// It has a button of its own to send the answer.
    is_alone: bool,
    /// The answer cannot be changed any more.
    is_locked: bool,
    /// The answer is kept. Before that it is only sent.
    is_saved: bool,
    /// The key has been shown, so right and wrong are marked.
    is_checked: bool,
    /// The question itself stands somewhere else on the page.
    is_bare: bool,
    is_hint_open: bool,
    focus: FocusHandle,
    _fields: Vec<Subscription>,
}

impl EventEmitter<Act> for QuestionView {}
impl EventEmitter<QuestionEvent> for QuestionView {}

impl Working for QuestionView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_saved = saved_answer(&self.question, known).is_some();
        self.is_locked = self.is_saved;
        cx.notify();
    }
}

fn saved_answer(question: &Question, known: &Known) -> Option<Answer> {
    known.work.done(&question.id, |deed| deed.answer(question).is_some())?.action.deed.answer(question)
}

impl QuestionView {
    /// A question that stands alone in a lesson. A saved answer closes it.
    pub(crate) fn alone(question: Question, known: &Known, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let answer = saved_answer(&question, known);
        let is_saved = answer.is_some();
        Self { is_alone: true, is_locked: is_saved, is_saved, ..Self::new(question, answer, window, cx) }
    }

    /// A question inside a quiz, a group or a page of its own, which decides when it is done. Listen to its
    /// [`QuestionEvent`]s.
    pub fn new(question: Question, answer: Option<Answer>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let draft = answer.map_or_else(|| Draft::new(&question), |answer| Draft::resume(&question, &answer));
        let mut fields = Vec::new();
        let answer = draft.answer(&question);
        let is_written = match &answer {
            Answer::Text { .. } => question.kind != Some(Kind::Slider),
            Answer::Choice { text, .. } => text.is_some(),
            _ => false,
        };
        let words = is_written.then(|| {
            let written = draft.text.clone();
            let placeholder = match &answer {
                Answer::Choice { .. } => "Your own answer, or why you chose that",
                _ => "Type your answer",
            };
            cx.new(|cx| TextareaState::new(window, cx).auto_grow(3, 10).placeholder(placeholder).default_value(written))
        });
        if let Some(words) = &words {
            fields.push(cx.subscribe(words, |this, words, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    this.draft.text = words.read(cx).value().to_string();
                    this.changed(cx);
                }
            }));
        }
        let mut line = |value: &str, placeholder: String, set: fn(&mut Draft, usize, String), index: usize| {
            let line =
                cx.new(|cx| InputState::new(window, cx).placeholder(placeholder).default_value(value.to_owned()));
            fields.push(cx.subscribe(&line, move |this, line, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    let written = line.read(cx).value().to_string();
                    set(&mut this.draft, index, written);
                    this.changed(cx);
                }
            }));
            line
        };
        let (mut gaps, mut reasons) = (Vec::new(), Vec::new());
        match &answer {
            Answer::Blanks { answers } => {
                gaps = answers
                    .iter()
                    .enumerate()
                    .map(|(index, value)| {
                        let blank = question.blanks.as_ref().and_then(|blanks| blanks.get(index));
                        let placeholder = blank.and_then(|blank| blank.placeholder.clone()).unwrap_or_default();
                        line(value, placeholder, |draft, index, written| draft.blanks[index] = written, index)
                    })
                    .collect();
            }
            Answer::Rows { rows } if question.require_reasons == Some(true) => {
                let label = question.reason_label.clone().unwrap_or_else(|| "Why?".to_owned());
                reasons = rows
                    .iter()
                    .enumerate()
                    .map(|(index, row)| {
                        let value = row.reason.as_deref().unwrap_or_default();
                        line(
                            value,
                            label.clone(),
                            |draft, index, written| draft.rows[index].reason = Some(written),
                            index,
                        )
                    })
                    .collect();
            }
            _ => {}
        }
        Self {
            question,
            draft,
            words,
            gaps,
            reasons,
            is_alone: false,
            is_locked: false,
            is_saved: false,
            is_checked: false,
            is_bare: false,
            is_hint_open: false,
            focus: cx.focus_handle(),
            _fields: fields,
        }
    }

    /// Draws only what the learner answers with. A sentence with gaps is still there, because they stand in it.
    pub fn bare(self) -> Self {
        Self { is_bare: true, ..self }
    }

    /// Whether the learner writes into the question itself.
    pub fn is_sentence(&self) -> bool {
        !self.gaps.is_empty() && pieces(&self.question.prompt).iter().any(|piece| matches!(piece, Piece::Gap))
    }

    pub fn question(&self) -> &Question {
        &self.question
    }

    pub(crate) fn draft(&self) -> &Draft {
        &self.draft
    }

    pub fn answer(&self) -> Answer {
        self.draft.answer(&self.question)
    }

    /// Whether the answer is complete enough to be sent.
    pub fn is_ready(&self) -> bool {
        self.draft.is_ready(&self.question)
    }

    /// Takes the keyboard. Where the learner writes, the field has it; elsewhere a letter chooses and Enter goes on.
    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        let is_written = matches!(self.draft.answer(&self.question), Answer::Text { .. });
        let field = match (&self.words, self.gaps.first()) {
            _ if self.is_locked => None,
            (Some(words), _) if is_written => Some(words.focus_handle(cx)),
            (_, gap) => gap.map(|gap| gap.focus_handle(cx)),
        };
        window.focus(field.as_ref().unwrap_or(&self.focus), cx);
    }

    pub(crate) fn has_focus(&self, window: &Window, cx: &App) -> bool {
        self.focus.contains_focused(window, cx)
    }

    /// Closes the answer, or opens it again.
    pub fn set_locked(&mut self, is_locked: bool, cx: &mut Context<Self>) {
        self.is_locked = is_locked;
        cx.notify();
    }

    pub fn is_checked(&self) -> bool {
        self.is_checked
    }

    /// Marks what is right and wrong. The question must know its key.
    pub fn set_checked(&mut self, is_checked: bool, cx: &mut Context<Self>) {
        self.is_checked = is_checked;
        cx.notify();
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        self.is_checked = false;
        cx.emit(QuestionEvent::Changed);
        cx.notify();
    }

    fn choose(&mut self, id: &str, cx: &mut Context<Self>) {
        self.draft.choose(&self.question, id);
        self.changed(cx);
    }

    fn assign(&mut self, row: usize, id: &str, cx: &mut Context<Self>) {
        self.draft.assign(&self.question, row, id);
        self.changed(cx);
    }

    fn send(&mut self, cx: &mut Context<Self>) {
        if self.is_alone && !self.is_locked && self.is_ready() {
            self.is_locked = true;
            let answer = self.answer();
            // An answer that the tutor still has to read has no verdict yet. Sending it makes a sound of its own.
            if let Some(credit) = self.question.credit(&answer) {
                keating_sound::play(keating_sound::answer(credit));
            }
            let sentence = self.question.answered(&answer);
            cx.emit(Act { node: self.question.id.clone(), deed: Deed::from(answer), sentence });
            cx.notify();
        }
    }

    /// A letter or a number chooses, Enter goes on. Whoever writes beside the choices means the letter.
    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let keystroke = &event.keystroke;
        let is_writing = self.words.as_ref().is_some_and(|words| words.focus_handle(cx).is_focused(window));
        if self.is_locked || is_writing || event.is_held || keystroke.modifiers.modified() {
            return;
        }
        if keystroke.key == "enter" {
            if self.is_ready() {
                cx.stop_propagation();
                if self.is_alone { self.send(cx) } else { cx.emit(QuestionEvent::Confirmed) }
            }
            return;
        }
        let has_choices = matches!(self.answer(), Answer::Choice { .. });
        let Some(choices) = self.question.choices.as_ref().filter(|_| has_choices) else { return };
        let index = match keystroke.key.as_bytes() {
            [letter @ b'a'..=b'z'] => letter - b'a',
            [number @ b'1'..=b'9'] => number - b'1',
            _ => return,
        };
        if let Some(choice) = choices.get(usize::from(index)) {
            cx.stop_propagation();
            let id = choice.id.clone();
            self.choose(&id, cx);
            // Otherwise Enter would choose again what had the keyboard before.
            window.focus(&self.focus, cx);
        }
    }

    fn choices(&self, choices: &[Choice], chosen: &[String], cx: &mut Context<Self>) -> AnyElement {
        let takes_several = self.question.takes_several();
        let rows = choices.iter().enumerate().map(|(index, choice)| {
            let is_chosen = chosen.contains(&choice.id);
            let is_right = is_key(&self.question, &choice.id);
            let of = cx.colours();
            let (edge, mark) = match () {
                () if self.is_checked && is_right => (of.green, Some((Glyph::Check, "Correct", of.green_deep))),
                () if self.is_checked && is_chosen => (of.red, Some((Glyph::X, "Not quite", of.red))),
                () if is_chosen => (of.green, None),
                () => (Hsla::transparent_black(), None),
            };
            let letter = char::from(b'A' + (index % 26) as u8).to_string();
            let content = [
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .size(rem(1.0))
                    .bg(of.paper_deep)
                    .mono(0.52, cx)
                    .child(letter)
                    .into_any_element(),
                div().flex_1().min_w_0().child(WithCode(choice.label.clone().into())).into_any_element(),
            ]
            .into_iter()
            .chain(mark.map(|(glyph, word, colour)| {
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(rem(0.18))
                    .mono(0.51, cx)
                    .text_color(colour)
                    .child(icon(glyph).size(13.0))
                    .child(word)
                    .into_any_element()
            }));
            let id: ElementId = ElementId::Name(format!("choice {} {}", self.question.id, choice.id).into());
            let pick = {
                let (view, choice) = (cx.weak_entity(), choice.id.clone());
                move |cx: &mut App| drop(view.update(cx, |view, cx| view.choose(&choice, cx)))
            };
            let is_open = !self.is_locked;
            if takes_several {
                row(base::Checkbox::new(id), edge, is_chosen, is_open, self.is_bare, cx)
                    .accessibility_label(bare(&choice.label))
                    .checked(is_chosen)
                    .disabled(self.is_locked)
                    .on_change(move |_, _, _, cx| pick(cx))
                    .children(content)
                    .into_any_element()
            } else {
                row(base::Radio::new(id), edge, is_chosen, is_open, self.is_bare, cx)
                    .accessibility_label(bare(&choice.label))
                    .checked(is_chosen)
                    .set_position(index + 1, choices.len())
                    .disabled(self.is_locked)
                    .on_change(move |_, _, _, cx| pick(cx))
                    .children(content)
                    .into_any_element()
            }
        });
        let rows: Vec<_> = rows.collect();
        if takes_several {
            div()
                .flex()
                .flex_col()
                .gap(rem(0.24))
                .child(hint("Choose all that fit", cx))
                .children(rows)
                .into_any_element()
        } else {
            base::RadioGroup::new(ElementId::Name(format!("choices {}", self.question.id).into()))
                .flex()
                .flex_col()
                .gap(rem(0.24))
                .children(rows)
                .into_any_element()
        }
    }

    /// The gaps inside their sentence, each a line to write on.
    fn sentence(&self, window: &Window, cx: &App) -> AnyElement {
        let mut gaps = self.gaps.iter();
        let words = pieces(&self.question.prompt).into_iter().flat_map(|piece| match piece {
            Piece::Text(text) => text
                .split_inclusive(' ')
                .map(|word| div().child(word.to_owned()).into_any_element())
                .collect::<Vec<_>>(),
            Piece::Gap => gaps.next().map(|gap| self.gap(gap, window, cx)).into_iter().collect(),
        });
        div().flex().flex_wrap().items_center().gap_y(rem(0.2)).children(words.collect::<Vec<_>>()).into_any_element()
    }

    fn gap(&self, gap: &Entity<InputState>, window: &Window, cx: &App) -> AnyElement {
        let has_keyboard = gap.read(cx).focus_handle(cx).is_focused(window);
        let of = cx.colours();
        let line = if has_keyboard { (px(2.0), of.green) } else { (px(1.0), of.ink_soft) };
        div()
            .w(rem(4.0))
            .mx(rem(0.12))
            .px(rem(0.24))
            .bg(of.paper_deep)
            .border_b(line.0)
            .border_color(line.1)
            .child(
                Input::new(gap).appearance(false).xsmall().px_0().disabled(self.is_locked).aria_label("Fill the gap"),
            )
            .into_any_element()
    }

    fn rows(&self, rows: &[Row], cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let choices = self.question.choices.clone().unwrap_or_default();
        let lines = rows.iter().enumerate().map(|(index, row)| {
            let chosen = choices.iter().find(|choice| choice.id == row.option_id);
            let label = chosen.map_or_else(|| "Choose".to_owned(), |choice| bare(&choice.label));
            let entries: Vec<Entry> = choices
                .iter()
                .map(|choice| {
                    let (view, id) = (cx.weak_entity(), choice.id.clone());
                    item(bare(&choice.label), move |_, cx| {
                        drop(view.update(cx, |view, cx| view.assign(index, &id, cx)))
                    })
                    .chosen(choice.id == row.option_id)
                    .into()
                })
                .collect();
            let key = format!("row {} {index}", self.question.id);
            let trigger = button(SharedString::from(key.clone()), label).line().small().after(Glyph::Chev);
            let picker = if self.is_locked {
                trigger.disabled(true).into_any_element()
            } else {
                menu(format!("{key} choices"), format!("What fits {}", bare(&row.item)), trigger, entries)
                    .into_any_element()
            };
            div()
                .flex()
                .flex_col()
                .gap(rem(0.2))
                .py(rem(0.3))
                .border_t_1()
                .border_color(of.line_soft)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(rem(0.34))
                        .child(div().flex_1().min_w_0().child(WithCode(row.item.clone().into())))
                        .child(picker),
                )
                .children(self.reasons.get(index).map(|reason| {
                    div().px(rem(0.43)).py(rem(0.2)).rounded(rem(0.1923)).bg(of.paper_deep).child(
                        Input::new(reason)
                            .appearance(false)
                            .xsmall()
                            .px_0()
                            .disabled(self.is_locked)
                            .aria_label("Your reason"),
                    )
                }))
        });
        div().flex().flex_col().children(lines.collect::<Vec<_>>()).into_any_element()
    }

    fn order(&self, items: &[String], cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let last = items.len().saturating_sub(1);
        let lines = items.iter().enumerate().map(|(index, thing)| {
            let step = |down: bool, glyph, word: &str, is_end: bool| {
                let id = SharedString::from(format!("{word} {} {index}", self.question.id));
                icon_button(id, glyph, format!("Move {} {word}", bare(thing)))
                    .small()
                    .disabled(self.is_locked || is_end)
                    .on_click(cx.listener(move |view, _, _, cx| {
                        view.draft.move_row(index, if down { index + 1 } else { index - 1 });
                        view.changed(cx);
                    }))
            };
            div()
                .flex()
                .items_center()
                .gap(rem(0.34))
                .py(rem(0.2))
                .border_t_1()
                .border_color(of.line_soft)
                .child(number(index + 1, cx))
                .child(div().flex_1().min_w_0().child(WithCode(thing.clone().into())))
                .child(step(false, Glyph::Chevu, "up", index == 0))
                .child(step(true, Glyph::Chev, "down", index == last))
        });
        div().flex().flex_col().children(lines.collect::<Vec<_>>()).into_any_element()
    }

    fn slider(&self, value: &str, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (min, max) = (self.question.min.unwrap_or(0.0), self.question.max.unwrap_or(100.0));
        let step = self.question.step.filter(|step| *step > 0.0).unwrap_or(1.0);
        let value = value.parse().unwrap_or(min);
        let share = if max > min { ((value - min) / (max - min)) as f32 } else { 0.0 };
        let change = |by: f64, glyph, word: &str| {
            icon_button(SharedString::from(format!("{word} {}", self.question.id)), glyph, word.to_owned())
                .bordered()
                .disabled(self.is_locked)
                .on_click(cx.listener(move |view, _, _, cx| {
                    view.draft.text = text((value + by).clamp(min, max));
                    view.changed(cx);
                }))
        };
        div()
            .flex()
            .items_center()
            .gap(rem(0.34))
            .child(change(-step, Glyph::Minus, "Less"))
            .child(
                named(
                    ElementId::Name(format!("slider {}", self.question.id).into()),
                    gpui::Role::Slider,
                    "Your answer",
                )
                .aria_numeric_value(value)
                .aria_min_numeric_value(min)
                .aria_max_numeric_value(max)
                .flex_1()
                .h(rem(0.29))
                .bg(of.paper_deep)
                .child(div().h_full().w(relative(share.clamp(0.0, 1.0))).bg(of.green_deep)),
            )
            .child(change(step, Glyph::Plus, "More"))
            .child(div().mono(0.6, cx).min_w(rem(1.6)).child(text(value)))
            .into_any_element()
    }
}

fn number(number: usize, cx: &App) -> impl IntoElement + use<> {
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(rem(1.0))
        .bg(cx.colours().paper_deep)
        .mono(0.5, cx)
        .child(number.to_string())
}

/// The dress of one choice: a line at its left says that it is chosen, right or wrong.
fn row<T: Styled + StatefulInteractiveElement + FluentBuilder>(
    row: T,
    edge: Hsla,
    is_chosen: bool,
    is_open: bool,
    is_framed: bool,
    cx: &App,
) -> T {
    let of = cx.colours();
    row.group(glyph::HOST)
        .flex()
        .w_full()
        .items_center()
        .gap(rem(0.36))
        .min_h(rem(1.55))
        .py(rem(0.24))
        .px(rem(0.35))
        .border_l(px(3.0))
        .border_color(edge)
        .ui(0.6, cx)
        .line_height(relative(1.45))
        // Without a card around the question each choice has a frame of its own.
        .when(is_framed, |this| {
            let edge = if edge.a > 0.0 { edge } else { of.line };
            this.border_t_1().border_r_1().border_b_1().border_color(edge).rounded(rem(0.1923)).bg(of.card)
        })
        .when(is_chosen, |this| this.bg(of.wash))
        .when(is_open, |this| this.cursor_pointer().hover(|style| style.bg(of.wash)))
        .focus_visible(|style| style.inner_focus_line(of.green_deep))
}

fn is_key(question: &Question, id: &str) -> bool {
    match &question.correct_answers {
        Some(right) => right.iter().any(|right| right == id),
        None => question.correct_answer.as_deref() == Some(id),
    }
}

impl Render for QuestionView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let has_sentence = self.is_sentence();
        let prompt = if has_sentence {
            let title = self.question.header.clone().unwrap_or_else(|| "Fill in the blanks".to_owned());
            div().child(title).into_any_element()
        } else {
            with_code(&self.question.prompt, spans::PROMPT, window, cx).into_any_element()
        };
        let field = |words: &Entity<TextareaState>| {
            div().px(rem(0.23)).py(rem(0.3)).rounded(rem(0.1923)).bg(of.paper_deep).child(
                Textarea::new(words).appearance(false).xsmall().disabled(self.is_locked).aria_label("Your answer"),
            )
        };
        let answer = match &self.answer() {
            Answer::Choice { option_ids, .. } => {
                let choices = self.question.choices.clone().unwrap_or_default();
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.34))
                    .child(self.choices(&choices, option_ids, cx))
                    .children(self.words.as_ref().map(field))
                    .into_any_element()
            }
            Answer::Text { answer } if self.words.is_none() => self.slider(answer, cx),
            Answer::Text { .. } => div().children(self.words.as_ref().map(field)).into_any_element(),
            Answer::Blanks { .. } if has_sentence => self.sentence(window, cx),
            Answer::Blanks { .. } => {
                let lines = self.gaps.iter().enumerate().map(|(index, gap)| {
                    div().flex().items_center().gap(rem(0.34)).child(number(index + 1, cx)).child(
                        div().flex_1().px(rem(0.43)).py(rem(0.2)).rounded(rem(0.1923)).bg(of.paper_deep).child(
                            Input::new(gap)
                                .appearance(false)
                                .xsmall()
                                .px_0()
                                .disabled(self.is_locked)
                                .aria_label(SharedString::from(format!("Blank {}", index + 1))),
                        ),
                    )
                });
                div().flex().flex_col().gap(rem(0.24)).children(lines.collect::<Vec<_>>()).into_any_element()
            }
            Answer::Rows { rows } => self.rows(rows, cx),
            Answer::Order { items } => self.order(items, cx),
        };
        let hint_text = self.question.hint.clone().map(|text| {
            let is_open = self.is_hint_open;
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.2))
                .child(
                    button(SharedString::from(format!("hint {}", self.question.id)), "Hint")
                        .ghost()
                        .small()
                        .glyph(Glyph::Bulb)
                        .after(if is_open { Glyph::Chevu } else { Glyph::Chev })
                        .on_click(cx.listener(|view, _, _, cx| {
                            view.is_hint_open = !view.is_hint_open;
                            if view.is_hint_open {
                                cx.emit(QuestionEvent::HintOpened);
                            }
                            cx.notify();
                        })),
                )
                .children(is_open.then(|| div().px(rem(0.3846)).ui(0.57, cx).text_color(of.ink_soft).child(text)))
        });
        let id = ElementId::Name(format!("question {}", self.question.id).into());
        let question = named(id, gpui::Role::Group, bare(&self.question.prompt))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::press))
            .flex()
            .flex_col()
            .gap(rem(0.48))
            .when(has_sentence || !self.is_bare, |this| {
                this.child(div().ui(0.673, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.4)).child(prompt))
            })
            .child(answer)
            .children(hint_text);
        if !self.is_alone {
            return question.into_any_element();
        }
        let done = if self.is_saved {
            hint("Answer saved.", cx).text_color(of.green_deep).into_any_element()
        } else {
            button(SharedString::from(format!("send {}", self.question.id)), "Send answer")
                .primary()
                .after(Glyph::Send)
                .disabled(self.is_locked || !self.is_ready())
                .on_click(cx.listener(|view, _, _, cx| view.send(cx)))
                .into_any_element()
        };
        frame(Glyph::Help, self.question.header.clone().unwrap_or_else(|| "Question".to_owned()))
            .child(question)
            .footer(div().flex_1())
            .footer(done)
            .into_any_element()
    }
}
