//! Short films that walk through the code itself: the shelf, and one film with its questions and its code beside it.

pub mod clock;
pub mod data;
pub mod paint;
mod path;
pub mod player;
mod shelf;

use std::{collections::HashMap, rc::Rc};

use gpui::{
    AnyElement, Context, Entity, IntoElement, Render, Role, ScrollHandle, SharedString, Subscription, Task, Window,
    base::input::InputEvent, component::input::InputState, div, prelude::*, px,
};
use keating_frame::sentence;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, empty, icon_button, loading_block, named, rem, warning, words,
};
use keating_screen_codebases::{
    Address, Go, Study, StudyEvent,
    blocks::{self, LineOf, Page},
    dress::{Reading as _, scrolls},
    inline::plain,
    panes::is_wide,
};
use serde_json::{Value, json};

use crate::beside::{Beside, Closed};
use data::{Film, Shelf};
use player::{Player, Reached};

/// The film that is open.
struct Open {
    id: String,
    film: Option<Rc<Film>>,
    player: Option<Entity<Player>>,
    takes_keyboard: bool,
    /// The chapter on screen. Nothing until the film is started.
    chapter: Option<usize>,
    is_dark: bool,
    is_answered: bool,
    _hearing: Option<Subscription>,
}

pub(crate) struct FilmsPage {
    study: Entity<Study>,
    go: Go,
    here: Option<Address>,
    progress: Value,
    shelf: Option<Rc<Shelf>>,
    open: Option<Open>,
    trouble: Option<SharedString>,
    /// A film that the learner wanted to delete, or to keep, and that would not go.
    stuck: Option<SharedString>,
    about: Entity<InputState>,
    beside: Option<Entity<Beside>>,
    shelf_place: ScrollHandle,
    film_place: ScrollHandle,
    /// Where each film was left, so that a visit to the code does not begin it anew.
    players: HashMap<String, Entity<Player>>,
    _asking: Option<Task<()>>,
    _waiting: Option<Task<()>>,
    _doing: Option<Task<()>>,
    _closing: Option<Subscription>,
}

