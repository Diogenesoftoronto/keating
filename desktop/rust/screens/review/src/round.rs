//! A round: one card after the other, its front, a moment to answer, its back,
//! and how well it went. Each answer is saved at once, so the learner can stop
//! after any of them.

use std::time::Duration;

use gpui::{
    AnyElement, Context, Entity, FocusHandle, Hsla, IntoElement, KeyDownEvent, Render, Role, ScrollHandle,
    SharedString, Subscription, Task, WeakEntity, Window, base, div, prelude::*, px, relative,
};
use keating_contracts::{
    learning::{
        cards::{Card, Deck},
        round::Round,
    },
    srs::{Rating, format_interval},
};
use keating_core::failure::Failure;
use keating_frame::{ActiveKeating as _, Place, everywhere, leave, sentence, work};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Entry, Glyph, alarm, app_bar, button, card, dress, glyph, headline,
    hint, icon, icon_button, item, key, menu, meter, named, rem, words,
};

use crate::{
    SCREEN, bookmarks,
    card_text::{Side, card_text, plain},
    desk::Desk,
    parts::{ago, not_read, until},
};

const RATINGS: [Rating; 4] = [Rating::Again, Rating::Hard, Rating::Good, Rating::Easy];
/// Seconds after which the answer can show itself.
const DELAYS: [u32; 5] = [0, 5, 10, 15, 30];

pub struct RoundView {
    desk: Entity<Desk>,
    /// Goes through this deck only.
    only: Option<String>,
    /// The decks of this round. Nothing until they have been read.
    decks: Option<Vec<Deck>>,
    /// One round for each deck that was begun. The last one runs.
    rounds: Vec<Round>,
    is_revealed: bool,
    is_saving: bool,
    problem: Option<SharedString>,
    bookmarks: Vec<String>,
    /// Seconds until the answer shows itself.
    seconds_left: u32,
    is_paused: bool,
    focus: FocusHandle,
    scroll: ScrollHandle,
    _saving: Option<Task<()>>,
    _ticking: Option<Task<()>>,
    _refocusing: Subscription,
}

/// How one rating is named, and what it says about the answer.
fn names(rating: Rating) -> (&'static str, &'static str) {
    match rating {
        Rating::Again => ("Again", "Missed"),
        Rating::Hard => ("Hard", "Strained"),
        Rating::Good => ("Good", "Recalled"),
        Rating::Easy => ("Easy", "Instant"),
    }
}

