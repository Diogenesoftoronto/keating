//! The local arcade. Only the learner's own material contributes to their study record.

mod boards;
mod round;
mod sources;

use std::rc::Rc;

use gpui::{App, Context, Div, Global, Render, Role, ScrollHandle, WeakEntity, Window, div, prelude::*, relative};
use keating_core::{
    environment,
    folders::{DataFolder, Resources},
    reader::Reader,
};
use keating_frame::{ActiveKeating as _, Screen, everywhere, work, work_to_the_end};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, app_bar, button, eyebrow, heading, headline, hint, named, rem,
    words,
};
use serde_json::Value;

use self::{
    round::{Move, Round},
    sources::{Shelf, Source},
};
use crate::rules::{
    catalog,
    content::{Content, Origin},
    deck, record, rng,
    session::{GameId, Summary},
};

pub const SCREEN: Screen = Screen {
    path: "arcade",
    name: "Arcade",
    glyph: Glyph::Play,
    keys: None,
    open: |_, _, cx| cx.new(Arcade::new).into(),
};

struct Lessons(Resources, DataFolder);
impl Global for Lessons {}

/// A fresh reader on each visit sees any copies saved since the learner last played.
pub fn init(resources: &Resources, data: &DataFolder, cx: &mut App) {
    cx.set_global(Lessons(resources.clone(), data.clone()));
}

fn demos() -> Vec<Rc<Content>> {
    let topics: Vec<Value> = serde_json::from_str(include_str!("../../../../contract/arcade-demos.json"))
        .expect("the arcade has starter topics");
    topics.iter().filter_map(Content::read).map(Rc::new).collect()
}

enum Page {
    Home,
    Playing(Box<Round>),
    Report(Box<Summary>),
}

struct Arcade {
    topics: Vec<Rc<Content>>,
    reader: Option<Reader>,
    shelf: Option<Shelf>,
    selected: Rc<Content>,
    session: Option<String>,
    choosing: bool,
    waiting: bool,
    page: Page,
    feedback: String,
    scroll: ScrollHandle,
}

fn stack() -> Div {
    div().flex().flex_col().gap(rem(0.4))
}

fn row() -> Div {
    div().flex().items_center().flex_wrap().gap(rem(0.38))
}

fn panel(cx: &App) -> Div {
    stack().bg(cx.colours().card).framed(cx.colours().line).p(rem(0.6))
}