impl FilmsPage {
    pub fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(study, |page, _, cx| page.follow(cx)).detach();
        cx.subscribe(study, |page, _, event: &StudyEvent, cx| {
            if matches!(event, StudyEvent::Moved) {
                (page.here, page.shelf, page.open, page.beside) = (None, None, None, None);
                page.players.clear();
                page.follow(cx);
            }
        })
        .detach();
        let about = cx.new(|cx| InputState::new(window, cx).placeholder("What should it explain?"));
        cx.subscribe_in(&about, window, |page, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { .. } => page.make(window, cx),
            _ => cx.notify(),
        })
        .detach();
        let mut page = Self {
            study: study.clone(),
            go: Study::goes(study),
            here: None,
            progress: Value::Null,
            shelf: None,
            open: None,
            trouble: None,
            stuck: None,
            about,
            beside: None,
            shelf_place: ScrollHandle::new(),
            film_place: ScrollHandle::new(),
            players: HashMap::new(),
            _asking: None,
            _waiting: None,
            _doing: None,
            _closing: None,
        };
        page.follow(cx);
        page
    }

    /// Goes where the study is.
    fn follow(&mut self, cx: &mut Context<Self>) {
        let study = self.study.read(cx);
        let here = study.here().clone();
        let has_learned = self.progress != *study.progress();
        let wants = match &here {
            Address::Film(id) => Some(id.clone()),
            Address::View(path) if path == "films" => None,
            // Another view is in front. A film does not go on behind it.
            _ => {
                if let Some(player) = self.open.as_ref().and_then(|open| open.player.clone()) {
                    player.update(cx, |player, cx| player.pause(cx));
                }
                self.here = None;
                return;
            }
        };
        let is_new = self.here.as_ref() != Some(&here);
        if has_learned {
            self.progress = study.progress().clone();
        }
        self.here = Some(here);
        match wants {
            Some(id) if self.open.as_ref().is_none_or(|open| open.id != id) => {
                if let Some(player) = self.open.as_ref().and_then(|open| open.player.clone()) {
                    player.update(cx, |player, cx| player.pause(cx));
                }
                self.stuck = None;
                self.beside = None;
                self.film_place = ScrollHandle::new();
                let is_dark = cx.look().is_dark();
                self.open = Some(Open {
                    id,
                    film: None,
                    player: None,
                    takes_keyboard: true,
                    chapter: None,
                    is_dark,
                    is_answered: false,
                    _hearing: None,
                });
                self.ask_film(cx);
            }
            Some(_) if is_new => {
                if let Some(open) = &mut self.open {
                    open.takes_keyboard = true;
                }
                self.tell(cx);
            }
            Some(_) => {}
            None => {
                if let Some(player) = self.open.take().and_then(|open| open.player) {
                    player.update(cx, |player, cx| player.pause(cx));
                }
                if is_new || has_learned {
                    self.beside = None;
                    self.ask_shelf(cx);
                    self.tell(cx);
                }
            }
        }
        cx.notify();
    }

    fn ask_shelf(&mut self, cx: &mut Context<Self>) {
        self.trouble = None;
        self._waiting = None;
        let progress = self.progress.clone();
        let asked = self.study.read(cx).ask::<Shelf>("code.films", json!({ "progress": progress }), cx);
        self._asking = Some(cx.spawn(async move |this, cx| {
            let answer = asked.await;
            this.update(cx, |page, cx| {
                match answer {
                    Ok(shelf) => {
                        let is_partial = shelf.is_partial;
                        page.shelf = Some(Rc::new(shelf));
                        if is_partial {
                            page.wait_for_course(cx);
                        }
                    }
                    Err(failure) => page.trouble = Some(sentence(failure, "The films could not be found. Try again.")),
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// The shelf is there at once. What needs the course comes when that has been made.
    fn wait_for_course(&mut self, cx: &mut Context<Self>) {
        let params = json!({ "progress": self.progress, "wait": true });
        let asked = self.study.read(cx).ask::<Shelf>("code.films", params, cx);
        self._waiting = Some(cx.spawn(async move |this, cx| {
            if let Ok(shelf) = asked.await {
                this.update(cx, |page, cx| {
                    page.shelf = Some(Rc::new(shelf));
                    cx.notify();
                })
                .ok();
            }
        }));
    }

    fn ask_film(&mut self, cx: &mut Context<Self>) {
        let Some(open) = &self.open else { return };
        let (id, is_dark) = (open.id.clone(), open.is_dark);
        self.trouble = None;
        let asked = self.study.read(cx).ask::<Option<Film>>("code.film", json!({ "id": id, "dark": is_dark }), cx);
        self._asking = Some(cx.spawn(async move |this, cx| {
            let answer = asked.await;
            this.update(cx, |page, cx| {
                match answer {
                    Ok(film) => page.arrive(film.unwrap_or_else(|| Film { id, ..Film::default() }), cx),
                    Err(failure) => page.trouble = Some(sentence(failure, "The film could not be made. Try again.")),
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn arrive(&mut self, mut film: Film, cx: &mut Context<Self>) {
        let Some(open) = &mut self.open else { return };
        if open.id != film.id {
            return;
        }
        if let Some(reel) = film.film.take().map(Rc::new) {
            let known = self.players.get(&film.id).cloned();
            let player = known.unwrap_or_else(|| cx.new(|cx| Player::new(reel.clone(), None, cx)));
            player.update(cx, |player, cx| player.repaint(reel, cx));
            self.players.insert(film.id.clone(), player.clone());
            open._hearing = Some(cx.subscribe(&player, |page, _, Reached(chapter), cx| page.reach(*chapter, cx)));
            let of = player.read(cx);
            open.chapter = of.is_open().then(|| of.chapter());
            open.player = Some(player);
        }
        open.film = Some(Rc::new(film));
        self.tell(cx);
    }

    /// The film has come to a chapter. The code beside it goes along, and the last one counts as watched.
    fn reach(&mut self, chapter: usize, cx: &mut Context<Self>) {
        let Some(open) = &mut self.open else { return };
        open.chapter = Some(chapter);
        let is_last = open.player.as_ref().is_some_and(|player| player.read(cx).chapters_count() == chapter + 1);
        let id = open.id.clone();
        if is_last && self.progress["films"].get(&id).is_none() {
            self.study.update(cx, |study, cx| study.did(json!({ "film": id }), cx));
        }
        if let (Some(beside), Some(spot)) = (self.beside.clone(), self.spot()) {
            beside.update(cx, |beside, cx| beside.show(spot, cx));
        }
        self.tell(cx);
        cx.notify();
    }

    /// The lines of the chapter on screen, as they are now.
    fn spot(&self) -> Option<keating_screen_codebases::data::Spot> {
        let open = self.open.as_ref()?;
        match Address::read(open.film.as_ref()?.beside.get(open.chapter?)?.as_ref()?)? {
            Address::Code(spot) => Some(spot),
            _ => None,
        }
    }

    /// What the learner looks at, for the tutor.
    fn tell(&self, cx: &mut Context<Self>) {
        let says = self.open.as_ref().and_then(|open| {
            let film = open.film.as_ref()?;
            let player = open.player.as_ref()?.read(cx);
            let mut says = format!("They have the film “{}” open", film.name);
            match open.chapter.and_then(|chapter| player.at(chapter)) {
                Some(chapter) => {
                    says += &format!(", at its chapter “{}”", plain(&chapter.title));
                    if let Some(place) = &chapter.place {
                        let line = |line: Option<u32>| line.unwrap_or(1);
                        says += &format!(" [{}:{}-{}]", place.path, line(place.start_line), line(place.end_line));
                    }
                }
                None => says += " and have not started it",
            }
            says += ".";
            if !film.older.is_empty() {
                says += " It was made from an earlier commit, so its lines may have moved.";
            }
            Some(says)
        });
        let sight = match says {
            Some(says) => json!({ "view": "films", "inside": [says] }),
            None => json!({ "view": "films" }),
        };
        self.study.update(cx, |study, _| study.see(sight));
    }

    /// Asks the tutor for a film about something.
    fn make(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let about = self.about.read(cx).value().trim().to_owned();
        if about.is_empty() {
            return;
        }
        self.about.update(cx, |field, cx| field.set_value("", window, cx));
        self.study.update(cx, |study, cx| study.go(Address::Ask(format!("Make a short film for me: {about}")), cx));
    }

    fn take_idea(&mut self, idea: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.about.update(cx, |field, cx| {
            field.set_value(idea, window, cx);
            field.focus(window, cx);
        });
    }

    fn leave(&mut self, cx: &mut Context<Self>) {
        self.study.update(cx, |study, cx| study.go(Address::View("films".into()), cx));
    }

    fn delete(&mut self, cx: &mut Context<Self>) {
        let Some(film) = self.open.as_ref().and_then(|open| open.film.clone()) else { return };
        let asked = self.study.read(cx).ask::<Value>("code.film.delete", json!({ "id": film.id }), cx);
        self._doing = Some(cx.spawn(async move |this, cx| {
            let answer = asked.await;
            this.update(cx, |page, cx| {
                match answer {
                    Ok(_) => {
                        page.players.remove(&film.id);
                        // Keep the deleted card off the shelf while the reader reloads it.
                        page.shelf = None;
                        page.stuck = None;
                        page.leave(cx);
                    }
                    Err(failure) => {
                        page.stuck = Some(sentence(failure, "This film could not be deleted. Try it once more."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn keep(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.open.as_ref().map(|open| open.id.clone()) else { return };
        let asked = self.study.read(cx).ask::<Value>("code.film.keep", json!({ "id": id }), cx);
        self._doing = Some(cx.spawn(async move |this, cx| {
            let is_kept = asked.await.is_ok_and(|answer| answer["isKept"] == true);
            this.update(cx, |page, cx| {
                page.stuck = (!is_kept).then(|| "It was tried again just now, and that did not help.".into());
                if is_kept {
                    page.ask_film(cx);
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// Opens the code of the chapter beside the film. It follows from then on.
    fn open_beside(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(spot) = self.spot() else { return };
        let beside = cx.new(|cx| Beside::new(&self.study, window, cx));
        beside.update(cx, |beside, cx| beside.show(spot, cx));
        self._closing = Some(cx.subscribe(&beside, |page, _, _: &Closed, cx| {
            page.beside = None;
            cx.notify();
        }));
        self.beside = Some(beside);
        cx.notify();
    }

    fn practise(&self, cx: &mut Context<Self>) {
        let Some(film) = self.open.as_ref().and_then(|open| open.film.clone()) else { return };
        let round = json!({ "about": {}, "only": film.about });
        self.study.update(cx, |study, cx| study.practise(round, cx));
    }

    fn under(&self, film: &Film, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let faint = |markdown: &str| {
            div()
                .ui(0.5769, cx)
                .line_height(gpui::relative(1.5))
                .text_color(of.ink_faint)
                .child(LineOf(markdown.to_owned()))
        };
        let can_practise =
            !film.about.is_empty() && keating_screen_codebases::views().iter().any(|view| view.path == "practice");
        let can_open = self.beside.is_none() && self.spot().is_some();
        let talk = film.talk.clone();
        let actions = div()
            .flex()
            .flex_wrap()
            .gap(rem(0.34))
            .when(can_practise, |this| {
                let test = button("test", "Test yourself on this").primary().glyph(Glyph::Quiz);
                this.child(test.on_click(cx.listener(|page, _, _, cx| page.practise(cx))))
            })
            .when(can_open, |this| {
                let open = button("open code", "Open the code beside it").glyph(Glyph::Code);
                this.child(open.on_click(cx.listener(|page, _, window, cx| page.open_beside(window, cx))))
            })
            .child(button("talk", "Talk it through").glyph(Glyph::Message).on_click(cx.listener(
                move |page, _, _, cx| {
                    let talk = talk.clone();
                    page.study.update(cx, |study, cx| study.go(Address::Ask(talk), cx));
                },
            )));
        let check = film.check.as_ref().map(|check| {
            let is_open = self.open.as_ref().is_some_and(|open| open.is_answered);
            let toggle = button("answer", "The question at the end, and its answer")
                .ghost()
                .glyph(if is_open { Glyph::Chevu } else { Glyph::Chev })
                .expanded(is_open)
                .on_click(cx.listener(|page, _, _, cx| {
                    if let Some(open) = &mut page.open {
                        open.is_answered = !open.is_answered;
                    }
                    cx.notify();
                }));
            let answer = is_open.then(|| {
                let prompt = Page::new("film question", self.go.clone(), 30.0);
                let solution = Page::new("film answer", self.go.clone(), 30.0);
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.3))
                    .reading(0.721, cx)
                    .child(
                        named("film question", Role::Heading, plain(&check.question))
                            .aria_level(3)
                            .child(blocks::text(&format!("**{}**", check.question), &prompt, cx)),
                    )
                    .child(named("film answer", Role::Label, plain(&check.answer)).child(blocks::text(
                        &check.answer,
                        &solution,
                        cx,
                    )))
            });
            div().flex().flex_col().gap(rem(0.3)).child(div().flex().child(toggle)).children(answer)
        });
        let _ = window;
        div()
            .flex()
            .flex_col()
            .gap(rem(0.58))
            .max_w(rem(46.0))
            .when(!film.older.is_empty(), |this| this.child(faint(&film.older)))
            .child(actions)
            .children(check)
            .child(faint(&film.says))
            .into_any_element()
    }

    fn film(&self, open: &Open, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let Some(film) = open.film.clone() else {
            return match &self.trouble {
                Some(trouble) => empty("The film could not be made")
                    .sentence(trouble.clone())
                    .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(
                        |page, _, _, cx| {
                            page.ask_film(cx);
                            cx.notify();
                        },
                    )))
                    .into_any_element(),
                None => loading_block("Getting the film", cx).into_any_element(),
            };
        };
        if film.title.is_empty() {
            return empty("That film is not here")
                .glyph(Glyph::Video)
                .sentence("It was deleted, made on another device, or belongs to an earlier version of this code.")
                .child(
                    button("others", "See the others").primary().on_click(cx.listener(|page, _, _, cx| page.leave(cx))),
                )
                .into_any_element();
        }
        let back = button("films", "Films").small().glyph(Glyph::Left);
        let head = div()
            .flex_none()
            .flex()
            .items_center()
            .gap(rem(0.48))
            .min_h(rem(1.8269))
            .py(rem(0.24))
            .px(rem(0.58))
            .border_b_1()
            .border_color(of.line_soft)
            .child(back.on_click(cx.listener(|page, _, _, cx| page.leave(cx))))
            .child(
                named("title", Role::Heading, film.name.clone())
                    .aria_level(2)
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .mono(0.601, cx)
                    .font_weight(keating_kit::dress::SEMIBOLD)
                    .child(film.name.clone()),
            )
            .when(film.can_delete, |this| {
                let delete = icon_button("delete", Glyph::Trash, "Delete this film").small();
                this.child(delete.on_click(cx.listener(|page, _, _, cx| page.delete(cx))))
            });
        let loose = film.is_loose.then(|| {
            let says = "This film is only here for now. This computer has no room left for it, or does not let Keating \
                        write. The film is gone once you close Keating.";
            div().flex().flex_wrap().items_center().gap(rem(0.5)).child(div().flex_1().child(warning(says, cx))).child(
                button("keep", "Try to keep it")
                    .small()
                    .glyph(Glyph::Refresh)
                    .on_click(cx.listener(|page, _, _, cx| page.keep(cx))),
            )
        });
        let player = match &open.player {
            Some(player) => player.clone().into_any_element(),
            None => words("None of the code of this film can be shown any more.").ui(0.625, cx).into_any_element(),
        };
        let body = scrolls("film scroll")
            .track_scroll(&self.film_place)
            .p(rem(0.77))
            .flex()
            .flex_col()
            .gap(rem(0.58))
            .children(loose)
            .children(self.stuck.clone().map(|stuck| warning(stuck, cx)))
            .child(div().flex_none().child(player))
            .child(div().flex_none().child(self.under(&film, window, cx)))
            .child(div().flex_none().h(rem(1.0)));
        let main = div().size_full().flex().flex_col().child(head).child(div().flex_1().min_h_0().child(body));
        // In a wide window the conversation takes the place of the code.
        let beside = self.beside.clone().filter(|_| !(self.study.read(cx).is_asking() && is_wide(window)));
        let Some(beside) = beside else { return main.into_any_element() };
        let is_under = window.viewport_size().width < px(900.0);
        div()
            .size_full()
            .flex()
            .when(is_under, |this| this.flex_col())
            .child(div().flex_basis(gpui::relative(7.0 / 12.0)).flex_grow(1.0).min_w_0().min_h_0().child(main))
            .child(
                div()
                    .flex_basis(gpui::relative(5.0 / 12.0))
                    .flex_grow(1.0)
                    .min_w_0()
                    .min_h_0()
                    .border_color(of.line)
                    .map(|this| if is_under { this.border_t_1() } else { this.border_l_1() })
                    .child(beside),
            )
            .into_any_element()
    }
}

impl Render for FilmsPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // The player arrives after the page. Give it the first keystroke, then
        // leave focus with whichever control the learner chooses.
        if let Some(open) = &mut self.open
            && let Some(player) = &open.player
            && self.here.is_some()
            && std::mem::take(&mut open.takes_keyboard)
        {
            let focus = player.read(cx).focus.clone();
            window.defer(cx, move |window, cx| focus.focus(window, cx));
        }
        // A film has the colours of the page around it.
        let is_dark = cx.look().is_dark();
        if let Some(open) = self.open.as_mut().filter(|open| open.is_dark != is_dark) {
            open.is_dark = is_dark;
            cx.defer_in(window, |page, _, cx| page.ask_film(cx));
        }
        let body = match &self.open {
            Some(open) => self.film(open, window, cx),
            None => self.shelf(window, cx),
        };
        named("films", Role::Region, "Films").size_full().bg(cx.colours().paper).child(body)
    }
}
