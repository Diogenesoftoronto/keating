//! Flashcards of a lesson: one after the other, first the front, then the answer, and how easily it came. Nothing is
//! saved before the last one. What the learner's own decks do with their dates is another matter: here every card is new.

use std::time::Duration;

use gpui::{
    AnyElement, Context, ElementId, EventEmitter, FocusHandle, IntoElement, KeyDownEvent, Render, Role, SharedString,
    Task, WeakEntity, Window, base, div, prelude::*, px, relative,
};
use keating_contracts::{
    activity::{CardRating, DeckSummary, Deed},
    document::{Deck, plan::Card},
    srs::{CardState, Rating, format_interval},
};
use keating_frame::bookmarks;
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, Named, button, dress, glyph, hint, icon, icon_button, item, key,
    menu, meter, named, one_line, rem, still_prose,
};

use crate::{
    Act, Known, Working, frame,
    parts::{fact, finished},
};

const RATINGS: [(Rating, &str, Glyph); 4] = [
    (Rating::Again, "Again", Glyph::Refresh),
    (Rating::Hard, "Hard", Glyph::Bulb),
    (Rating::Good, "Good", Glyph::Up),
    (Rating::Easy, "Easy", Glyph::Spark),
];
/// Seconds after which the answer can show itself.
const DELAYS: [u32; 5] = [0, 5, 10, 15, 30];
const TICK: Duration = Duration::from_millis(200);

pub struct DeckView {
    deck: Deck,
    place: usize,
    is_open: bool,
    is_revealed: bool,
    ratings: Vec<CardRating>,
    /// How many cards were gone through, once that is saved.
    reviewed: Option<usize>,
    /// Handed in and not kept yet. A second try hands in the same.
    handed_in: Option<Deed>,
    /// It could not be kept.
    is_refused: bool,
    marked: Vec<String>,
    problem: Option<SharedString>,
    /// After so many seconds the answer shows itself. Zero means that it waits for the learner.
    delay: u32,
    left: Duration,
    is_paused: bool,
    card: FocusHandle,
    _ticking: Option<Task<()>>,
}

impl EventEmitter<Act> for DeckView {}

fn reviewed(deck: &Deck, known: &Known) -> Option<usize> {
    let receipt = known.work.done(&deck.id, |deed| matches!(deed, Deed::CompleteDeck { .. }))?;
    match &receipt.action.deed {
        Deed::CompleteDeck { ratings, .. } => Some(ratings.len()),
        _ => None,
    }
}

impl DeckView {
    pub(crate) fn new(deck: Deck, known: &Known, cx: &mut Context<Self>) -> Self {
        Self {
            reviewed: reviewed(&deck, known),
            is_open: known.is_open(),
            deck,
            place: 0,
            is_revealed: false,
            ratings: Vec::new(),
            handed_in: None,
            is_refused: false,
            marked: bookmarks::all(cx),
            problem: None,
            delay: 0,
            left: Duration::ZERO,
            is_paused: false,
            card: cx.focus_handle(),
            _ticking: None,
        }
    }

    /// Whether the learner can still turn and rate the card on the table.
    fn is_in_play(&self) -> bool {
        self.is_open && self.reviewed.is_none() && self.handed_in.is_none() && self.place < self.deck.cards.len()
    }

    fn turn(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_in_play() {
            keating_sound::play("flashcard.flip");
            (self.is_revealed, self._ticking) = (!self.is_revealed, None);
            // The keys from 1 to 4 rate it now.
            window.focus(&self.card, cx);
            cx.notify();
        }
    }

    fn set_delay(&mut self, delay: u32, cx: &mut Context<Self>) {
        self.delay = delay;
        self.count_down(cx);
        cx.notify();
    }

