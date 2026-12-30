//! All decks: finding one, making one, and taking them in and out of a file.

use gpui::{
    AnyElement, AppContext as _, Context, Entity, IntoElement, Render, Window, base,
    component::input::{InputEvent, InputState},
    div,
    prelude::*,
    relative,
};
use keating_contracts::{learning::cards::Deck, text::collapse};
use keating_frame::everywhere;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, dress, empty, heading, icon, rem, search_field, words,
};

use crate::{
    DECK, DECKS, ROUND,
    desk::Desk,
    facts::{Closed, FactsForm},
    parts::{self, count, until},
    screen::show,
    transfer::{self, Format},
};

pub struct Decks {
    desk: Entity<Desk>,
    search: Entity<InputState>,
    form: Option<Entity<FactsForm>>,
}

impl Decks {
    pub fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Find a deck or a card"));
        cx.subscribe(&search, |_, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        Self { desk, search, form: None }
    }

    fn make(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let form = cx.new(|cx| FactsForm::new(self.desk.clone(), None, window, cx));
        let before = window.focused(cx);
        cx.subscribe_in(&form, window, move |decks, _, Closed(id), window, cx| {
            decks.form = None;
            match (id, &before) {
                (Some(id), _) => show(format!("{DECK}/{id}"), window, cx),
                (None, Some(before)) => window.focus(before, cx),
                (None, None) => {}
            }
            cx.notify();
        })
        .detach();
        self.form = Some(form);
        cx.notify();
    }

    fn row(&self, deck: &Deck, now: i64, index: usize, cx: &Context<Self>) -> AnyElement {
        let of = cx.colours();
        let stats = deck.stats(now);
        let mut facts = vec![count(stats.total, "card")];
        facts.extend((stats.due_now > 0).then(|| format!("{} due now", stats.due_now)));
        facts.extend((stats.fresh > 0).then(|| format!("{} new", stats.fresh)));
        let paused = deck.cards.iter().filter(|card| card.srs.is_paused()).count();
        facts.extend((paused > 0).then(|| format!("{paused} paused")));
        let next = deck.next_due().filter(|next| *next > now);
        facts.extend(next.map(|next| format!("next card {}", until(next, now))));
        let facts = facts.join(" · ");
        let about = [deck.description.as_deref().unwrap_or_default(), &deck.topic];
        let about = about.into_iter().find(|about| !about.is_empty() && *about != deck.title).map(collapse);
        let about = about.unwrap_or_default();
        let (open, start) = (format!("{DECK}/{}", deck.id), format!("{ROUND}/{}", deck.id));
        let review = (stats.due_now > 0).then(|| {
            button(("review", index), "Review")
                .small()
                .glyph(Glyph::Play)
                .on_click(move |_, window, cx| show(start.clone(), window, cx))
        });
        div()
            .flex()
            .items_center()
            .gap(rem(0.4))
            .pr(rem(0.6))
            .when(index > 0, |this| this.border_t_1().border_color(of.line))
            .child(
                base::Button::new(("deck", index))
                    .accessibility_label(parts::sentences([deck.title.as_str(), &facts, &about]))
                    .flex_1()
                    .min_w_0()
                    .flex_col()
                    .items_start()
                    .gap(rem(0.1))
                    .px(rem(0.65))
                    .py(rem(0.5))
                    .line_height(relative(1.45))
                    .cursor_pointer()
                    .hover(|style| style.bg(of.wash))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_click(move |_, window, cx| show(open.clone(), window, cx))
                    .child(
                        div().w_full().truncate().ui(0.7212, cx).font_weight(dress::SEMIBOLD).child(deck.title.clone()),
                    )
                    .children(
                        (!about.is_empty())
                            .then(|| div().w_full().truncate().ui(0.5769, cx).text_color(of.ink_soft).child(about)),
                    )
                    .child(div().mono(0.4808, cx).text_color(of.ink_faint).child(facts)),
            )
            .children(review)
            .into_any_element()
    }