impl RoundView {
    pub fn new(desk: Entity<Desk>, only: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |round, _, cx| round.begin(cx)).detach();
        desk.update(cx, |desk, _| desk.notice = None);
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        // What had the keyboard can go away, such as the button that asked for a picture. The keys of the round go on.
        let refocusing = cx.on_focus_lost(window, |round, window, cx| window.focus(&round.focus, cx));
        let bookmarks = bookmarks::all(cx);
        let mut round = Self {
            desk,
            only,
            decks: None,
            rounds: Vec::new(),
            is_revealed: false,
            is_saving: false,
            problem: None,
            bookmarks,
            seconds_left: 0,
            is_paused: false,
            focus,
            scroll: ScrollHandle::new(),
            _saving: None,
            _ticking: None,
            _refocusing: refocusing,
        };
        round.begin(cx);
        round
    }

    /// Takes the cards that are due now. From then on the round keeps its own cards, whatever else changes.
    fn begin(&mut self, cx: &mut Context<Self>) {
        let desk = self.desk.read(cx);
        if self.decks.is_none() && desk.is_read {
            let ids = match &self.only {
                Some(only) => vec![only.clone()],
                None => desk.queue.due_deck_ids.clone(),
            };
            let decks: Vec<_> = ids.iter().filter_map(|id| desk.deck(id)).cloned().collect();
            let due = |deck: &&Deck| deck.cards.iter().any(|card| card.srs.is_due(desk.now));
            let decks: Vec<_> = decks.iter().filter(due).cloned().collect();
            let now = desk.now;
            self.decks = Some(decks);
            self.deal(now);
            self.turn(cx);
        }
        cx.notify();
    }

    /// Begins with the next deck. Its cards keep their order in the deck.
    fn deal(&mut self, now: i64) {
        if let Some(deck) = self.decks.iter().flatten().nth(self.rounds.len()) {
            let due = deck.cards.iter().filter(|card| card.srs.is_due(now)).cloned();
            self.rounds.push(Round::new(due.collect()));
        }
    }

    fn deck(&self) -> Option<&Deck> {
        self.decks.as_ref()?.get(self.rounds.len().checked_sub(1)?)
    }

    fn round(&self) -> Option<&Round> {
        self.rounds.last()
    }

    fn card(&self) -> Option<&Card> {
        self.round()?.card()
    }

    /// Whether the learner has been through all decks.
    fn is_over(&self) -> bool {
        self.decks.is_some() && self.card().is_none()
    }

    /// Another card lies on the table, with its front up.
    fn turn(&mut self, cx: &mut Context<Self>) {
        self.is_revealed = false;
        self.scroll.set_offset(gpui::Point::default());
        self.count_down(cx);
        cx.notify();
    }

    fn reveal(&mut self, is_revealed: bool, cx: &mut Context<Self>) {
        if self.card().is_some() {
            keating_sound::play("flashcard.flip");
            self.is_revealed = is_revealed;
            self._ticking = None;
            cx.notify();
        }
    }

    fn count_down(&mut self, cx: &mut Context<Self>) {
        (self.seconds_left, self.is_paused) = (self.desk.read(cx).reveal_after, false);
        if self.seconds_left == 0 || self.card().is_none() {
            self._ticking = None;
            return;
        }
        self._ticking = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(1)).await;
                let is_done = this.update(cx, |round, cx| {
                    if !round.is_paused {
                        round.seconds_left = round.seconds_left.saturating_sub(1);
                        cx.notify();
                    }
                    if round.seconds_left == 0 {
                        keating_sound::play("flashcard.flip");
                        round.is_revealed = true;
                    }
                    round.seconds_left == 0
                });
                if is_done.unwrap_or(true) {
                    return;
                }
            }
        }));
    }

    /// Saves how well it went, and goes on once that is done.
    fn rate(&mut self, rating: Rating, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(deck), Some(card), true, false) = (self.deck(), self.card(), self.is_revealed, self.is_saving) else {
            return;
        };
        let (deck, card, store) = (deck.id.clone(), card.id.clone(), cx.keating().store.clone());
        keating_sound::play(keating_sound::grade(rating.into()));
        self.is_saving = true;
        let saving = work(async move { store.learning().at_once().review_card(&deck, &card, rating, None).await }, cx);
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update(cx, |round, cx| {
                round.is_saving = false;
                match saved {
                    Ok(outcome) => {
                        round.problem = None;
                        let now = outcome.next.last_reviewed_at;
                        if let Some(running) = round.rounds.last_mut() {
                            running.grade(rating, &outcome, now);
                        }
                        if round.card().is_none() {
                            keating_sound::play("flashcard.complete");
                            round.deal(now);
                        }
                        round.turn(cx);
                    }
                    Err(failure) => round.fail(failure, "This rating was not saved. Choose it again."),
                }
                cx.notify();
            })
            .ok();
        }));
        // The button that was pressed goes away with the answer.
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn fail(&mut self, failure: Failure, general: &'static str) {
        self.problem = Some(sentence(failure, general));
    }

    fn can_take_back(&self) -> bool {
        self.rounds.iter().any(|round| round.last().is_some())
    }

    /// Takes the last rating back, also when it was the last one of the deck before.
    fn take_back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let place = self.rounds.iter().rposition(|round| round.last().is_some());
        let (Some(place), false) = (place, self.is_saving) else { return };
        let (Some(deck), Some(graded)) =
            (self.decks.as_ref().and_then(|decks| decks.get(place)), self.rounds[place].last().cloned())
        else {
            return;
        };
        let (deck, store) = (deck.id.clone(), cx.keating().store.clone());
        self.is_saving = true;
        let saving = work(
            async move {
                let learning = store.learning().at_once();
                learning.undo_review(&deck, &graded.card, &graded.before, graded.updated_at, &graded.after).await
            },
            cx,
        );
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update(cx, |round, cx| {
                round.is_saving = false;
                match saved {
                    Ok(()) => {
                        round.problem = None;
                        round.rounds.truncate(place + 1);
                        round.rounds[place].take_back();
                        round.turn(cx);
                        // The learner has seen this answer already, and wants to rate it anew.
                        (round.is_revealed, round._ticking) = (true, None);
                    }
                    Err(failure) => round.fail(failure, "This rating could not be taken back. Try again."),
                }
                cx.notify();
            })
            .ok();
        }));
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn step(&mut self, is_forward: bool, cx: &mut Context<Self>) {
        let Some(round) = self.rounds.last_mut().filter(|round| round.card().is_some()) else { return };
        let before = round.at();
        if is_forward {
            round.skip()
        } else {
            round.go_back()
        }
        if round.at() != before {
            self.turn(cx);
        }
    }

    fn bookmark(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.card().map(|card| card.id.clone()) else { return };
        let saving = bookmarks::toggle(&mut self.bookmarks, &id, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            if let Err(failure) = saving.await {
                this.update(cx, |round, cx| {
                    round.fail(failure, "This bookmark was not saved. Try again.");
                    cx.notify();
                })
                .ok();
            }
        })
        .detach();
        cx.notify();
    }

    /// Leaves the round. Everything in it is saved already.
    fn finish(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_over() && self.can_take_back() {
            self.desk.update(cx, |desk, cx| {
                desk.say("Review session complete. Keating scheduled the next appearances from your ratings.", cx);
            });
        }
        leave(Place::at(SCREEN.path), window, cx);
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let pressed = &event.keystroke;
        let is_undo = pressed.key == "z" && !pressed.modifiers.alt && !pressed.modifiers.shift;
        if is_undo {
            self.take_back(window, cx);
        } else if pressed.modifiers.modified() || event.is_held {
            return;
        } else {
            match pressed.key.as_str() {
                // A button that has the keyboard answers these keys itself.
                "space" | "enter" if self.focus.is_focused(window) && self.is_over() => self.finish(window, cx),
                "space" | "enter" if self.focus.is_focused(window) => self.reveal(!self.is_revealed, cx),
                "1" => self.rate(Rating::Again, window, cx),
                "2" => self.rate(Rating::Hard, window, cx),
                "3" => self.rate(Rating::Good, window, cx),
                "4" => self.rate(Rating::Easy, window, cx),
                "left" => self.step(false, cx),
                "right" => self.step(true, cx),
                "escape" => self.finish(window, cx),
                _ => return,
            }
        }
        cx.stop_propagation();
    }

    fn timer(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let chosen = self.desk.read(cx).reveal_after;
        let name = |seconds: u32| if seconds == 0 { "Off".to_owned() } else { format!("{seconds}s") };
        let ways = DELAYS.map(|seconds| {
            let view = cx.weak_entity();
            let choose = item(name(seconds), move |_, cx| {
                view.update(cx, |round, cx| {
                    round.desk.update(cx, |desk, _| desk.reveal_after = seconds);
                    if !round.is_revealed {
                        round.count_down(cx);
                    }
                    cx.notify();
                })
                .ok();
            });
            Entry::from(choose.chosen(seconds == chosen))
        });
        let label = format!("Reveal {}", name(chosen).to_lowercase());
        let trigger = button("timer", label).ghost().small().glyph(Glyph::Clock).after(Glyph::Chev);
        let is_counting = chosen > 0 && !self.is_revealed && self.card().is_some();
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.2))
            .children(is_counting.then(|| {
                let paused = if self.is_paused { ", paused" } else { "" };
                named("countdown", Role::Timer, format!("{} seconds until answer reveal{paused}", self.seconds_left))
                    .mono(0.5288, cx)
                    .min_w(rem(1.0))
                    .text_right()
                    .child(self.seconds_left.to_string())
            }))
            .children(is_counting.then(|| {
                let (glyph, label) = if self.is_paused {
                    (Glyph::Play, "Resume reveal timer")
                } else {
                    (Glyph::Pause, "Pause reveal timer")
                };
                icon_button("pause", glyph, label).small().on_click(cx.listener(|round, _, _, cx| {
                    round.is_paused = !round.is_paused;
                    cx.notify();
                }))
            }))
            .child(menu("timer-menu", "Auto-reveal answer", trigger, ways))
    }

    fn progress(&self, round: &Round, cx: &Context<Self>) -> impl IntoElement + use<> {
        let (at, of, tally) = (round.at() + 1, round.len(), round.tally());
        let points: usize = self.rounds.iter().map(|round| round.tally().points).sum();
        let small = |label: String| words(label).mono(0.5288, cx).flex_none().whitespace_nowrap();
        div()
            .flex()
            .items_center()
            .gap(rem(0.5))
            .child(small(format!("{at} of {of}")))
            .child(meter("Flashcard run progress", at as f32, of as f32, cx.colours().green, cx))
            .children((tally.streak >= 2).then(|| {
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(rem(0.15))
                    .child(icon(Glyph::Spark).size(13.0).lit(true))
                    .child(small(format!("{} combo", tally.streak)))
            }))
            .children((points > 0).then(|| small(format!("{points} points"))))
            .child(self.timer(cx))
    }

    fn table(&self, round: &Round, shown: &Card, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_marked = self.bookmarks.contains(&shown.id);
        let label = |text: &'static str| div().ui(0.5288, cx).text_color(of.ink_soft).child(text);
        let face = |side: Side, size: f32, cx: &Context<Self>| {
            let word = if side == Side::Front { "Front" } else { "Answer" };
            let name = format!("{word}: {}", plain(side.text(shown)));
            let weight = if side == Side::Front { dress::SEMIBOLD } else { dress::MEDIUM };
            named(word, Role::Article, name)
                .w_full()
                .font_weight(weight)
                .child(card_text(shown, side, size, cx).line_height(relative(1.5)))
                // The keyboard stays where it is from one card to the next, so nothing else says what is on them.
                .aloud()
        };
        let mark =
            icon_button("bookmark", Glyph::Bookmark, if is_marked { "Remove bookmark" } else { "Bookmark card" })
                .small()
                .pressed(is_marked)
                .on_click(cx.listener(|round, _, _, cx| {
                    cx.stop_propagation();
                    round.bookmark(cx);
                }));
        let tags = shown.tags.iter().flatten().take(4).map(|tag| {
            div()
                .px(rem(0.25))
                .py(px(1.0))
                .rounded(px(3.0))
                .bg(of.paper_deep)
                .mono(0.4567, cx)
                .text_color(of.ink_soft)
                .child(tag.clone())
        });
        card()
            .hard()
            .p(rem(0.9))
            .gap(rem(0.6))
            .min_h(rem(13.0))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(label(if round.is_returning() { "Try it again" } else { "Recall" }))
                    .child(mark),
            )
            .child(
                div()
                    .id("face")
                    .flex()
                    .flex_col()
                    .flex_1()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(|round, _, window, cx| {
                        window.focus(&round.focus, cx);
                        round.reveal(true, cx);
                    }))
                    .child(face(Side::Front, 1.0, cx)),
            )
            .children(self.is_revealed.then(|| {
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.4))
                    .pt(rem(0.6))
                    .border_t_1()
                    .border_color(of.line)
                    .child(label("Answer"))
                    .child(face(Side::Back, 0.8654, cx))
            }))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.25))
                    .children(tags)
                    .child(div().flex_1())
                    .children(self.is_revealed.then(|| hint(history(shown, self.desk.read(cx).now), cx))),
            )
    }

    fn ratings(&self, shown: &Card, cx: &Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let colour = |rating| match rating {
            Rating::Again => of.red,
            Rating::Hard => of.amber,
            Rating::Good => of.green_deep,
            Rating::Easy => of.ink,
        };
        let now = self.desk.read(cx).now;
        let buttons = RATINGS.map(|rating| {
            let (name, meaning) = names(rating);
            let interval = format_interval(shown.srs.review(rating, now).applied_interval_days).unwrap_or_default();
            rating_button(rating, name, meaning, &interval, colour(rating), self.is_saving, cx)
                .on_click(cx.listener(move |round, _, window, cx| round.rate(rating, window, cx)))
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .child(words("How well did you remember?").text_center().ui(0.5769, cx).text_color(of.ink_soft))
            .child(div().flex().gap(rem(0.4)).children(buttons))
    }

    fn controls(&self, round: &Round, shown: &Card, cx: &Context<Self>) -> impl IntoElement + use<> {
        let keys = |keys: &[&'static str], what: &'static str| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.15))
                .children(keys.iter().map(|name| key(*name, cx)).collect::<Vec<_>>())
                .child(div().ml(rem(0.1)).child(what))
        };
        let first = if self.is_revealed { keys(&["1–4"], "to rate") } else { keys(&["Space"], "to flip") };
        let buttons = if self.is_revealed {
            self.ratings(shown, cx).into_any_element()
        } else {
            div()
                .flex()
                .items_center()
                .justify_center()
                .gap(rem(0.5))
                .child(
                    button("back", "Back")
                        .ghost()
                        .glyph(Glyph::Chevl)
                        .disabled(!round.can_go_back())
                        .on_click(cx.listener(|round, _, _, cx| round.step(false, cx))),
                )
                .child(button("reveal", "Reveal answer").primary().glyph(Glyph::Bulb).on_click(cx.listener(
                    |round, _, window, cx| {
                        window.focus(&round.focus, cx);
                        round.reveal(true, cx);
                    },
                )))
                .child(
                    button("skip", "Skip")
                        .ghost()
                        .after(Glyph::Chevr)
                        .disabled(!round.can_skip())
                        .on_click(cx.listener(|round, _, _, cx| round.step(true, cx))),
                )
                .into_any_element()
        };
        div().flex().flex_col().gap(rem(0.5)).child(buttons).child(
            div()
                .flex()
                .flex_wrap()
                .justify_center()
                .gap_x(rem(0.7))
                .gap_y(rem(0.2))
                .mono(0.4808, cx)
                .text_color(cx.colours().ink_faint)
                .child(first)
                .child(keys(&["←", "→"], "to navigate"))
                .child(keys(&["Z"], "to take back the last answer"))
                .child(keys(&["Esc"], "to stop")),
        )
    }

    /// What the round was, and when the first of its cards comes back.
    fn end(&self, cx: &Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (reviewed, missed) = self.rounds.iter().fold((0, 0), |(reviewed, missed), round| {
            (reviewed + round.tally().reviewed, missed + round.tally().missed)
        });
        if reviewed == 0 {
            return self.nothing_due(cx);
        }
        let best = self.rounds.iter().map(|round| round.tally().best_streak).max().unwrap_or(0);
        let points: usize = self.rounds.iter().map(|round| round.tally().points).sum();
        let now = self.desk.read(cx).now;
        let next = self.rounds.iter().flat_map(Round::cards).map(|card| card.srs.due_at).filter(|due| *due > now).min();
        let title = if missed == 0 { "Clean sweep" } else { "Round complete" };
        let missed = if missed == 0 { "all recalled".to_owned() } else { format!("{missed} missed the first time") };
        let number = |value: usize, name: &'static str| {
            named(name, Role::Group, format!("{name}: {value}"))
                .flex()
                .flex_col()
                .items_center()
                .flex_1()
                .child(div().mono(1.0, cx).font_weight(dress::BOLD).child(value.to_string()))
                .child(div().mono(0.4808, cx).text_color(of.ink_soft).child(name))
        };
        card()
            .hard()
            .items_center()
            .p(rem(1.3))
            .gap(rem(0.6))
            .child(icon(Glyph::Verified).size(34.0).lit(true))
            .child(headline(title, cx))
            .child(words(format!("{reviewed} reviewed · {missed}")).ui(0.673, cx))
            .child(
                div()
                    .flex()
                    .w_full()
                    .max_w(rem(20.0))
                    .py(rem(0.5))
                    .border_t_1()
                    .border_b_1()
                    .border_color(of.line)
                    .child(number(reviewed, "Reviewed"))
                    .child(number(best, "Best run"))
                    .child(number(points, "Points")),
            )
            .children(next.map(|next| {
                words(format!("Your next review is scheduled. The first card comes back {}.", until(next, now)))
                    .ui(0.625, cx)
                    .text_center()
                    .text_color(of.ink_soft)
            }))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .justify_center()
                    .gap(rem(0.4))
                    .child(
                        button("take-back", "Take back the last answer")
                            .ghost()
                            .glyph(Glyph::Undo)
                            .on_click(cx.listener(|round, _, window, cx| round.take_back(window, cx))),
                    )
                    .child(
                        button("done", "Done")
                            .primary()
                            .glyph(Glyph::Check)
                            .on_click(cx.listener(|round, _, window, cx| round.finish(window, cx))),
                    ),
            )
            .into_any_element()
    }

    fn nothing_due(&self, cx: &Context<Self>) -> AnyElement {
        let desk = self.desk.read(cx);
        let mut decks = desk.decks.iter().filter(|deck| self.only.as_ref().is_none_or(|only| *only == deck.id));
        let words = match decks.clone().filter_map(Deck::next_due).min() {
            Some(next) => format!("No card is due now. The next one comes back {}.", until(next, desk.now)),
            None if decks.any(|deck| !deck.cards.is_empty()) => {
                "The cards here are suspended in Anki, so none of them \
                comes back. Unsuspend them there and import the deck again."
                    .to_owned()
            }
            None => "There are no cards here.".to_owned(),
        };
        keating_kit::empty("Review runway is clear")
            .glyph(Glyph::Calendar)
            .sentence(words)
            .child(
                button("done", "Back to what is coming up")
                    .on_click(cx.listener(|round, _, window, cx| round.finish(window, cx))),
            )
            .into_any_element()
    }
}

