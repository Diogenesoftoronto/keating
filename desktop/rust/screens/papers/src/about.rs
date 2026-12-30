//! What a paper is, who made it and why, and a guess at what it found.

use gpui::{
    Context, Div, Entity, IntoElement, Render, Role, SharedString, Window,
    component::input::{InputEvent, TextareaState},
    div,
    prelude::*,
    px, relative,
};
use keating_activities::{QuestionEvent, QuestionView};
use keating_contracts::{
    paper::{Kind, Mark},
    question::Question,
};
use keating_frame::{Place, go, now};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress::SEMIBOLD, eyebrow, named, note, question, rem, warning, words,
};

use crate::{
    desk::{Desk, Target, View, Wish},
    parts::{Reading as _, cited, link, passages, plural, web_link, writing},
};

/// The screen that opens a paper's code.
const CODEBASES: &str = "codebases";
/// Of a long caption the beginning says what it shows.
const CAPTION: usize = 160;

pub(crate) struct About {
    desk: Entity<Desk>,
    /// The question to guess at, when there is one.
    guess: Option<Entity<QuestionView>>,
    words: Entity<TextareaState>,
    /// The part of the abstract that gives away the result.
    shows_rest: bool,
}

impl About {
    pub(crate) fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let asked = desk.read(cx).questions().iter().find(|question| question.kind == Kind::Predict).cloned();
        let guess = asked.and_then(|asked| Question::read(&asked.question)).map(|asked| {
            let view = cx.new(|cx| QuestionView::new(asked, None, window, cx));
            cx.subscribe(&view, |about, _, event: &QuestionEvent, cx| match event {
                QuestionEvent::Confirmed => about.keep_guess(cx),
                _ => cx.notify(),
            })
            .detach();
            view
        });
        let words = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 8));
        cx.subscribe(&words, |_, _, _: &InputEvent, cx| cx.notify()).detach();
        Self { desk, guess, words, shows_rest: false }
    }

    fn can_keep(&self, cx: &gpui::App) -> bool {
        match &self.guess {
            Some(guess) => guess.read(cx).is_ready(),
            None => !self.words.read(cx).value().trim().is_empty(),
        }
    }

    fn keep_guess(&mut self, cx: &mut Context<Self>) {
        if !self.can_keep(cx) {
            return;
        }
        let now = now();
        let asked = self.guess.as_ref().map(|guess| {
            let guess = guess.read(cx);
            let answer = guess.answer();
            (guess.question().in_words(&answer), guess.question().credit(&answer).unwrap_or(0.0))
        });
        let written = self.words.read(cx).value().trim().to_owned();
        self.desk.update(cx, |desk, cx| {
            let predicts = desk.questions().iter().find(|question| question.kind == Kind::Predict).cloned();
            desk.change(
                |progress| match (asked, predicts) {
                    (Some((words, credit)), Some(question)) => {
                        progress.add_answer(&question, credit, false, now);
                        progress.set_expected(Some(&words), now);
                    }
                    _ => progress.set_expected(Some(&written), now),
                },
                cx,
            );
        });
    }

    fn guessing(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        if self.desk.read(cx).progress().expected().is_some() {
            return expectation(&self.desk, true, cx).into_any_element();
        }
        let asks = match &self.guess {
            Some(guess) => div().child(guess.clone()),
            None => {
                let label = "What do you think they found, and why?";
                div().flex().flex_col().gap(rem(0.6)).child(question(label, cx).text_size(rem(0.8173))).child(writing(
                    "Your guess",
                    &self.words,
                    window,
                    cx,
                ))
            }
        };
        frame("Before you read", cx)
            .child(asks)
            .child(
                row()
                    .child(
                        button("keep-guess", "Keep my guess")
                            .primary()
                            .disabled(!self.can_keep(cx))
                            .on_click(cx.listener(|about, _, _, cx| about.keep_guess(cx))),
                    )
                    .child(faint("Nobody marks it. Having guessed, you read for the answer.", cx)),
            )
            .into_any_element()
    }

    fn main(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let desk = self.desk.read(cx);
        let (paper, progress) = (desk.paper.clone(), desk.progress());
        let stopped = progress.place();
        let has_started = progress.has_begun() || stopped.as_ref().is_some_and(|place| place.page > 1);
        let section = stopped.filter(|_| has_started).and_then(|place| paper.section_of(&place));
        let read = match section {
            Some(section) => format!("Read on in {}", paper.sections[section].name),
            None => "Read it".to_owned(),
        };
        let marks: Vec<_> = paper.sections.iter().map(|section| progress.mark(&section.id)).collect();
        let lead = paper.entry.as_ref().map_or(&paper.opening, |entry| &entry.summary).clone();
        let is_abstract_left = paper.entry.is_none() && !paper.rest.is_empty();
        let rest = is_abstract_left.then(|| {
            let label = if paper.opening.is_empty() {
                "The abstract, with what they found"
            } else {
                "The rest of the abstract, with what they found"
            };
            let shows = self.shows_rest;
            let open =
                button("rest", label).ghost().small().after(if shows { Glyph::Chevu } else { Glyph::Chev }).on_click(
                    cx.listener(|about, _, _, cx| {
                        about.shows_rest = !about.shows_rest;
                        cx.notify();
                    }),
                );
            let text = shows.then(|| words(paper.rest.clone()).reading(0.7212, 1.6, cx));
            div().flex().flex_col().items_start().gap(rem(0.4)).child(open).children(text)
        });
        let to_read = {
            let desk = self.desk.clone();
            move |cx: &mut gpui::App| {
                desk.update(cx, |_, cx| {
                    cx.emit(if has_started { Wish::Show(View::Read) } else { Wish::Section(0) });
                });
            }
        };
        let makers = paper.outline.as_ref().and_then(|outline| outline.about.clone()).map(|makers| {
            part("Who made it, and why", cx)
                .child(words(makers.who).reading(0.7212, 1.6, cx))
                .child(words(makers.why).reading(0.7212, 1.6, cx))
        });
        let contents = (paper.sections.len() > 1).then(|| {
            let rows = paper.sections.iter().zip(marks).enumerate().map(|(at, (section, mark))| {
                let state = if mark == Mark::Unstarted { String::new() } else { format!(" · {}", mark.words().1) };
                let place = format!("p. {}{state}", section.page);
                let desk = self.desk.clone();
                let open = move |_: &mut Window, cx: &mut gpui::App| {
                    desk.update(cx, |_, cx| cx.emit(Wish::Section(at)));
                };
                entry(format!("section {at}"), section.name.clone(), place, section.back, open, cx)
                    .children(section.says.clone().map(|says| said(says, cx)))
            });
            part("What is in it", cx).child(div().flex().flex_col().children(rows.collect::<Vec<_>>()))
        });
        let drawn = paper.outline.as_ref().map(|outline| outline.figures.clone()).unwrap_or_default();
        let figures: Vec<(SharedString, usize, Option<usize>, SharedString)> = if drawn.is_empty() {
            let short = |caption: &SharedString| match caption.char_indices().nth(CAPTION) {
                Some((end, _)) => format!("{}…", caption[..end].trim_end()).into(),
                None => caption.clone(),
            };
            let row = |figure: &crate::paper::Figure| {
                (figure.label.clone(), figure.page, Some(figure.block), short(&figure.caption))
            };
            paper.figures.iter().map(row).collect()
        } else {
            let block = |label: &SharedString| {
                paper.figures.iter().find(|figure| figure.label == *label).map(|figure| figure.block)
            };
            drawn
                .into_iter()
                .map(|figure| {
                    let block = block(&figure.label);
                    (figure.label, figure.page, block, figure.says.unwrap_or_default())
                })
                .collect()
        };
        let figures = (!figures.is_empty()).then(|| {
            let rows = figures.into_iter().enumerate().map(|(at, (label, page, block, says))| {
                let desk = self.desk.clone();
                let open = move |_: &mut Window, cx: &mut gpui::App| {
                    let target = Target { page, block, quote: None };
                    desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target, returns: false }));
                };
                entry(format!("figure {at}"), label, format!("p. {page}"), false, open, cx)
                    .children((!says.is_empty()).then(|| said(says, cx)))
            });
            part("Figures and tables", cx).child(div().flex().flex_col().children(rows.collect::<Vec<_>>()))
        });
        let doubt =
            "The file you chose does not have this title on its first pages. Check that it is the paper you meant.";
        let scan = "This file holds pictures of its pages and no text. You can read it here, but Keating cannot quote from it or ask about it.";
        div()
            .flex()
            .flex_col()
            .gap(rem(1.3))
            .min_w_0()
            .children(paper.doubtful.then(|| warning(doubt, cx)))
            .children(paper.scanned.then(|| note(scan, cx)))
            .children((!lead.is_empty()).then(|| words(lead).reading(0.8173, 1.6, cx)))
            .children(rest)
            .child(
                row()
                    .child(button("read", read).primary().glyph(Glyph::Book).on_click(move |_, _, cx| to_read(cx)))
                    .child(faint(
                        format!("{}, about {} minutes", plural(paper.pages.len(), "page"), paper.minutes),
                        cx,
                    )),
            )
            .child(self.guessing(window, cx))
            .children(makers)
            .children(contents)
            .children(figures)
            .text_color(of.ink)
    }

    fn facts(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let paper = self.desk.read(cx).paper.clone();
        let small = |title: &'static str| {
            div().flex().flex_col().items_start().gap(rem(0.35)).child(
                words(title)
                    .role(Role::Heading)
                    .aria_level(3)
                    .mono(0.5288, cx)
                    .font_weight(SEMIBOLD)
                    .text_color(of.ink_soft),
            )
        };
        let list = |title, lines: &[SharedString]| {
            (!lines.is_empty()).then(|| {
                small(title).children(lines.iter().map(|line| {
                    div()
                        .flex()
                        .w_full()
                        .gap(rem(0.35))
                        .child(div().flex_none().text_color(of.ink_faint).child("–"))
                        .child(words(line.clone()).flex_1().min_w_0())
                }))
            })
        };
        let (before, after) = match &paper.entry {
            Some(entry) => (list("Know first", &entry.before), list("Afterwards you can explain", &entry.after)),
            None => (None, None),
        };
        let terms = paper.outline.as_ref().map(|outline| outline.terms.clone()).unwrap_or_default();
        let terms = (!terms.is_empty()).then(|| {
            small("Words it uses").children(terms.into_iter().enumerate().map(|(at, term)| {
                let desk = self.desk.clone();
                let target = Target { page: term.page, block: None, quote: Some(term.term.to_string()) };
                let show = link(("term", at), format!("p. {}", term.page), move |_, cx| {
                    let target = target.clone();
                    desk.update(cx, |_, cx| cx.emit(Wish::GoTo { target, returns: false }));
                })
                .name(format!("{}, on page {}", term.term, term.page));
                div()
                    .flex()
                    .flex_col()
                    .w_full()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(rem(0.3))
                            .child(words(term.term).font_weight(SEMIBOLD))
                            .child(div().text_size(rem(0.5288)).child(show)),
                    )
                    .child(words(term.meaning).text_color(of.ink_soft))
            }))
        });
        let checked = paper.entry.as_ref().and_then(|entry| entry.licence.checked.clone());
        let checked = checked.map(|day| format!(" Checked on {day}.")).unwrap_or_default();
        let licence = match &paper.licence {
            Some(licence) => div()
                .flex()
                .flex_col()
                .items_start()
                .child(web_link("licence", licence.name.clone(), licence.url.clone()))
                .child(words(format!("{}{checked}", licence.means))),
            None => div().child(words("Its licence is not known here. Keating keeps this copy on your computer only.")),
        };
        let code = paper.code.iter().enumerate().map(|(at, code)| {
            let url = code.url.clone();
            let open = link(("code", at), code.name.clone(), move |window, cx| {
                go(Place::new(CODEBASES, url.clone()), window, cx);
            });
            div().flex().flex_wrap().gap(rem(0.2)).child("Its code:").child(open)
        });
        let itself = small("The paper itself")
            .children(paper.page.clone().map(|page| web_link("source", "Its page at the source", page)))
            .child(licence)
            .children(code);
        let prepared = paper.entry.as_ref().filter(|_| paper.prepared);
        let who = prepared.map(|entry| small("Who wrote this page").child(words(entry.card.say_who("page")).w_full()));
        let is_plain = prepared.is_none() && !paper.scanned;
        named("facts", Role::Complementary, "Facts about this paper")
            .flex()
            .flex_col()
            .gap(rem(1.2))
            .ui(0.625, cx)
            .children(before)
            .children(after)
            .children(terms)
            .child(itself)
            .children(who)
            .children(
                is_plain
                    .then(|| faint("Nobody has prepared this paper, so its questions come from how it is built.", cx)),
            )
    }
}

