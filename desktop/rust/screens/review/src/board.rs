//! The board of what is coming: three lanes, by what matters most to the
//! learner. Moving an entry changes what matters, and no date.

use std::collections::HashMap;

use gpui::{
    AnyElement, Context, Entity, FocusHandle, IntoElement, KeyDownEvent, Render, Role, SharedString, WeakEntity,
    Window, div, prelude::*, px, relative,
};
use keating_contracts::{
    learning::queue::{Item, Priority, Source, Target},
    srs::format_due,
};
use keating_frame::{ActiveKeating as _, Draft, Lessons, Place, go, models, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Entry, Glyph, button, choice, dress, empty, heading, icon, item, key, menu, named,
    rem, segmented, words,
};

use crate::{
    CHECK, DECK, ROUND,
    desk::Desk,
    parts::{self, count},
    screen::show,
};

/// The place of a lesson that begins.
const NEW: &str = "new";
/// Below this width, in pixels of the usual text size, one lane is shown at a time.
const NARROW: f32 = 700.0;

pub struct Board {
    desk: Entity<Desk>,
    /// The lane that a narrow window shows.
    lane: Priority,
    places: HashMap<String, FocusHandle>,
}

/// What a lane is called, and what belongs into it.
fn lane_names(lane: Priority) -> (&'static str, &'static str) {
    match lane {
        Priority::Focus => ("Focus", "What matters most now"),
        Priority::Maintain => ("Maintain", "Keep knowledge available"),
        Priority::Low => ("Low priority", "Keep visible, spend less time"),
    }
}

/// An entry on its way to another lane.
#[derive(Clone)]
struct Moving {
    item: Item,
}

impl Render for Moving {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        div()
            .flex()
            .items_center()
            .gap(rem(0.3))
            .p(rem(0.45))
            .framed(of.line_strong)
            .raised(cx)
            .bg(of.card)
            .text_color(of.ink)
            .ui(0.625, cx)
            .font_weight(dress::SEMIBOLD)
            .child(icon(Glyph::Grip))
            .child(self.item.title.clone())
    }
}

impl Board {
    pub fn new(desk: Entity<Desk>, cx: &mut Context<Self>) -> Self {
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        Self { desk, lane: Priority::Focus, places: HashMap::new() }
    }