/// What is known about a card, in short.
fn history(card: &Card, now: i64) -> String {
    let srs = &card.srs;
    let mut facts = vec![format!("Reps {}", srs.reps), format!("Ease {:.2}", srs.ease)];
    if srs.lapses > 0 {
        facts.push(format!("Lapses {}", srs.lapses));
    }
    if srs.last_reviewed_at > 0 {
        facts.push(format!("Last seen {}", ago(srs.last_reviewed_at, now)));
    }
    facts.join(" · ")
}

fn rating_button(
    rating: Rating,
    name: &'static str,
    meaning: &'static str,
    interval: &str,
    colour: Hsla,
    is_disabled: bool,
    cx: &Context<RoundView>,
) -> base::Button {
    let of = cx.colours();
    let number = u8::from(rating);
    base::Button::new(("rating", u64::from(number)))
        .accessibility_label(format!("{name}: {meaning}. Review {interval}."))
        .disabled(is_disabled)
        .group(glyph::HOST)
        .flex()
        .flex_col()
        .flex_1()
        .min_w_0()
        .items_center()
        .gap(rem(0.05))
        .pt(rem(0.25))
        .pb(rem(0.35))
        .framed(of.line_strong)
        .border_t(px(4.0))
        .border_color(colour)
        .bg(of.card)
        .text_color(of.ink)
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus_visible(|style| style.focus_line(cx))
        .child(
            div()
                .flex()
                .items_center()
                .gap(rem(0.25))
                .child(key((number + 1).to_string(), cx))
                .child(div().ui(0.673, cx).font_weight(dress::SEMIBOLD).child(name)),
        )
        .child(
            div()
                .mono(0.4808, cx)
                .text_color(of.ink_soft)
                .whitespace_nowrap()
                .truncate()
                .child(format!("{meaning} · {interval}")),
        )
}