/// What the learner expected, beside what the paper found. `is_early` while they have not read that far.
pub(crate) fn expectation(desk: &Entity<Desk>, is_early: bool, cx: &gpui::App) -> Div {
    let state = desk.read(cx);
    let (paper, progress) = (&state.paper, state.progress());
    let Some((expected, was_seen)) = progress.expected() else { return div() };
    let guess = state.questions().iter().find(|question| question.kind == Kind::Predict);
    let framed = frame("What you expected", cx).child(cited(expected.to_owned(), cx));
    let Some(guess) = guess else {
        return framed.child(if is_early {
            faint("Kept. You can hold it against the paper once you have read it.", cx)
        } else {
            words("Was that what they found? Say below what they did find, and what surprised you.")
        });
    };
    let section = paper.guess_section.and_then(|at| Some((at, paper.sections.get(at)?)));
    let has_read = section.is_some_and(|(_, section)| progress.has_read(&section.id)) && !is_early;
    if was_seen || has_read {
        let is_right = progress.answer(&guess.id).is_some_and(|answer| answer.credit >= 1.0);
        let verdict = if is_right { "That is what they found." } else { "They found something else." };
        let why = guess.question["explanation"].as_str().unwrap_or_default().to_owned();
        return framed.child(words(verdict).font_weight(SEMIBOLD)).child(words(why)).child(passages(
            desk,
            &guess.passages,
            None,
            cx,
        ));
    }
    let to = section.map_or(0, |(at, _)| at);
    let (reading, seeing) = (desk.clone(), desk.clone());
    let place = section
        .zip(guess.passages.first())
        .map(|((_, section), proof)| faint(format!("It is in {}, p. {}.", section.name, proof.page), cx));
    framed.child(
        row()
            .child(
                button("find-out", "Read to find out")
                    .primary()
                    .small()
                    .on_click(move |_, _, cx| reading.update(cx, |_, cx| cx.emit(Wish::Section(to)))),
            )
            .child(button("see-now", "Show the answer now").ghost().small().on_click(move |_, _, cx| {
                seeing.update(cx, |desk, cx| desk.change(|progress| progress.compare_expected(), cx));
            }))
            .children(place),
    )
}