    /// Begins the time for the card on the table.
    fn count_down(&mut self, cx: &mut Context<Self>) {
        (self.left, self.is_paused, self._ticking) = (Duration::from_secs(self.delay.into()), false, None);
        if self.delay == 0 || self.is_revealed || !self.is_in_play() {
            return;
        }
        self._ticking = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            loop {
                cx.background_executor().timer(TICK).await;
                let is_over = this.update(cx, |deck, cx| {
                    if deck.is_paused {
                        return false;
                    }
                    deck.left = deck.left.saturating_sub(TICK);
                    deck.is_revealed = deck.left.is_zero();
                    if deck.is_revealed {
                        keating_sound::play("flashcard.flip");
                    }
                    cx.notify();
                    deck.is_revealed
                });
                if is_over.unwrap_or(true) {
                    return;
                }
            }
        }));
    }

    fn rate(&mut self, rating: Rating, window: &mut Window, cx: &mut Context<Self>) {
        let (true, true) = (self.is_revealed, self.is_in_play()) else { return };
        let now = keating_frame::now();
        let Some(review) = keating_contracts::time::format(now).and_then(|now| review(rating, &now)) else { return };
        keating_sound::play(keating_sound::grade(rating.into()));
        self.ratings.push(CardRating {
            card_id: self.deck.cards[self.place].id.clone(),
            rating: rating.into(),
            applied_interval_days: review.0,
            ease_after: review.1,
        });
        (self.place, self.is_revealed) = (self.place + 1, false);
        if self.place == self.deck.cards.len() {
            self.finish(cx);
        }
        self.count_down(cx);
        // The button that was pressed is not there any more.
        window.focus(&self.card, cx);
        cx.notify();
    }

    fn finish(&mut self, cx: &mut Context<Self>) {
        let lapses = self.ratings.iter().filter(|card| card.rating == u8::from(Rating::Again)).count();
        let deed = self.handed_in.clone().unwrap_or_else(|| Deed::CompleteDeck {
            ratings: self.ratings.clone(),
            summary: DeckSummary { reviewed: self.ratings.len() as u64, lapses: lapses as u64 },
        });
        (self.handed_in, self.is_refused) = (Some(deed.clone()), false);
        let difficult = match lapses {
            0 => String::new(),
            1 => " with 1 difficult recall".to_owned(),
            count => format!(" with {count} difficult recalls"),
        };
        let sentence = format!("Completed {} flashcards on {}{difficult}", self.ratings.len(), self.deck.topic);
        keating_sound::play("flashcard.complete");
        cx.emit(Act { node: self.deck.id.clone(), deed, sentence });
        cx.notify();
    }

    fn mark(&mut self, cx: &mut Context<Self>) {
        let Some(card) = self.deck.cards.get(self.place) else { return };
        let saving = bookmarks::toggle(&card.id, cx);
        self.marked = bookmarks::all(cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update(cx, |deck, cx| {
                let general = "This card could not be marked. Try it again.";
                deck.problem = saved.err().map(|failure| keating_frame::sentence(failure, general));
                deck.marked = bookmarks::all(cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.is_held || event.keystroke.modifiers.modified() || !self.is_revealed {
            return;
        }
        let rating = event.keystroke.key.parse::<u8>().ok().and_then(|key| Rating::try_from(key.checked_sub(1)?).ok());
        if let Some(rating) = rating {
            cx.stop_propagation();
            self.rate(rating, window, cx);
        }
    }

    /// When the answer shows itself, and how much time is left.
    fn timer(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let name = |delay: u32| if delay == 0 { "Off".to_owned() } else { format!("{delay} s") };
        let entries = DELAYS.map(|delay| {
            let view = cx.weak_entity();
            item(name(delay), move |_, cx| drop(view.update(cx, |deck, cx| deck.set_delay(delay, cx))))
                .chosen(delay == self.delay)
                .into()
        });
        let trigger = button("reveal after", format!("Reveal: {}", name(self.delay)))
            .ghost()
            .small()
            .glyph(Glyph::Clock)
            .after(Glyph::Chev);
        let is_counting = self.delay > 0 && !self.is_revealed;
        let seconds = self.left.as_millis().div_ceil(1000);
        let label = if self.is_paused { "Resume reveal timer" } else { "Pause reveal timer" };
        div()
            .flex()
            .items_center()
            .gap(rem(0.25))
            .child(menu("reveal menu", "Show the answer by itself", trigger, entries).to_the_right())
            .child(div().flex_1())
            .children(is_counting.then(|| {
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.25))
                    .child(div().flex().w(rem(2.3)).child(meter(
                        "Time until the answer",
                        self.left.as_secs_f32(),
                        self.delay as f32,
                        of.ink_soft,
                        cx,
                    )))
                    .child(fact(format!("{seconds} s"), cx).min_w(rem(1.1)))
                    .child(
                        icon_button("pause", if self.is_paused { Glyph::Play } else { Glyph::Pause }, label)
                            .small()
                            .on_click(cx.listener(|deck, _, _, cx| {
                                deck.is_paused = !deck.is_paused;
                                cx.notify();
                            })),
                    )
            }))
    }

    fn face(&self, card: &Card, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let (above, below, label, text) = if self.is_revealed {
            ("Answer", "Tap to see the prompt", "Hide answer", &card.back)
        } else {
            ("Recall the answer", "Reveal · Space", "Reveal answer", &card.front)
        };
        let id = SharedString::from(format!("{above} {}", card.id));
        let small = |words: &'static str| div().mono(0.5, cx).text_color(of.ink_soft).child(words);
        // A screen reader hears the words, and not only the name of the button.
        let face = named("face", Role::Status, one_line(text)).max_w_full().child(
            still_prose(id, text.clone(), cx)
                .selectable(false)
                .font_family(cx.look().fonts.reading.clone())
                .font_weight(dress::MEDIUM)
                .text_size(rem(0.86))
                .line_height(relative(1.4))
                .on_link_click(|_, _, _, _| {}),
        );
        // The first card stands there with the rest of the lesson. The next ones come because the learner goes on.
        let is_news = self.is_revealed || !self.ratings.is_empty();
        let face = if is_news { face.aloud().into_any_element() } else { face.into_any_element() };
        div().relative().child(
            base::Button::new(ElementId::Name(format!("card {}", self.deck.id).into()))
                .accessibility_label(label)
                .disabled(!self.is_in_play())
                .track_focus(&self.card)
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(rem(0.42))
                .w_full()
                .min_h(rem(5.0))
                .p(rem(0.65))
                .bg(of.paper_deep)
                .cursor_pointer()
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(cx.listener(|deck, _, window, cx| deck.turn(window, cx)))
                .child(small(above))
                .child(face)
                .child(
                    div()
                        .group(glyph::HOST)
                        .flex()
                        .items_center()
                        .gap(rem(0.2))
                        .text_color(of.ink_soft)
                        .child(icon(Glyph::Refresh).size(14.0))
                        .child(small(below)),
                ),
        )
    }

    fn rating_buttons(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_ready = self.is_revealed && self.is_in_play();
        let buttons = RATINGS.iter().enumerate().map(|(place, (rating, label, glyph))| {
            let rating = *rating;
            let days = review(rating, "2026-01-01T00:00:00.000Z").map_or(0.0, |(days, _)| days);
            let interval = format_interval(days).unwrap_or_default();
            base::Button::new(("rating", place))
                .accessibility_label(format!("{label}, back in {interval}"))
                .disabled(!is_ready)
                .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
                .group(glyph::HOST)
                .flex()
                .flex_col()
                .flex_1()
                .items_center()
                .gap(rem(0.1))
                .p(rem(0.25))
                .ui(0.6, cx)
                .when(place > 0, |this| this.border_l_1().border_color(of.line_soft))
                .cursor_pointer()
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(cx.listener(move |deck, _, window, cx| deck.rate(rating, window, cx)))
                .child(icon(*glyph).size(14.0))
                .child(*label)
                .child(div().mono(0.5, cx).text_color(of.ink_soft).child(interval))
                .child(key((place + 1).to_string(), cx))
        });
        named("ratings", Role::Group, "Rate your recall").flex().children(buttons.collect::<Vec<_>>())
    }

    fn end(&self, count: usize, cx: &mut Context<Self>) -> AnyElement {
        let cards = if count == 1 { "card" } else { "cards" };
        finished("Deck complete", format!("Session complete. {count} {cards} reviewed."), cx).into_any_element()
    }
}

/// What a rating does to a new card: when it comes back, and how easy it is then.
fn review(rating: Rating, now: &str) -> Option<(f64, f64)> {
    let review = CardState::new(now).ok()?.review(rating, now).ok()?;
    Some((review.applied_interval_days, review.next.ease))
}

impl Working for DeckView {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        self.reviewed = reviewed(&self.deck, known);
        self.is_refused = self.reviewed.is_none() && self.handed_in.is_some();
        if self.reviewed.is_some() {
            self.handed_in = None;
        }
        cx.notify();
    }
}