    fn list(&self, cx: &Context<Self>) -> AnyElement {
        let desk = self.desk.read(cx);
        let typed = collapse(&self.search.read(cx).value()).to_lowercase();
        let mut shown: Vec<&Deck> = desk.decks.iter().filter(|deck| finds(deck, &typed)).collect();
        // What waits comes first, then what was used last.
        shown.sort_by_key(|deck| (deck.stats(desk.now).due_now == 0, std::cmp::Reverse(deck.updated_at)));
        if desk.decks.is_empty() {
            return empty("No decks yet")
                .glyph(Glyph::Layers)
                .sentence("Make a deck of your own, import one from Anki, or ask for flashcards in a lesson.")
                .into_any_element();
        }
        if shown.is_empty() {
            return empty("No deck or card says that").sentence("Try another word from it.").into_any_element();
        }
        let rows = shown.iter().enumerate().map(|(index, deck)| self.row(deck, desk.now, index, cx));
        parts::panel(cx).children(rows).into_any_element()
    }
}

/// Whether every word is somewhere in the deck: its name, its topic, or one of its cards.
fn finds(deck: &Deck, typed: &str) -> bool {
    let has = |text: &str, word: &str| text.to_lowercase().contains(word);
    typed.split(' ').all(|word| {
        has(&deck.title, word)
            || has(&deck.topic, word)
            || deck.cards.iter().any(|card| has(&card.front, word) || has(&card.back, word))
    })
}

/// The learner's decks as files.
pub fn your_data(desk: &Entity<Desk>, cx: &gpui::App) -> impl IntoElement + use<> {
    let of = cx.colours();
    let read = desk.read(cx);
    let (is_busy, is_empty) = (read.is_busy, read.decks.iter().all(|deck| deck.cards.is_empty()));
    let export = |id: &'static str, label: &'static str, format: Format| {
        let desk = desk.clone();
        button(id, label).ghost().disabled(is_busy || is_empty).on_click(move |_, _, cx| {
            transfer::export(&desk, None, format, cx);
        })
    };
    let from = desk.clone();
    div()
        .flex()
        .flex_col()
        .gap(rem(0.4))
        .pt(rem(0.6))
        .border_t_1()
        .border_color(of.line)
        .child(heading(2, "Your data", cx).ui(0.7212, cx))
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap(rem(0.35))
                .child(
                    button("import", if is_busy { "Working…" } else { "Import Anki" })
                        .glyph(Glyph::Import)
                        .disabled(is_busy)
                        .on_click(move |_, _, cx| transfer::choose_and_import(&from, cx)),
                )
                .child(export("export", "Export .apkg", Format::Package).glyph(Glyph::Export))
                .child(export("export-text", "TSV fallback", Format::Text)),
        )
        .child(
            div()
                .flex()
                .items_start()
                .gap(rem(0.25))
                .text_color(of.ink_soft)
                .child(div().flex_none().mt(gpui::px(2.0)).child(icon(Glyph::Info).size(13.0)))
                .child(
                    words(
                        "Anki imports are read on this computer, and you can drop the file anywhere on this page. \
                         Templates never execute, and media is left out of Keating’s text-first reviews.",
                    )
                    .max_w(rem(32.0))
                    .ui(0.5769, cx)
                    .line_height(relative(1.45)),
                ),
        )
}

impl Render for Decks {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let bar = app_bar("Coming up").child(everywhere(cx));
        let page = parts::page(DECKS, &self.desk, cx);
        let page = match parts::not_read(&self.desk, cx) {
            Some(waiting) => page.child(waiting),
            None => page
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(rem(0.5))
                        .child(div().flex_1().min_w_0().child(search_field("Find a deck or a card", &self.search)))
                        .child(
                            button("new-deck", "New deck")
                                .primary()
                                .glyph(Glyph::Plus)
                                .on_click(cx.listener(|decks, _, window, cx| decks.make(window, cx))),
                        ),
                )
                .child(self.list(cx))
                .child(your_data(&self.desk, cx)),
        };
        let whole =
            div().size_full().flex().flex_col().child(bar).child(parts::tabs(DECKS, &self.desk, cx)).child(page);
        parts::takes_files(whole, &self.desk, cx).children(parts::notice(&self.desk, cx)).children(self.form.clone())
    }
}