pub(crate) fn row() -> Div {
    div().flex().flex_wrap().items_center().gap(rem(0.3846))
}

pub(crate) fn faint(remark: impl Into<SharedString>, cx: &gpui::App) -> keating_kit::Named {
    words(remark).ui(0.5769, cx).text_color(cx.colours().ink_faint)
}

/// A part of a page under its title.
pub(crate) fn part(title: &'static str, cx: &gpui::App) -> Div {
    div().flex().flex_col().gap(rem(0.45)).child(
        words(title).role(Role::Heading).aria_level(3).ui(0.7692, cx).font_weight(SEMIBOLD).line_height(relative(1.35)),
    )
}

/// The same in a box, for something to do.
fn frame(title: &'static str, cx: &gpui::App) -> Div {
    let of = cx.colours();
    part(title, cx)
        .gap(rem(0.6))
        .px(rem(0.8))
        .pt(rem(0.7))
        .pb(rem(0.8))
        .border_1()
        .border_color(of.line)
        .rounded(rem(0.24))
        .bg(of.card)
}

fn said(says: SharedString, cx: &gpui::App) -> impl IntoElement {
    words(says).reading(0.673, 1.5, cx).text_color(cx.colours().ink_soft)
}

/// A line of the contents, that leads to its place.
fn entry(
    id: String,
    title: SharedString,
    place: String,
    is_faint: bool,
    open: impl Fn(&mut Window, &mut gpui::App) + 'static,
    cx: &gpui::App,
) -> Div {
    let of = cx.colours();
    div().flex().flex_col().py(rem(0.34)).border_t(px(1.0)).border_color(of.line_soft).child(
        gpui::base::Button::new(SharedString::from(id))
            .accessibility_label(format!("{title}, {place}"))
            .role(Role::Link)
            .w_full()
            .items_baseline()
            .justify_between()
            .gap(rem(0.8))
            .text_color(if is_faint { of.ink_soft } else { of.ink })
            .cursor_pointer()
            .hover(|style| style.text_color(of.green_deep))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(move |_, window, cx| open(window, cx))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .when(!is_faint, |this| this.font_weight(SEMIBOLD))
                    .line_height(relative(1.5))
                    .child(title),
            )
            .child(div().flex_none().mono(0.5288, cx).text_color(of.ink_faint).child(place)),
    )
}

