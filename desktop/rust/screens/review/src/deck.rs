//! One deck: looking through its cards, finding one, changing it, and what the
//! deck itself is called.

use std::{collections::HashMap, ops::Range};

use gpui::{
    AnyElement, AppContext as _, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, ListSizingBehavior, Render,
    ScrollStrategy, SharedString, UniformListScrollHandle, WeakEntity, Window, base,
    component::input::{InputEvent, InputState},
    div,
    prelude::*,
    relative, uniform_list,
};
use keating_contracts::{
    learning::cards::{Card, NEVER_DUE},
    srs::format_due,
    text::collapse,
};
use keating_frame::{ActiveKeating as _, Place, leave, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, app_bar, button, choice, confirm, dress, empty, icon, icon_button, item,
    key, menu, rem, search_field, segmented, words,
};

use crate::{
    DECKS, ROUND, SCREEN, bookmarks,
    card_text::plain,
    desk::Desk,
    editor::{self, Editor},
    edits,
    facts::{self, FactsForm},
    parts::{self, count},
    screen::show,
    transfer::{self, Format},
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Filter {
    All,
    Due,
    New,
    Bookmarked,
}

/// What lies over the page.
enum Over {
    Editor(Entity<Editor>),
    Facts(Entity<FactsForm>),
    RemoveCard(String),
    RemoveDeck,
}

pub struct DeckView {
    desk: Entity<Desk>,
    id: String,
    search: Entity<InputState>,
    filter: Filter,
    marked: Vec<String>,
    over: Option<Over>,
    /// Where the keyboard was before that.
    before: Option<FocusHandle>,
    /// Where the keyboard can be, for each card that has been on the page.
    places: HashMap<String, FocusHandle>,
    list: UniformListScrollHandle,
}

impl DeckView {
    pub fn new(desk: Entity<Desk>, id: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Find a card"));
        cx.subscribe(&search, |_, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        let marked = bookmarks::all(cx);
        let list = UniformListScrollHandle::new();
        Self { desk, id, search, filter: Filter::All, marked, over: None, before: None, places: HashMap::new(), list }
    }

    fn passes(&self, filter: Filter, card: &Card, now: i64) -> bool {
        match filter {
            Filter::All => true,
            Filter::Due => card.srs.is_due(now),
            Filter::New => card.srs.reps == 0,
            Filter::Bookmarked => self.marked.contains(&card.id),
        }
    }

    /// The cards on the page, in the order of the deck.
    fn shown(&self, cx: &Context<Self>) -> Vec<Card> {
        let desk = self.desk.read(cx);
        let typed = collapse(&self.search.read(cx).value()).to_lowercase();
        let finds = |card: &Card| {
            let texts = [plain(&card.front), plain(&card.back), card.tags.iter().flatten().cloned().collect()];
            let text = texts.join(" ").to_lowercase();
            typed.split(' ').all(|word| text.contains(word))
        };
        let cards = desk.deck(&self.id).map_or(&[][..], |deck| &deck.cards);
        cards.iter().filter(|card| self.passes(self.filter, card, desk.now) && finds(card)).cloned().collect()
    }

    fn put_over(&mut self, over: Over, window: &Window, cx: &mut Context<Self>) {
        self.before = window.focused(cx);
        self.over = Some(over);
        cx.notify();
    }

    fn take_off(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.over = None;
        if let Some(before) = self.before.take() {
            window.focus(&before, cx);
        }
        cx.notify();
    }

    fn edit(&mut self, card: Option<Card>, window: &mut Window, cx: &mut Context<Self>) {
        let editor = cx.new(|cx| Editor::new(self.desk.clone(), self.id.clone(), card, window, cx));
        cx.subscribe_in(&editor, window, |view, _, _: &editor::Closed, window, cx| view.take_off(window, cx)).detach();
        self.put_over(Over::Editor(editor), window, cx);
    }

    fn rename(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let deck = self.desk.read(cx).deck(&self.id).cloned();
        let form = cx.new(|cx| FactsForm::new(self.desk.clone(), deck.as_ref(), window, cx));
        cx.subscribe_in(&form, window, |view, _, _: &facts::Closed, window, cx| view.take_off(window, cx)).detach();
        self.put_over(Over::Facts(form), window, cx);
    }

    fn mark(&mut self, card: &str, cx: &mut Context<Self>) {
        let saving = bookmarks::toggle(&mut self.marked, card, cx);
        let desk = self.desk.clone();
        cx.spawn(async move |_, cx| {
            if let Err(failure) = saving.await {
                desk.update(cx, |desk, cx| {
                    desk.complain(sentence(failure, "This bookmark was not saved. Try again."), cx);
                });
            }
        })
        .detach();
        cx.notify();
    }

    fn remove_card(&mut self, card: String, window: &mut Window, cx: &mut Context<Self>) {
        // The keyboard goes to the card beside it.
        let shown = self.shown(cx);
        let place = shown.iter().position(|known| known.id == card).unwrap_or(0);
        let beside = shown.get(place + 1).or_else(|| shown.get(place.checked_sub(1)?)).map(|card| card.id.clone());
        let (store, deck) = (cx.keating().store.clone(), self.id.clone());
        let removing = work(async move { edits::remove_card(&store.learning().at_once(), &deck, &card).await }, cx);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let removed = removing.await;
            this.update_in(cx, |view, window, cx| {
                if let Some(place) = beside.and_then(|id| view.places.get(&id)).filter(|_| removed.is_ok()) {
                    window.focus(place, cx);
                }
                view.desk.update(cx, |desk, cx| match removed {
                    Ok(()) => desk.say("Card deleted.", cx),
                    Err(failure) => {
                        desk.complain(sentence(failure, "This card could not be deleted. Try again."), cx);
                    }
                });
            })
            .ok();
        })
        .detach();
    }

    fn remove_deck(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (store, id) = (cx.keating().store.clone(), self.id.clone());
        let title = self.desk.read(cx).deck(&id).map(|deck| deck.title.clone()).unwrap_or_default();
        let removing = work(async move { edits::remove_deck(&store.learning().at_once(), &id).await }, cx);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let removed = removing.await;
            this.update_in(cx, |view, window, cx| {
                let is_gone = removed.is_ok();
                view.desk.update(cx, |desk, cx| match removed {
                    Ok(()) => desk.say(format!("{title} deleted."), cx),
                    Err(failure) => {
                        desk.complain(sentence(failure, "This deck could not be deleted. Try again."), cx);
                    }
                });
                if is_gone {
                    leave(Place::new(SCREEN.path, DECKS), window, cx);
                }
            })
            .ok();
        })
        .detach();
    }

    fn export(&mut self, format: Format, cx: &mut Context<Self>) {
        transfer::export(&self.desk, Some(&self.id), format, cx);
    }

    fn press(&mut self, card: &Card, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let pressed = &event.keystroke;
        if pressed.modifiers.modified() {
            return;
        }
        let shown = self.shown(cx);
        let index = shown.iter().position(|known| known.id == card.id).unwrap_or(0);
        let next = match pressed.key.as_str() {
            "up" => index.checked_sub(1),
            "down" => Some(index + 1),
            "home" => Some(0),
            "end" => shown.len().checked_sub(1),
            "delete" => {
                self.put_over(Over::RemoveCard(card.id.clone()), window, cx);
                None
            }
            "b" => {
                self.mark(&card.id, cx);
                None
            }
            _ => return,
        };
        cx.stop_propagation();
        if let Some((index, next)) = next.and_then(|index| Some((index, shown.get(index)?))) {
            self.list.scroll_to_item(index, ScrollStrategy::Nearest);
            let place = self.place(&next.id, cx);
            window.focus(&place, cx);
            cx.notify();
        }
    }

    fn place(&mut self, card: &str, cx: &mut Context<Self>) -> FocusHandle {
        self.places.entry(card.to_owned()).or_insert_with(|| cx.focus_handle()).clone()
    }

    fn row(&mut self, card: &Card, position: (usize, usize), now: i64, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let place = self.place(&card.id, cx);
        let is_marked = self.marked.contains(&card.id);
        let (index, total) = position;
        let (front, back) = (plain(&card.front), plain(&card.back));
        let due = if card.srs.due_at >= NEVER_DUE {
            "not due".to_owned()
        } else if card.srs.reps == 0 && card.srs.last_reviewed_at == 0 {
            "new".to_owned()
        } else {
            format_due(card.srs.due_at, now)
        };
        let due_colour = if card.srs.is_due(now) { of.green_deep } else { of.ink_faint };
        let tags = card.tags.iter().flatten().take(2).cloned().collect::<Vec<_>>().join(" · ");
        let name = {
            let mark = if is_marked { "Bookmarked" } else { "" };
            let due = if due == "now" { "due now" } else { &due };
            parts::sentences([front.as_str(), &back, due, mark, &format!("Card {} of {total}", index + 1)])
        };
        let (pressed, edited) = (card.clone(), card.clone());
        let view = cx.weak_entity();
        let ways = {
            let (card, id) = (card.clone(), card.id.clone());
            let (for_edit, for_mark, for_removal) = (view.clone(), view.clone(), view);
            let marked = id.clone();
            [
                Entry::from(
                    item("Edit", move |window, cx| {
                        for_edit.update(cx, |view, cx| view.edit(Some(card.clone()), window, cx)).ok();
                    })
                    .glyph(Glyph::Edit),
                ),
                Entry::from(
                    item(if is_marked { "Remove bookmark" } else { "Bookmark card" }, move |_, cx| {
                        for_mark.update(cx, |view, cx| view.mark(&marked, cx)).ok();
                    })
                    .glyph(Glyph::Bookmark),
                ),
                Entry::from(
                    item("Delete", move |window, cx| {
                        for_removal.update(cx, |view, cx| view.put_over(Over::RemoveCard(id.clone()), window, cx)).ok();
                    })
                    .glyph(Glyph::Trash),
                ),
            ]
        };
        div()
            .relative()
            .h(rem(2.3))
            .w_full()
            .border_b_1()
            .border_color(of.line)
            .child(
                base::Button::new(SharedString::from(format!("card {}", card.id)))
                    .accessibility_label(name)
                    .track_focus(&place)
                    .on_key_down(cx.listener(move |view, event, window, cx| view.press(&pressed, event, window, cx)))
                    .on_click(cx.listener(move |view, _, window, cx| view.edit(Some(edited.clone()), window, cx)))
                    .size_full()
                    .flex()
                    .items_center()
                    .gap(rem(0.6))
                    .pl(rem(0.65))
                    .pr(rem(2.0))
                    .line_height(relative(1.45))
                    .cursor_pointer()
                    .hover(|style| style.bg(of.wash))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .items_start()
                            .child(div().w_full().truncate().text_left().font_weight(dress::SEMIBOLD).child(front))
                            .child(
                                div()
                                    .w_full()
                                    .truncate()
                                    .text_left()
                                    .ui(0.5769, cx)
                                    .text_color(of.ink_soft)
                                    .child(back),
                            ),
                    )
                    .children(is_marked.then(|| div().flex_none().child(icon(Glyph::Bookmark).size(13.0).lit(true))))
                    .children((!tags.is_empty()).then(|| {
                        div()
                            .flex_none()
                            .max_w(rem(7.0))
                            .truncate()
                            .mono(0.4567, cx)
                            .text_color(of.ink_soft)
                            .child(tags)
                    }))
                    .child(
                        div()
                            .flex_none()
                            .min_w(rem(1.8))
                            .text_right()
                            .mono(0.4808, cx)
                            .text_color(due_colour)
                            .child(due),
                    ),
            )
            .child(
                div().absolute().top(rem(0.55)).right(rem(0.4)).child(menu(
                    SharedString::from(format!("card menu {}", card.id)),
                    "What to do with this card",
                    icon_button(
                        SharedString::from(format!("card more {}", card.id)),
                        Glyph::More,
                        "Edit, bookmark or delete",
                    )
                    .small(),
                    ways,
                )),
            )
            .into_any_element()
    }

    /// What the deck is, and the buttons for it.
    fn top(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let desk = self.desk.read(cx);
        let (deck, now) = (desk.deck(&self.id)?, desk.now);
        let stats = deck.stats(now);
        let counts = [Filter::All, Filter::Due, Filter::New, Filter::Bookmarked]
            .map(|filter| (filter, deck.cards.iter().filter(|card| self.passes(filter, card, now)).count()));
        let choices = counts.map(|(filter, count)| {
            let name = match filter {
                Filter::All => "All",
                Filter::Due => "Due",
                Filter::New => "New",
                Filter::Bookmarked => "Bookmarked",
            };
            choice(filter, format!("{name} ({count})"))
        });
        let growth = [(stats.learning, "learning"), (stats.review, "in review"), (stats.mature, "over three months")];
        let growth: Vec<_> =
            growth.iter().filter(|(count, _)| *count > 0).map(|(count, name)| format!("{count} {name}")).collect();
        let mut facts = vec![count(stats.total, "card")];
        facts.extend(growth);
        let about = deck.description.clone().filter(|about| !about.is_empty());
        let start = format!("{ROUND}/{}", self.id);
        let view = cx.weak_entity();
        Some(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.55))
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.5))
                        .child(
                            div()
                                .flex_1()
                                .min_w(rem(14.0))
                                .children(about.map(|about| {
                                    words(about).ui(0.625, cx).line_height(relative(1.45)).text_color(of.ink_soft)
                                }))
                                .child(words(facts.join(" · ")).mono(0.4808, cx).text_color(of.ink_faint)),
                        )
                        .child(
                            button("add-card", "Add card")
                                .glyph(Glyph::Plus)
                                .on_click(cx.listener(|view, _, window, cx| view.edit(None, window, cx))),
                        )
                        .child(
                            button(
                                "review-deck",
                                match stats.due_now {
                                    0 => "Nothing is due".to_owned(),
                                    due => format!("Review {}", count(due, "card")),
                                },
                            )
                            .primary()
                            .glyph(Glyph::Play)
                            .disabled(stats.due_now == 0)
                            .on_click(move |_, window, cx| show(start.clone(), window, cx)),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(rem(0.5))
                        .child(div().flex_1().min_w(rem(9.0)).child(search_field("Find a card", &self.search)))
                        .child(segmented("filter", "Which cards", choices, self.filter, move |filter, _, cx| {
                            view.update(cx, |view, cx| {
                                view.filter = filter;
                                cx.notify();
                            })
                            .ok();
                        })),
                )
                .into_any_element(),
        )
    }

    fn cards(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let desk = self.desk.read(cx);
        let (now, has_cards) = (desk.now, desk.deck(&self.id).is_some_and(|deck| !deck.cards.is_empty()));
        let shown = self.shown(cx);
        let total = shown.len();
        if total == 0 {
            return if has_cards {
                empty("No card here says that").sentence("Try another word, or look at all cards.").into_any_element()
            } else {
                empty("This deck is empty")
                    .glyph(Glyph::Layers)
                    .sentence("Add a card with one question on its front and one answer on its back.")
                    .into_any_element()
            };
        }
        let rows = cx.processor(move |view: &mut Self, range: Range<usize>, _, cx| {
            range.map(|index| view.row(&shown[index], (index, total), now, cx)).collect::<Vec<_>>()
        });
        // As high as its cards, and no higher than the window.
        let list = uniform_list("cards", total, rows).track_scroll(&self.list);
        div()
            .flex()
            .flex_col()
            .min_h_0()
            .framed(of.line)
            .bg(of.card)
            .child(list.with_sizing_behavior(ListSizingBehavior::Infer).min_h_0())
            .into_any_element()
    }

    fn bar(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let deck = self.desk.read(cx).deck(&self.id);
        let title = deck.map_or_else(|| "Deck".to_owned(), |deck| deck.title.clone());
        let topic = deck.map(|deck| deck.topic.clone()).filter(|topic| *topic != title);
        let (has_cards, exists) = (deck.is_some_and(|deck| !deck.cards.is_empty()), deck.is_some());
        let act = |act: fn(&mut Self, &mut Window, &mut Context<Self>)| {
            let view = cx.weak_entity();
            move |window: &mut Window, cx: &mut gpui::App| {
                view.update(cx, |view, cx| act(view, window, cx)).ok();
            }
        };
        let ways = [
            Entry::from(item("Rename", act(|view, window, cx| view.rename(window, cx))).glyph(Glyph::Edit)),
            Entry::from(
                item("Export .apkg", act(|view, _, cx| view.export(Format::Package, cx)))
                    .glyph(Glyph::Export)
                    .disabled(!has_cards),
            ),
            Entry::from(
                item("Export TSV", act(|view, _, cx| view.export(Format::Text, cx)))
                    .glyph(Glyph::Doc)
                    .disabled(!has_cards),
            ),
            Entry::Line,
            Entry::from(
                item("Delete deck", act(|view, window, cx| view.put_over(Over::RemoveDeck, window, cx)))
                    .glyph(Glyph::Trash),
            ),
        ];
        app_bar(title)
            .map(|bar| if let Some(topic) = topic { bar.subtitle(topic) } else { bar })
            .start(icon_button("back", Glyph::Left, "Back to the decks").on_click(|_, window, cx| {
                leave(Place::new(SCREEN.path, DECKS), window, cx);
            }))
            .children(exists.then(|| {
                menu(
                    "deck-menu",
                    "What to do with this deck",
                    icon_button("deck-more", Glyph::More, "Rename, export or delete"),
                    ways,
                )
            }))
    }

    fn over(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let view = cx.weak_entity();
        Some(match self.over.as_ref()? {
            Over::Editor(editor) => editor.clone().into_any_element(),
            Over::Facts(form) => form.clone().into_any_element(),
            Over::RemoveCard(id) => {
                let card = self.desk.read(cx).deck(&self.id)?.cards.iter().find(|card| card.id == *id)?;
                let question = format!("“{}” and its review dates will be gone.", short(&plain(&card.front)));
                let id = id.clone();
                confirm("remove-card", "Delete this card?", question, "Delete", move |is_sure, window, cx| {
                    view.update(cx, |view, cx| {
                        view.take_off(window, cx);
                        if is_sure {
                            view.remove_card(id.clone(), window, cx);
                        }
                    })
                    .ok();
                })
                .into_any_element()
            }
            Over::RemoveDeck => {
                let deck = self.desk.read(cx).deck(&self.id)?;
                let question = format!(
                    "“{}” with its {} and their review dates will be gone. What you reviewed stays in your record.",
                    deck.title,
                    count(deck.cards.len(), "card")
                );
                confirm("remove-deck", "Delete this deck?", question, "Delete", move |is_sure, window, cx| {
                    view.update(cx, |view, cx| {
                        view.take_off(window, cx);
                        if is_sure {
                            view.remove_deck(window, cx);
                        }
                    })
                    .ok();
                })
                .into_any_element()
            }
        })
    }
}

