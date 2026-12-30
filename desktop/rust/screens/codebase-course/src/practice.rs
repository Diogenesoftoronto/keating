//! Practice: a round of questions over the whole repository or a part of it. An answer decides when a question comes
//! back, and the reader works that out.

use std::{collections::HashMap, rc::Rc, sync::Arc};

use gpui::{
    AnyElement, Context, Entity, FocusHandle, IntoElement, PathBuilder, Render, Role, ScrollHandle, SharedString,
    Subscription, Task, Window, canvas, div, point, prelude::*, px, relative,
};
use keating_frame::sentence;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, alarm, button, chip, choice, dress, empty, eyebrow, icon, loading_block, meter,
    named, rem, select,
};
use keating_screen_codebases::{
    Address, Go, Study, StudyEvent,
    blocks::LineOf,
    data::Trouble,
    inline::plain,
    panes::{is_wide, page},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    beside::{Beside, Lead},
    data::{AskTask, Round, RoundRow, SoFar, Start, Task as Todo},
    parts::{doors, faint, leads, remark, scroller, soft},
    step::{Around, AskedCard, Desk, Judged, Onward},
};

/// The widest that a round gets.
const WIDEST: f32 = 31.0;

/// An answer of the reader that can also say why there is none.
#[derive(Deserialize)]
#[serde(untagged)]
enum Said<T> {
    Not { failure: Trouble },
    So(T),
}

/// A round belongs to the open codebase, so looking something up elsewhere does not lose it.
struct Going {
    about: Value,
    questions: Vec<RoundRow>,
    position: usize,
    /// What each answer was worth, by its question.
    credits: HashMap<String, f64>,
    /// The question that waits. Nothing while it is fetched, and after the last one.
    card: Option<Entity<AskedCard>>,
    /// Whether anything is left to ask about the same, for when it is over.
    has_more: bool,
    _hearing: Vec<Subscription>,
}

impl Going {
    fn right(&self) -> usize {
        self.credits.values().filter(|credit| **credit >= 1.0).count()
    }
}

/// What to do again after something went wrong.
#[derive(Clone)]
enum Retry {
    LookUp,
    Begin(Value),
    Fetch,
}

pub(crate) struct PracticeView {
    study: Entity<Study>,
    go: Go,
    /// The kinds of question that were chosen, and the part of the code.
    kinds: Vec<String>,
    module: Option<String>,
    start: Option<Rc<Start>>,
    record: Option<Arc<Value>>,
    round: Option<Going>,
    /// A part that a link asked questions about, until its round has begun.
    asked_for: Option<Address>,
    code: Option<Entity<Beside>>,
    trouble: Option<(SharedString, Retry)>,
    scroll: ScrollHandle,
    keyboard: FocusHandle,
    _looking: Option<Task<()>>,
    _beginning: Option<Task<()>>,
}