impl Render for RoundView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let (deck, decks) = (self.deck(), self.decks.as_ref().map_or(0, Vec::len));
        let is_over = self.is_over();
        let title = match deck {
            Some(deck) if !is_over => format!("Reviewing {}", deck.title),
            _ => "Review".to_owned(),
        };
        let mut bar = app_bar(title.clone());
        if let (Some(round), false) = (self.round(), is_over) {
            let due = round.cards().iter().filter(|card| card.srs.is_due(self.desk.read(cx).now)).count();
            bar = bar.subtitle(format!("Deck {} of {decks} · {due} due", self.rounds.len()));
        }
        let bar = bar
            .start(
                icon_button("end", Glyph::Left, if is_over { "Back" } else { "End review" })
                    .on_click(cx.listener(|round, _, window, cx| round.finish(window, cx))),
            )
            .children((!is_over).then(|| {
                icon_button("undo", Glyph::Undo, "Take back the last answer")
                    .disabled(!self.can_take_back())
                    .on_click(cx.listener(|round, _, window, cx| round.take_back(window, cx)))
            }))
            .child(everywhere(cx));
        let (top, middle, bottom) = match (self.round(), self.card()) {
            _ if self.decks.is_none() => (None, not_read(&self.desk, cx), None),
            (Some(round), Some(card)) => (
                Some(self.progress(round, cx)),
                Some(self.table(round, card, cx).into_any_element()),
                Some(self.controls(round, card, cx)),
            ),
            _ => (None, Some(self.end(cx)), None),
        };
        let column = || div().w_full().max_w(rem(34.0)).mx_auto().px(rem(1.0));
        div().size_full().flex().flex_col().child(bar).child(
            named("round", Role::Group, format!("Flashcard recall run: {title}"))
                .track_focus(&self.focus)
                .on_key_down(cx.listener(Self::press))
                .flex_1()
                .min_h_0()
                .flex()
                .flex_col()
                .children(top.map(|top| column().flex_none().pt(rem(0.6)).pb(rem(0.2)).child(top)))
                .child(
                    div()
                        .id("table")
                        .flex_1()
                        .min_h_0()
                        .overflow_y_scroll()
                        .track_scroll(&self.scroll)
                        .child(column().py(rem(0.5)).children(middle)),
                )
                .children(
                    self.problem.clone().map(|problem| column().flex_none().pb(rem(0.4)).child(alarm(problem, cx))),
                )
                .children(bottom.map(|bottom| {
                    div()
                        .flex_none()
                        .border_t_1()
                        .border_color(of.line)
                        .bg(of.paper)
                        .child(column().py(rem(0.6)).child(bottom))
                })),
        )
    }
}