impl Render for DeckView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let count = self.deck.cards.len();
        let card = frame(Glyph::Layers, "Flashcards").title(self.deck.title.clone());
        let id = ElementId::Name(format!("deck {}", self.deck.id).into());
        let table = |card: frame::Frame, cx: &mut Context<Self>| -> Named {
            named(id, Role::Group, self.deck.title.clone()).on_key_down(cx.listener(Self::press)).child(card)
        };
        if let Some(reviewed) = self.reviewed {
            let end = self.end(reviewed, cx);
            return table(card.child(end), cx);
        }
        // The last card stays on the table while the round is being saved.
        let Some(shown) = self.deck.cards.get(self.place).or(self.deck.cards.last()).cloned() else {
            return table(card.child(hint("There are no cards here.", cx)), cx);
        };
        let position = (self.place + 1).min(count);
        let remark = match self.ratings.last() {
            Some(last) if !self.is_revealed && last.rating < 2 => Some("Marked for more practice. Keep going."),
            Some(_) if !self.is_revealed => Some("Got it. On to the next."),
            _ => None,
        };
        let is_marked = self.marked.contains(&shown.id);
        let card = card
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.5))
                    .child(meter("Card position", position as f32, count as f32, of.ink, cx))
                    .child(fact(format!("{position} of {count}"), cx).flex_none()),
            )
            .child(self.timer(cx))
            .child(self.face(&shown, cx));
        let card = if self.is_refused {
            let again = button("save deck", "Retry save deck").primary().small();
            card.child(hint("Final rating is ready to retry.", cx))
                .child(div().flex().child(again.on_click(cx.listener(|deck, _, _, cx| deck.finish(cx)))))
        } else {
            card.child(self.rating_buttons(cx)).children(remark.map(|remark| hint(remark, cx)))
        };
        let card = card
            .children(self.problem.clone().map(|problem| hint(problem, cx).text_color(of.red)))
            .footer(
                icon_button("keep card", Glyph::Bookmark, "Keep this card")
                    .small()
                    .pressed(is_marked)
                    .on_click(cx.listener(|deck, _, _, cx| deck.mark(cx))),
            )
            .footer(div().flex_1())
            .footer(fact(
                if self.is_revealed { "How easily did it come to you?" } else { "Think first, then reveal" },
                cx,
            ));
        table(card, cx).min_w(px(0.0))
    }
}