impl PracticeView {
    pub(crate) fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe_in(study, window, |view, _, window, cx| view.follow(window, cx)).detach();
        cx.subscribe_in(study, window, |view, _, event: &StudyEvent, window, cx| {
            if matches!(event, StudyEvent::Moved | StudyEvent::Told) {
                if matches!(event, StudyEvent::Moved) {
                    // Its questions were about code that is another one now.
                    (view.round, view.code) = (None, None);
                }
                view.record = None;
                view.follow(window, cx);
            }
        })
        .detach();
        let mut view = Self {
            study: study.clone(),
            go: Study::goes(study),
            kinds: Vec::new(),
            module: None,
            start: None,
            record: None,
            round: None,
            asked_for: None,
            code: None,
            trouble: None,
            scroll: ScrollHandle::new(),
            keyboard: cx.focus_handle(),
            _looking: None,
            _beginning: None,
        };
        view.follow(window, cx);
        view
    }

    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let here = self.study.read(cx).here().clone();
        match &here {
            Address::View(path) if path == crate::PRACTICE.path => {
                self.asked_for = None;
                // Another view chose the questions.
                if let Some(about) = self.study.update(cx, |study, _| study.take_round()) {
                    self.begin(about, window, cx);
                }
            }
            Address::Practise(path) => {
                if self.asked_for.as_ref() != Some(&here) {
                    self.asked_for = Some(here.clone());
                    self.begin(json!({ "path": path }), window, cx);
                }
            }
            _ => {
                self.asked_for = None;
                return;
            }
        }
        self.show_code(window, cx);
        self.tell(cx);
        let record = self.study.read(cx).record().clone();
        if !self.record.as_ref().is_some_and(|known| Arc::ptr_eq(known, &record)) {
            self.record = Some(record);
            self.look_up(cx);
        }
        cx.notify();
    }

    fn show_code(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let detour = self.study.read(cx).detour().cloned();
        match (detour, &self.code) {
            (None, _) => self.code = None,
            (Some(spot), Some(code)) => code.update(cx, |code, cx| code.show(&spot, Lead::Close, window, cx)),
            (Some(spot), None) => {
                self.code = Some(cx.new(|cx| Beside::new(&self.study, spot, Lead::Close, window, cx)));
            }
        }
    }

    /// Tells the tutor which question waits for an answer.
    fn tell(&self, cx: &mut Context<Self>) {
        let waiting = self.round.as_ref().and_then(|round| {
            let question = round.questions.get(round.position)?;
            (!round.credits.contains_key(&question.id)).then(|| (question.id.clone(), question.prompt.clone()))
        });
        self.study.update(cx, |study, _| match waiting {
            Some((id, prompt)) => {
                study.see(json!({ "view": "practice", "question": prompt }));
                study.help().ask(&id);
            }
            None => study.see(json!({ "view": "practice" })),
        });
    }

    fn chosen(&self) -> Value {
        let mut about = json!({ "kinds": self.kinds });
        if let Some(module) = &self.module {
            about["module"] = module.as_str().into();
        }
        about
    }

    /// What can be asked, and what was answered so far.
    fn look_up(&mut self, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let mut params = self.chosen();
        params["progress"] = Value::clone(study.record());
        let asking = study.ask::<Said<Start>>("code.practice", params, cx);
        self._looking = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |view, cx| {
                match answer {
                    Ok(Said::So(start)) => {
                        view.start = Some(Rc::new(start));
                        if matches!(view.trouble, Some((_, Retry::LookUp))) {
                            view.trouble = None;
                        }
                    }
                    Ok(Said::Not { failure }) => {
                        let says = format!("{}. {}", failure.title, failure.message);
                        view.trouble = Some((says.into(), Retry::LookUp));
                    }
                    Err(failure) => {
                        let says = sentence(failure, "The questions could not be made. Try it again.");
                        view.trouble = Some((says, Retry::LookUp));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        self.look_up(cx);
        cx.notify();
    }

    /// Asks for the questions of a round about something, and puts the first one.
    fn begin(&mut self, about: Value, window: &mut Window, cx: &mut Context<Self>) {
        self.trouble = None;
        let study = self.study.read(cx);
        let params = json!({ "about": about, "progress": &**study.record() });
        let asking = study.ask::<Said<Round>>("code.round", params, cx);
        self._beginning = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |view, window, cx| {
                match answer {
                    Ok(Said::So(Round { questions })) => {
                        view.round = Some(Going {
                            about,
                            questions,
                            position: 0,
                            credits: HashMap::new(),
                            card: None,
                            has_more: false,
                            _hearing: Vec::new(),
                        });
                        view.study.update(cx, |study, cx| study.close_detour(cx));
                        view.put(window, cx);
                    }
                    Ok(Said::Not { failure }) => {
                        let says = format!("{}. {}", failure.title, failure.message);
                        view.trouble = Some((says.into(), Retry::Begin(about)));
                    }
                    Err(failure) => {
                        let says = sentence(failure, "The round could not be begun. Try it again.");
                        view.trouble = Some((says, Retry::Begin(about)));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// Puts the question at which the round stands, or says how it went.
    fn put(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.trouble = None;
        self.scroll.set_offset(point(px(0.0), px(0.0)));
        let Some(round) = &mut self.round else { return };
        (round.card, round._hearing) = (None, Vec::new());
        let Some(question) = round.questions.get(round.position) else {
            window.focus(&self.keyboard, cx);
            self.look_for_more(cx);
            self.tell(cx);
            return cx.notify();
        };
        let is_last = round.position + 1 == round.questions.len();
        let study = self.study.read(cx);
        let params = json!({ "id": question.id, "progress": &**study.record() });
        let asking = study.ask::<Said<AskTask>>("code.question", params, cx);
        self._beginning = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |view, window, cx| {
                match answer {
                    Ok(Said::So(AskTask::Question(task))) => {
                        let next = if is_last { "See how it went" } else { "Next question" };
                        let around = Around { next: next.into(), rested: None, before: None, is_done: false };
                        let study = view.study.clone();
                        let card = cx
                            .new(|cx| AskedCard::new(&study, Desk::Practice, Todo::Question(task), around, window, cx));
                        let hearing = vec![
                            cx.subscribe_in(&card, window, |view, _, _: &Onward, window, cx| view.next(window, cx)),
                            cx.subscribe(&card, |view, _, Judged(credit): &Judged, cx| view.judged(*credit, cx)),
                        ];
                        if !card.update(cx, |card, cx| card.focus(window, cx)) {
                            window.focus(&view.keyboard, cx);
                        }
                        if let Some(round) = &mut view.round {
                            (round.card, round._hearing) = (Some(card), hearing);
                        }
                        view.tell(cx);
                    }
                    Ok(Said::Not { failure }) => {
                        let says = format!("{}. {}", failure.title, failure.message);
                        view.trouble = Some((says.into(), Retry::Fetch));
                    }
                    Err(failure) => {
                        let says = sentence(failure, "This question could not be put. Try it again.");
                        view.trouble = Some((says, Retry::Fetch));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn judged(&mut self, credit: f64, cx: &mut Context<Self>) {
        if let Some(round) = &mut self.round
            && let Some(question) = round.questions.get(round.position)
        {
            round.credits.insert(question.id.clone(), credit);
        }
        self.tell(cx);
        cx.notify();
    }

    fn next(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(round) = &mut self.round {
            round.position += 1;
        }
        self.study.update(cx, |study, cx| study.close_detour(cx));
        self.put(window, cx);
    }

    /// Whether another round about the same would hold anything.
    fn look_for_more(&mut self, cx: &mut Context<Self>) {
        let Some(round) = &self.round else { return };
        let study = self.study.read(cx);
        let params = json!({ "about": round.about, "progress": &**study.record() });
        let asking = study.ask::<Said<Round>>("code.round", params, cx);
        self._beginning = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |view, cx| {
                if let (Some(round), Ok(Said::So(more))) = (&mut view.round, answer) {
                    round.has_more = !more.questions.is_empty();
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn leave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        (self.round, self.trouble, self._beginning) = (None, None, None);
        self.scroll.set_offset(point(px(0.0), px(0.0)));
        window.focus(&self.keyboard, cx);
        self.study.update(cx, |study, cx| {
            study.close_detour(cx);
            // Otherwise the same link would find the learner there already, and ask nothing.
            study.settle_at(Address::View(crate::PRACTICE.path.to_owned()), cx);
        });
        self.tell(cx);
        self.look_up(cx);
        cx.notify();
    }

    /* What is seen */

    fn head(&self, over: &'static str, name: String, says: impl IntoElement, cx: &Context<Self>) -> impl IntoElement {
        let look = cx.look();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(eyebrow(over, cx))
            .child(
                named("title", Role::Heading, name.clone())
                    .aria_level(2)
                    .font_family(look.fonts.margin.clone())
                    .text_size(rem(1.3462))
                    .line_height(relative(1.18))
                    .child(name),
            )
            .child(says)
    }

    fn before(&self, start: &Start, cx: &mut Context<Self>) -> AnyElement {
        if let Some(none) = &start.none {
            return empty("No questions here").glyph(Glyph::Quiz).sentence(none.clone()).into_any_element();
        }
        let of = cx.colours();
        let settled = "Every question is settled by lines in the repository, and you see them once you have answered.";
        let says = match start.has_read {
            true => soft(&format!("{settled} Rounds start with what you have read."), 0.673, cx).into_any_element(),
            false => div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.24))
                .child(soft(settled, 0.673, cx))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_baseline()
                        .gap_x(rem(0.2))
                        .ui(0.673, cx)
                        .line_height(relative(1.5))
                        .text_color(of.ink_soft)
                        .child("They are easier after a lesson or two of")
                        .child(leads("to-course", "the course", "view:course", &self.go, cx)),
                )
                .into_any_element(),
        };
        let chosen: Vec<_> = start.kinds.iter().filter(|kind| self.kinds.contains(&kind.kind)).collect();
        let mix = match chosen.as_slice() {
            [] => "A mix of all of them.".to_owned(),
            [one] => format!("{}.", one.does),
            _ => "A mix of what you chose.".to_owned(),
        };
        let chips = start.kinds.iter().map(|kind| {
            let path = kind.kind.clone();
            let change = cx.listener(move |view: &mut Self, is_on: &bool, _, cx| {
                view.kinds.retain(|one| *one != path);
                if *is_on {
                    view.kinds.push(path.clone());
                }
                view.choose(cx);
            });
            chip(SharedString::from(format!("kind {}", kind.kind)), kind.name.clone())
                .count(kind.count)
                .chosen(self.kinds.contains(&kind.kind))
                .on_change(move |is_on, window, cx| change(&is_on, window, cx))
        });
        let chips: Vec<_> = chips.collect();
        let small = |words: &'static str| {
            div().mono(0.5048, cx).font_weight(dress::SEMIBOLD).text_color(of.ink_soft).child(words)
        };
        let kinds = named("kinds", Role::Group, "Kinds of question")
            .flex()
            .flex_col()
            .gap(rem(0.29))
            .child(small("Kinds of question"))
            .child(div().flex().flex_wrap().gap(rem(0.29)).children(chips))
            .child(remark("kinds-chosen", &mix, cx));
        let module = (!start.modules.is_empty()).then(|| {
            let change = cx.listener(|view: &mut Self, path: &Option<String>, _, cx| {
                view.module = path.clone();
                view.choose(cx);
            });
            let choices = std::iter::once(choice(None, "Anywhere"))
                .chain(start.modules.iter().map(|one| choice(Some(one.path.clone()), one.name.clone())));
            div().flex().items_center().gap(rem(0.48)).child(small("Part of the code")).child(select(
                "module",
                "Part of the code",
                choices.collect::<Vec<_>>(),
                self.module.clone(),
                move |path, window, cx| change(&path, window, cx),
            ))
        });
        let ways = doors()
            .child(
                button("start", start.label.clone())
                    .primary()
                    .glyph(Glyph::Play)
                    .disabled(start.is_empty)
                    .on_click(cx.listener(|view, _, window, cx| view.begin(view.chosen(), window, cx))),
            )
            .child(remark("questions-left", &start.note, cx));
        div()
            .flex()
            .flex_col()
            .gap(rem(1.1))
            .child(self.head("Practice", "What do you know about this code?".into(), says, cx))
            .child(kinds)
            .children(module)
            .child(ways)
            .children((!start.so_far.is_empty()).then(|| self.so_far(&start.so_far, cx)))
            .into_any_element()
    }

    /// What the learner has been asked and got right, by kind of question.
    fn so_far(&self, rows: &[SoFar], cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let columns = |name: AnyElement, right: AnyElement, bar: AnyElement, due: AnyElement| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.48))
                .py(rem(0.24))
                .child(div().w(relative(0.27)).flex_none().child(name))
                .child(div().w(relative(0.2)).flex_none().child(right))
                .child(div().flex_1().child(bar))
                .child(div().w(relative(0.14)).flex_none().child(due))
        };
        let word = |word: &str| div().child(word.to_owned()).into_any_element();
        let head = columns(word("Kind"), word("Right, latest answer"), word(""), word("Due again"))
            .mono(0.4808, cx)
            .line_height(relative(1.4))
            .text_color(of.ink_faint);
        let rows = rows.iter().enumerate().map(|(index, row)| {
            let says = format!("{}: {} of {} right", row.name, row.right, row.answered);
            let bar = meter(says.clone(), row.right as f32, row.answered as f32, of.green_deep, cx);
            let due = if row.due > 0 { row.due.to_string() } else { "—".to_owned() };
            named(("so-far", index), Role::Row, format!("{says}, {} due again", row.due)).child(
                columns(
                    word(&row.name),
                    word(&format!("{} of {}", row.right, row.answered)),
                    bar.into_any_element(),
                    word(&due),
                )
                .border_t_1()
                .border_color(of.line_soft)
                .ui(0.601, cx)
                .line_height(relative(1.45)),
            )
        });
        let rows: Vec<_> = rows.collect();
        let says = "This counts answers. It cannot tell whether you will remember them, which is why right answers \
                    come back later.";
        named("record", Role::Section, "What you have shown so far")
            .flex()
            .flex_col()
            .gap(rem(0.38))
            .pt(rem(0.8))
            .border_t_1()
            .border_color(of.line_soft)
            .child(
                keating_kit::heading(3, "So far", cx)
                    .ui(0.673, cx)
                    .font_weight(dress::SEMIBOLD)
                    .line_height(relative(1.4)),
            )
            .child(div().child(head).children(rows))
            .child(faint(says, cx))
    }

    fn pips(&self, round: &Going, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let pip = |(index, question): (usize, &RoundRow)| {
            let credit = round.credits.get(&question.id).copied();
            let is_now = index == round.position;
            let square = div().relative().flex_none().size(rem(0.53)).border(px(if is_now { 2.0 } else { 1.0 }));
            let edge = |colour| if is_now { of.ink } else { colour };
            match credit {
                None => square.border_color(edge(of.ink_faint)),
                Some(credit) if credit >= 1.0 => square.border_color(edge(of.green_deep)).bg(of.green_deep),
                Some(_) => square.border_color(edge(of.red)).child(
                    canvas(
                        |_, _, _| (),
                        move |bounds, (), window, _| {
                            let mut line = PathBuilder::stroke(px(1.5));
                            line.move_to(point(bounds.left(), bounds.bottom()));
                            line.line_to(point(bounds.right(), bounds.top()));
                            if let Ok(line) = line.build() {
                                window.paint_path(line, of.red);
                            }
                        },
                    )
                    .size_full(),
                ),
            }
        };
        named("pips", Role::Image, format!("{} answered, {} right", round.credits.len(), round.right()))
            .flex()
            .flex_wrap()
            .gap(rem(0.19))
            .children(round.questions.iter().enumerate().map(pip))
    }

    fn during(&self, round: &Going, question: &RoundRow, cx: &mut Context<Self>) -> AnyElement {
        let place = format!("Question {} of {} · {}", round.position + 1, round.questions.len(), question.kind);
        let head = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.6))
            .child(eyebrow(place, cx).text_color(cx.colours().ink_soft))
            .child(self.pips(round, cx))
            .child(div().flex_1())
            .child(
                button("end-round", "End round")
                    .small()
                    .ghost()
                    .on_click(cx.listener(|view, _, window, cx| view.leave(window, cx))),
            );
        let card = match &round.card {
            Some(card) => card.clone().into_any_element(),
            None if self.trouble.is_some() => div().into_any_element(),
            None => loading_block("Putting the question", cx).into_any_element(),
        };
        div().flex().flex_col().gap(rem(1.1)).child(head).child(card).into_any_element()
    }

    fn after(&self, round: &Going, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (right, total) = (round.right(), round.questions.len());
        let says = match right == total {
            true => "All of them. They come back in a few days, when recalling them is worth more.",
            false => "The ones you missed come back soon. Open their lines while the question is fresh.",
        };
        let rows = round.questions.iter().enumerate().map(|(index, question)| {
            let is_right = round.credits.get(&question.id).is_some_and(|credit| *credit >= 1.0);
            let (glyph, colour, word) = match is_right {
                true => (Glyph::Check, of.green_deep, "Right"),
                false => (Glyph::X, of.red, "Missed"),
            };
            let line = question.line.as_ref().zip(question.go.as_ref()).map(|(line, address)| {
                div().flex().child(
                    leads(format!("settles {index}"), &format!("`{line}`"), address, &self.go, cx).ui(0.5529, cx),
                )
            });
            named(("result", index), Role::ListItem, format!("{word}: {}", plain(&question.md)))
                .flex()
                .gap(rem(0.43))
                .py(rem(0.43))
                .border_t_1()
                .border_color(of.line_soft)
                .child(div().flex_none().pt(rem(0.17)).text_color(colour).child(icon(glyph).size(14.0)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(div().ui(0.673, cx).line_height(relative(1.5)).child(LineOf(question.md.clone())))
                        .children(line),
                )
        });
        let rows: Vec<_> = rows.collect();
        let about = round.about.clone();
        let again = round.has_more.then(|| {
            button("another", "Another round")
                .primary()
                .glyph(Glyph::Play)
                .on_click(cx.listener(move |view, _, window, cx| view.begin(about.clone(), window, cx)))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(1.1))
            .child(self.head("Round finished", format!("{right} of {total} right"), soft(says, 0.673, cx), cx))
            .child(named("results", Role::List, "The questions of this round").children(rows))
            .child(doors().children(again).child(self.other(cx)))
            .into_any_element()
    }

    fn other(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        button("something-else", "Choose something else")
            .on_click(cx.listener(|view, _, window, cx| view.leave(window, cx)))
    }

    fn main(&self, cx: &mut Context<Self>) -> AnyElement {
        let trouble = self.trouble.clone().map(|(says, retry)| {
            let again = cx.listener(move |view: &mut Self, _: &gpui::ClickEvent, window, cx| match &retry {
                Retry::LookUp => {
                    view.trouble = None;
                    view.look_up(cx);
                    cx.notify();
                }
                Retry::Begin(about) => view.begin(about.clone(), window, cx),
                Retry::Fetch => view.put(window, cx),
            });
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.43))
                .child(alarm(says, cx))
                .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(again))
        });
        let (name, body) = match (&self.round, &self.start) {
            (Some(round), _) if round.questions.is_empty() => (
                "Practice",
                empty("Nothing to ask here")
                    .glyph(Glyph::Quiz)
                    .sentence("There are no questions about that in this version of the code.")
                    .child(self.other(cx))
                    .into_any_element(),
            ),
            (Some(round), _) => match round.questions.get(round.position) {
                Some(question) => ("The question", self.during(round, question, cx)),
                None => ("How the round went", self.after(round, cx)),
            },
            (None, Some(start)) => ("Practice", self.before(start, cx)),
            (None, None) if trouble.is_some() => ("Practice", div().into_any_element()),
            (None, None) => ("Practice", loading_block("Making questions from this code", cx).into_any_element()),
        };
        let sheet = named("page", Role::Article, name)
            .track_focus(&self.keyboard)
            .w_full()
            .max_w(rem(WIDEST))
            .px(rem(1.0))
            .pt(rem(1.35))
            .pb(rem(3.0))
            .flex()
            .flex_col()
            .gap(rem(1.1))
            .child(body)
            .children(trouble);
        scroller("practice-page", &self.scroll)
            .bg(cx.colours().paper)
            .child(div().flex().justify_center().w_full().child(sheet))
            .into_any_element()
    }
}

impl Render for PracticeView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let has_room = !(self.study.read(cx).is_asking() && is_wide(window));
        page("Practice", self.main(cx)).margin(self.code.clone().filter(|_| has_room)).even()
    }
}