fn short(text: &str) -> String {
    if text.chars().count() <= 80 {
        text.to_owned()
    } else {
        format!("{}…", text.chars().take(79).collect::<String>())
    }
}

impl Render for DeckView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_there = self.desk.read(cx).deck(&self.id).is_some();
        let content = match parts::not_read(&self.desk, cx) {
            Some(waiting) => waiting,
            None if !is_there => empty("This deck is gone")
                .sentence("It was deleted. The other decks are one step back.")
                .into_any_element(),
            None => {
                let (top, cards) = (self.top(cx), self.cards(cx));
                let keys = div()
                    .flex()
                    .flex_none()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.15))
                    .mono(0.4808, cx)
                    .text_color(of.ink_faint)
                    .children(["↑", "↓"].map(|name| key(name, cx)))
                    .child(div().mr(rem(0.5)).child("to choose"))
                    .child(key("Enter", cx))
                    .child(div().mr(rem(0.5)).child("to edit"))
                    .child(key("B", cx))
                    .child(div().mr(rem(0.5)).child("to bookmark"))
                    .child(key("Del", cx))
                    .child("to delete");
                div()
                    .size_full()
                    .flex()
                    .flex_col()
                    .gap(rem(0.55))
                    .children(top)
                    .child(cards)
                    .child(keys)
                    .into_any_element()
            }
        };
        let page = div()
            .flex_1()
            .min_h_0()
            .w_full()
            .max_w(rem(58.0))
            .mx_auto()
            .px(rem(1.0))
            .pt(rem(0.8))
            .pb(rem(0.6))
            .ui(0.625, cx)
            .line_height(relative(1.45))
            .child(content);
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(self.bar(cx))
            .child(page)
            .children(parts::notice(&self.desk, cx))
            .children(self.over(cx))
    }
}