impl Render for About {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let paper = self.desk.read(cx).paper.clone();
        let kind = match &paper.entry {
            Some(entry) => format!("{} · {}", entry.field, entry.level()),
            None => "Paper".to_owned(),
        };
        let year = paper.year.map(|year| year.to_string());
        let facts = [Some(paper.byline.to_string()), paper.venue.as_ref().map(ToString::to_string), year];
        let facts = facts.into_iter().flatten().filter(|fact| !fact.is_empty()).collect::<Vec<_>>().join(" · ");
        let head = div()
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .child(eyebrow(kind, cx).text_color(of.ink_soft))
            .child(
                named("title", Role::Heading, paper.title.clone())
                    .aria_level(1)
                    .max_w(rem(32.0))
                    .reading(1.35, 1.2, cx)
                    .font_weight(SEMIBOLD)
                    .child(paper.title.clone()),
            )
            .children((!facts.is_empty()).then(|| words(facts).text_color(of.ink_soft)));
        let is_narrow = window.viewport_size().width < px(820.0) * cx.look().scale();
        let (main, facts) = (self.main(window, cx), self.facts(cx));
        let body = if is_narrow {
            div().flex().flex_col().gap(rem(1.6)).child(main).child(facts)
        } else {
            div()
                .flex()
                .items_start()
                .gap(rem(2.0))
                .child(main.flex_1())
                .child(div().flex_none().w(rem(15.0)).child(facts))
        };
        div().id("about-page").size_full().overflow_y_scroll().child(
            div()
                .w_full()
                .max_w(rem(54.0))
                .mx_auto()
                .px(rem(1.2))
                .pt(rem(1.4))
                .pb(rem(4.0))
                .flex()
                .flex_col()
                .gap(rem(1.4))
                .ui(0.673, cx)
                .line_height(relative(1.5))
                .child(head)
                .child(body),
        )
    }
}