    /// Puts an entry into a lane. The learner's word counts from then on, also where Keating suggested the same.
    fn put(&mut self, entry: &Item, lane: Priority, cx: &mut Context<Self>) {
        if entry.priority == lane && entry.priority_source == Source::Learner {
            return;
        }
        let (kind, id, title) = (entry.target_type, entry.target_id.clone(), entry.title.clone());
        let store = cx.keating().store.clone();
        let saving = work(async move { store.learning().at_once().prioritize(kind.key(), &id, lane.key()).await }, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let saved = saving.await;
            this.update(cx, |board, cx| {
                if saved.is_ok() {
                    board.lane = lane;
                }
                board.desk.update(cx, |desk, cx| match saved {
                    Ok(()) => desk.say(
                        format!("{title} is now {}. Review dates were not changed.", lane_names(lane).0.to_lowercase()),
                        cx,
                    ),
                    Err(failure) => {
                        desk.complain(sentence(failure, "This entry could not be moved. Try again."), cx);
                    }
                });
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// Does what an entry is there for.
    fn open(entry: &Item, window: &mut Window, cx: &mut gpui::App) {
        match entry.target_type {
            Target::Deck if entry.due_count > 0 => show(format!("{ROUND}/{}", entry.target_id), window, cx),
            Target::Deck => show(format!("{DECK}/{}", entry.target_id), window, cx),
            Target::Verification => show(format!("{CHECK}/{}", entry.target_id), window, cx),
            Target::Topic => practice(&entry.title, window, cx),
        }
    }

    fn complete(&self, entry: &Item, cx: &mut Context<Self>) {
        let (store, id, title) = (cx.keating().store.clone(), entry.target_id.clone(), entry.title.clone());
        let saving = work(async move { store.learning().at_once().complete_check(&id, true).await }, cx);
        let desk = self.desk.clone();
        cx.spawn(async move |_, cx| {
            let saved = saving.await;
            desk.update(cx, |desk, cx| match saved {
                Ok(()) => desk.say(format!("{title} marked complete."), cx),
                Err(failure) => {
                    desk.complain(sentence(failure, "This check could not be marked as complete. Try again."), cx);
                }
            });
        })
        .detach();
    }

    fn press(&mut self, entry: &Item, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let pressed = &event.keystroke;
        let place = self.places.get(&entry.id).cloned();
        // The buttons of an entry answer their own keys.
        if !place.is_some_and(|place| place.is_focused(window)) || pressed.modifiers.control || pressed.modifiers.alt {
            return;
        }
        let queue = &self.desk.read(cx).queue;
        let index = queue.lane(entry.priority).position(|other| other.id == entry.id).unwrap_or(0);
        let lane = Priority::ALL.iter().position(|lane| *lane == entry.priority).unwrap_or(0);
        let beside = |step: isize| lane.checked_add_signed(step).and_then(|lane| Priority::ALL.get(lane)).copied();
        let step = if pressed.key == "left" { -1 } else { 1 };
        let next = match pressed.key.as_str() {
            "left" | "right" if pressed.modifiers.shift => {
                if let Some(lane) = beside(step) {
                    self.put(entry, lane, cx);
                }
                None
            }
            "left" | "right" => beside(step).and_then(|lane| {
                let count = queue.lane(lane).count();
                queue.lane(lane).nth(index.min(count.saturating_sub(1)))
            }),
            "up" => index.checked_sub(1).and_then(|index| queue.lane(entry.priority).nth(index)),
            "down" => queue.lane(entry.priority).nth(index + 1),
            "enter" => {
                Self::open(entry, window, cx);
                None
            }
            _ => return,
        };
        if let Some(next) = next {
            self.lane = next.priority;
            if let Some(place) = self.places.get(&next.id) {
                window.focus(place, cx);
            }
            cx.notify();
        }
        cx.stop_propagation();
    }

    fn entry(&mut self, entry: &Item, position: (usize, usize), cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let now = self.desk.read(cx).now;
        let place = self.places.entry(entry.id.clone()).or_insert_with(|| cx.focus_handle().tab_stop(true)).clone();
        let badge = |glyph: Option<Glyph>, label: String| {
            div()
                .flex()
                .items_center()
                .gap(rem(0.15))
                .mono(0.4808, cx)
                .text_color(of.ink_soft)
                .children(glyph.map(|glyph| icon(glyph).size(11.0)))
                .child(label)
        };
        let due = (entry.target_type == Target::Deck).then(|| match (entry.due_count, entry.next_due_at) {
            (0, None) => "No scheduled cards".to_owned(),
            (0, Some(next)) => format!("Next {}", format_due(next, now)),
            (due, next) => format!("{due} due · {}", next.map_or("now".to_owned(), |next| format_due(next, now))),
        });
        let name = {
            let mut facts = vec![entry.title.clone(), entry.description.clone()];
            facts.extend(due.clone());
            facts.push(format!("about {}", count(entry.estimated_minutes, "minute")));
            facts.join(". ")
        };
        let weak = (!entry.weak_concepts.is_empty()).then(|| {
            let concepts: Vec<_> = entry.weak_concepts.iter().take(2).cloned().collect();
            words(format!("Needs attention: {}", concepts.join(" · ")))
                .border_l_2()
                .border_color(of.amber)
                .pl(rem(0.38))
                .ui(0.5769, cx)
        });
        let id = |kind: &str| SharedString::from(format!("{kind} {}", entry.id));
        let (kept, pressed) = (entry.clone(), entry.clone());
        let action = match entry.target_type {
            Target::Deck if entry.due_count > 0 => Some(("Review this deck", Glyph::Play)),
            Target::Deck => Some(("Look at the cards", Glyph::Layers)),
            Target::Verification => Some(("Answer it", Glyph::Pen)),
            Target::Topic => Some(("Practice in chat", Glyph::Message)),
        };
        let actions = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.25))
            .child(self.priority_menu(entry, cx))
            .children(action.map(|(label, glyph)| {
                button(id("open"), label)
                    .ghost()
                    .small()
                    .glyph(glyph)
                    .on_click(move |_, window, cx| Self::open(&kept, window, cx))
            }))
            .children((entry.target_type == Target::Verification).then(|| {
                let entry = entry.clone();
                button(id("complete"), "Mark checklist complete")
                    .ghost()
                    .small()
                    .glyph(Glyph::Check)
                    .on_click(cx.listener(move |board, _, _, cx| board.complete(&entry, cx)))
            }));
        named(id("entry"), Role::ListItem, name)
            .aria_position_in_set(position.0 + 1)
            .aria_size_of_set(position.1)
            .track_focus(&place)
            .on_key_down(cx.listener(move |board, event, window, cx| board.press(&pressed, event, window, cx)))
            .on_drag(Moving { item: entry.clone() }, |moving, _, _, cx| {
                let moving = moving.clone();
                cx.new(|_| moving)
            })
            .group(keating_kit::glyph::HOST)
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .p(rem(0.35))
            .rounded(rem(0.1923))
            .cursor_grab()
            .hover(|style| style.bg(of.wash))
            .focus_visible(|style| style.inner_focus_line(of.green_deep))
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(rem(0.3))
                    .child(div().flex_none().mt(px(2.0)).text_color(of.ink_faint).child(icon(Glyph::Grip)))
                    .child(
                        div().flex_1().min_w_0().child(heading(3, entry.title.clone(), cx).text_size(rem(0.7))).child(
                            div().ui(0.5769, cx).text_color(of.ink_soft).line_clamp(2).child(entry.description.clone()),
                        ),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap_x(rem(0.5))
                    .gap_y(rem(0.15))
                    .children(due.map(|due| badge(Some(Glyph::Layers), due)))
                    .children((entry.overdue_count > 0).then(|| {
                        badge(Some(Glyph::Alert), format!("{} overdue", entry.overdue_count)).text_color(of.red)
                    }))
                    .child(badge(Some(Glyph::Clock), format!("~{} min", entry.estimated_minutes)))
                    .children(
                        (entry.priority_source == Source::Recommended)
                            .then(|| badge(None, "Keating suggested".to_owned())),
                    ),
            )
            .children(weak)
            .child(actions)
            .into_any_element()
    }

    fn priority_menu(&self, entry: &Item, cx: &Context<Self>) -> impl IntoElement + use<> {
        let ways = Priority::ALL.map(|lane| {
            let (view, entry) = (cx.weak_entity(), entry.clone());
            let is_here = entry.priority == lane;
            let (name, note) = lane_names(lane);
            let put = item(name, move |_, cx| {
                view.update(cx, |board, cx| board.put(&entry, lane, cx)).ok();
            });
            Entry::from(put.description(note).chosen(is_here))
        });
        let label = format!("Priority: {}", lane_names(entry.priority).0);
        let trigger = button(format!("priority {}", entry.id), label).line().small().after(Glyph::Chev);
        menu(format!("priorities {}", entry.id), format!("Learning priority of {}", entry.title), trigger, ways)
            .to_the_right()
    }

    fn lane(&mut self, lane: Priority, is_first: bool, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (name, note) = lane_names(lane);
        let entries: Vec<_> = self.desk.read(cx).queue.lane(lane).cloned().collect();
        let total = entries.len();
        let nothing = (total == 0).then(|| {
            empty(match lane {
                Priority::Focus => "Drop the work that deserves your attention here.",
                _ => "Nothing here yet.",
            })
        });
        let entries: Vec<_> =
            entries.iter().enumerate().map(|(index, entry)| self.entry(entry, (index, total), cx)).collect();
        named(SharedString::from(format!("lane {name}")), Role::List, format!("{name}: {}", entries_of(total)))
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap(rem(0.4))
            .p(rem(0.55))
            .when(!is_first, |this| this.border_l_1().border_color(of.line))
            .drag_over::<Moving>(move |style, _, _, _| style.bg(of.wash))
            .on_drop(cx.listener(move |board, moving: &Moving, _, cx| board.put(&moving.item, lane, cx)))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .pb(rem(0.45))
                    .border_b_1()
                    .border_color(of.line)
                    .child(
                        div()
                            .min_w_0()
                            .child(heading(3, name, cx).text_size(rem(0.7)))
                            .child(div().ui(0.5769, cx).text_color(of.ink_soft).child(note)),
                    )
                    .child(div().mono(0.52, cx).child(total.to_string())),
            )
            .children(nothing)
            .children(entries)
            .into_any_element()
    }
}

fn entries_of(count: usize) -> String {
    if count == 1 { "1 entry".to_owned() } else { format!("{count} entries") }
}

/// Begins a lesson about a topic that needs another look. Without a provider the lesson asks for one first.
pub fn practice(topic: &str, window: &mut Window, cx: &mut gpui::App) {
    let words = format!("Can we practice {topic} again? Ask me something about it before you explain.");
    ask(&words, window, cx);
}

/// Begins a lesson with these words. Without a provider the words wait in the field for a new lesson.
pub fn ask(words: &str, window: &mut Window, cx: &mut gpui::App) {
    let Some((model, thinking)) = models::chosen(cx) else {
        let draft = Draft { words: words.to_owned(), ..Draft::default() };
        cx.keating().lessons.clone().update(cx, |lessons, _| lessons.keep_draft("", draft));
        return go(Place::new("lesson", NEW), window, cx);
    };
    let lesson = Lessons::begin(model, thinking, None, cx);
    lesson.update(cx, |lesson, cx| lesson.ask(words, cx));
    let id = lesson.read(cx).id().to_owned();
    go(Place::new("lesson", id), window, cx);
}

impl Render for Board {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_narrow = window.viewport_size().width / cx.look().scale() < px(NARROW);
        let queue = &self.desk.read(cx).queue;
        let choices: Vec<_> = Priority::ALL
            .map(|lane| choice(lane, format!("{} ({})", lane_names(lane).0, queue.lane(lane).count())))
            .into();
        self.places.retain(|id, _| queue.items.iter().any(|entry| entry.id == *id));
        let lanes: Vec<_> = if is_narrow {
            vec![self.lane(self.lane, true, cx)]
        } else {
            Priority::ALL.map(|lane| self.lane(lane, lane == Priority::Focus, cx)).into()
        };
        let keys = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(rem(0.15))
            .mt(rem(0.3))
            .mono(0.4808, cx)
            .text_color(of.ink_faint)
            .children(["↑", "↓", "←", "→"].map(|name| key(name, cx)))
            .child(div().mr(rem(0.5)).child("to choose"))
            .children(["Shift", "←", "→"].map(|name| key(name, cx)))
            .child(div().mr(rem(0.5)).child("to move"))
            .child(key("Enter", cx))
            .child("to open");
        parts::panel(cx)
            .child(
                div()
                    .p(rem(0.8))
                    .child(heading(2, "Priority board", cx).ui(0.8, cx))
                    .child(
                        words(
                            "Drag entries between lanes or use each entry’s priority menu. Moving one changes what \
                             matters to you, and no review date.",
                        )
                        .max_w(rem(30.0))
                        .ui(0.625, cx)
                        .line_height(relative(1.45))
                        .text_color(of.ink_soft),
                    )
                    .child(keys),
            )
            .children(is_narrow.then(|| {
                let view = cx.weak_entity();
                div().px(rem(0.55)).pb(rem(0.45)).child(
                    segmented("lanes", "Priority lane", choices, self.lane, move |lane, _, cx| {
                        view.update(cx, |board, cx| {
                            board.lane = lane;
                            cx.notify();
                        })
                        .ok();
                    })
                    .wide(),
                )
            }))
            .child(div().flex().border_t_1().border_color(of.line).children(lanes))
    }
}