impl Arcade {
    fn new(cx: &mut Context<Self>) -> Self {
        let topics = demos();
        let store = cx.keating().store.clone();
        let now = store.learning().now();
        let decks = work(async move { store.learning().decks().await }, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let decks = decks.await;
            this.update(cx, |this, cx| {
                match decks {
                    Ok(decks) => {
                        this.topics.extend(decks.iter().filter_map(|deck| deck::content(deck, now)).map(Rc::new))
                    }
                    Err(_) if matches!(this.page, Page::Home) => {
                        this.feedback =
                            "Couldn’t read your flashcard decks. You can still play a starter topic.".into();
                    }
                    Err(_) => {}
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        Self {
            selected: topics[0].clone(),
            topics,
            reader: None,
            shelf: None,
            session: None,
            choosing: false,
            waiting: false,
            page: Page::Home,
            feedback: String::new(),
            scroll: ScrollHandle::new(),
        }
    }

    fn home(&mut self, cx: &mut Context<Self>) {
        self.page = Page::Home;
        self.choosing = false;
        self.feedback.clear();
        self.scroll.set_offset(Default::default());
        cx.notify();
    }

    /// Defer starting the reader until the learner asks to change material.
    fn list_saved(&mut self, cx: &mut Context<Self>) {
        let Some(Lessons(resources, data)) = cx.try_global::<Lessons>() else { return };
        let reader = Reader::new(resources, data, &environment::own());
        self.reader = Some(reader.clone());
        let store = cx.keating().store.clone();
        let task = work(async move { Shelf::list(&reader, &store).await }, cx);
        cx.spawn(async move |this, cx| {
            let shelf = task.await;
            this.update(cx, |this, cx| {
                this.shelf = Some(shelf);
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn lesson(&mut self, source: Source, cx: &mut Context<Self>) {
        let Some(reader) = self.reader.clone() else { return };
        let store = cx.keating().store.clone();
        let kind = source.kind();
        let session = source.session();
        let task = work(async move { source.read(&reader, &store).await }, cx);
        self.waiting = true;
        self.feedback = format!("Reading your {kind}…");
        self.scroll.set_offset(Default::default());
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = task.await;
            this.update(cx, |this, cx| {
                this.waiting = false;
                if let Ok(value) = result {
                    if let Some(content) = Content::read(&value) {
                        this.session = session;
                        this.selected = Rc::new(content);
                        this.home(cx);
                        return;
                    }
                    this.feedback =
                        format!("That {kind} needs more material. Try one with statements, steps or a quiz.");
                } else {
                    this.feedback =
                        format!("Couldn’t read that {kind} on this computer. Try another or choose a starter topic.");
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn start(&mut self, game: GameId, cx: &mut Context<Self>) {
        let Some(round) = Round::new(game, self.selected.clone(), rng::fresh_seed()) else { return };
        self.feedback.clear();
        self.page = Page::Playing(Box::new(round));
        self.scroll.set_offset(Default::default());
        keating_sound::play("arcade.start");
        cx.notify();
    }

    fn act(&mut self, action: Move, cx: &mut Context<Self>) {
        let Page::Playing(round) = &mut self.page else { return };
        let Some((sound, feedback)) = round.act(action) else { return };
        if round.done() {
            self.finish(cx);
            return;
        }
        self.feedback = feedback;
        keating_sound::play(sound);
        if matches!(action, Move::Next) {
            self.scroll.set_offset(Default::default());
        }
        cx.notify();
    }

    fn finish(&mut self, cx: &mut Context<Self>) {
        let Page::Playing(round) = &self.page else { return };
        let summary = round.summary();
        if !summary.quit {
            keating_sound::play(if summary.won { "arcade.win" } else { "arcade.lose" });
        }
        self.feedback = if self.selected.origin == Origin::Demo {
            "Starter topic. No changes to your study record.".into()
        } else if summary.checks.is_empty() {
            "No answers to save.".into()
        } else {
            self.waiting = true;
            let save = record::save(cx.keating().store.learning(), &summary, &self.selected, self.session.as_deref());
            let saved = work_to_the_end(save, cx);
            cx.spawn(async move |this, cx| {
                let result = saved.await;
                this.update(cx, |this, cx| {
                    this.waiting = false;
                    this.feedback = match result {
                        Ok(0) => "No new checks or card reviews due.".into(),
                        Ok(1) => "Saved one result to your study record.".into(),
                        Ok(count) => format!("Saved {count} results to your study record."),
                        Err(_) => "Couldn’t save all the results to your study record.".into(),
                    };
                    cx.notify();
                })
                .ok();
            })
            .detach();
            "Saving your results…".into()
        };
        self.page = Page::Report(Box::new(summary));
        self.scroll.set_offset(Default::default());
        cx.notify();
    }

    fn picker(&self, cx: &Context<Self>) -> Div {
        let mut choices = panel(cx).child(eyebrow("Starter topics and decks", cx));
        for (i, topic) in self.topics.iter().enumerate() {
            let kind = if topic.origin == Origin::Demo { "Starter" } else { "Deck" };
            let select = button(("topic", i), kind)
                .small()
                .named(format!("Choose {}", topic.title))
                .disabled(self.waiting)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.selected = this.topics[i].clone();
                    this.session = None;
                    this.home(cx);
                }));
            choices = choices.child(row().child(select).child(words(topic.title.clone()).flex_1().min_w_0()));
        }
        let list = cx.keating().store.sessions().list();
        let sessions = list.borrow();
        if !sessions.is_empty() && self.reader.is_some() {
            choices = choices.child(eyebrow("Recent lessons", cx));
            for (i, lesson) in sessions.iter().take(10).enumerate() {
                let id = lesson.id().to_owned();
                let title = if lesson.title().is_empty() { "Untitled lesson" } else { lesson.title() };
                let select = button(("lesson", i), "Lesson")
                    .small()
                    .named(format!("Choose lesson {title}"))
                    .disabled(self.waiting)
                    .on_click(cx.listener(move |this, _, _, cx| this.lesson(Source::Lesson(id.clone()), cx)));
                choices = choices.child(row().child(select).child(words(title.to_owned()).flex_1().min_w_0()));
            }
        }
        if let Some(shelf) = &self.shelf {
            for (section, label, items) in
                [("Saved repositories", "Repository", &shelf.repositories), ("Saved papers", "Paper", &shelf.papers)]
            {
                if items.is_empty() {
                    continue;
                }
                choices = choices.child(eyebrow(section, cx));
                for (i, (title, source)) in items.iter().enumerate() {
                    let source = source.clone();
                    let select = button((label, i), label)
                        .small()
                        .named(format!("Choose {} {title}", source.kind()))
                        .disabled(self.waiting)
                        .on_click(cx.listener(move |this, _, _, cx| this.lesson(source.clone(), cx)));
                    choices = choices.child(row().child(select).child(words(title.clone()).flex_1().min_w_0()));
                }
            }
            if let Some(message) = shelf.problem {
                choices = choices.child(hint(message, cx));
            }
        } else if self.reader.is_some() {
            choices = choices.child(hint("Finding saved repositories and papers…", cx));
        }
        choices
    }

    fn lobby(&self, cx: &Context<Self>) -> Div {
        let source = match self.selected.origin {
            Origin::Demo => "Starter topic · Practice only",
            Origin::Deck => "Your deck · Misses and due recalls count as reviews",
            Origin::Repository => "Your repository · First attempts count toward your study record",
            Origin::Paper => "Your paper · First attempts count toward your study record",
            Origin::Chat => "Your lesson · First attempts count toward your study record",
        };
        let show = button("material", "Choose material").expanded(self.choosing).disabled(self.waiting).on_click(
            cx.listener(|this, _, _, cx| {
                this.choosing = !this.choosing;
                if this.choosing && this.reader.is_none() {
                    this.list_saved(cx);
                }
                this.feedback.clear();
                cx.notify();
            }),
        );
        let top = row().justify_between().child(eyebrow(source, cx)).child(show);
        let mut page = stack().child(top).child(headline(self.selected.title.clone(), cx));
        if self.choosing {
            return page.child(self.picker(cx));
        }
        for game in catalog::GAMES {
            let fit = catalog::fit(game.id, Some(&self.selected));
            let play = button(game.id.key(), format!("Play {}", game.name))
                .glyph(Glyph::Play)
                .accent()
                .disabled(!fit.is_ready)
                .on_click(cx.listener(move |this, _, _, cx| this.start(game.id, cx)));
            let label = format!("{}  ·  {}  ·  {}", game.trains[0].label(), fit.has, game.minutes);
            let description = match game.id {
                GameId::Trace => "Wire the steps in order. Each mistake costs a fuse.",
                _ => game.play,
            };
            let card = panel(cx)
                .child(row().justify_between().child(heading(2, game.name, cx)).child(play))
                .child(words(description))
                .child(hint(if fit.is_ready { label } else { fit.needs.to_owned() }, cx));
            page = page.child(card);
        }
        page.child(hint("Take your time. The games wait for your next move.", cx))
    }

    fn report(&self, summary: &Summary, cx: &Context<Self>) -> Div {
        let game = summary.game;
        let (rank, note) = summary.rank();
        let result = if summary.quit {
            "Left early"
        } else if summary.won {
            "Won"
        } else {
            "Round over"
        };
        let answers = summary.answers();
        let again = button("again", "Play again")
            .glyph(Glyph::Refresh)
            .accent()
            .disabled(self.waiting)
            .on_click(cx.listener(move |this, _, _, cx| this.start(game, cx)));
        let leave = button("home", "Back to arcade")
            .disabled(self.waiting)
            .on_click(cx.listener(|this, _, _, cx| this.home(cx)));
        let mut body = stack()
            .child(eyebrow(format!("{} · {result} · {}", game.info().name, self.selected.title), cx))
            .child(headline(rank, cx))
            .child(words(format!(
                "{} points  ·  {}/{} right  ·  Best streak {}",
                summary.score, answers.right, answers.of, summary.best_combo
            )))
            .child(words(note))
            .children(summary.notes.iter().cloned().map(|note| hint(note, cx)))
            .child(row().child(again).child(leave));
        if summary.misses().next().is_some() {
            body = body.child(heading(2, "For next time", cx));
        }
        for miss in summary.misses() {
            let mut card = panel(cx).child(words(miss.prompt.clone()));
            if let Some(location) = miss.source.as_ref().and_then(|source| source.label()) {
                card = card.child(hint(location, cx));
            }
            if let Some(picked) = &miss.picked {
                card = card.child(hint(format!("Your answer · {picked}"), cx));
            }
            body = body.child(card.child(words(miss.right.clone()).text_color(cx.colours().green_deep)));
        }
        body
    }
}

impl Render for Arcade {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match &self.page {
            Page::Home => self.lobby(cx),
            Page::Playing(round) => self.board(round, cx),
            Page::Report(summary) => self.report(summary, cx),
        };
        let column = stack()
            .w_full()
            .max_w(rem(38.0))
            .mx_auto()
            .p(rem(0.9))
            .ui(0.625, cx)
            .line_height(relative(1.38))
            .when(!self.feedback.is_empty(), |this| {
                this.child(
                    named("result", Role::Status, self.feedback.clone())
                        .text_color(cx.colours().green_deep)
                        .child(self.feedback.clone())
                        .aloud(),
                )
            })
            .child(body);
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(app_bar("Arcade").child(everywhere(cx)))
            .child(div().id("arcade").flex_1().min_h_0().overflow_y_scroll().track_scroll(&self.scroll).child(column))
    }
}
