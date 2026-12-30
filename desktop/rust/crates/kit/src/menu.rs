//! A list of actions that opens from a button.

use std::rc::Rc;

use gpui::{
    AnyElement, App, ElementId, FocusHandle, IntoElement, KeyDownEvent, RenderOnce, Role, ScrollHandle, SharedString,
    Window,
    base::{self, PopoverState, Selectable},
    div,
    prelude::*,
    px, relative,
};

use crate::{
    ActiveLook as _,
    dress::{Dress as _, SEMIBOLD},
    glyph::{Glyph, HOST, icon},
    look::rem,
    words::named,
};

type Act = Rc<dyn Fn(&mut Window, &mut App)>;

/// One action in a menu.
pub struct Item {
    label: SharedString,
    description: Option<SharedString>,
    glyph: Option<Glyph>,
    shortcut: Option<SharedString>,
    is_chosen: bool,
    is_disabled: bool,
    act: Act,
}

pub fn item(label: impl Into<SharedString>, act: impl Fn(&mut Window, &mut App) + 'static) -> Item {
    Item {
        label: label.into(),
        description: None,
        glyph: None,
        shortcut: None,
        is_chosen: false,
        is_disabled: false,
        act: Rc::new(act),
    }
}

impl Item {
    pub fn description(mut self, description: impl Into<SharedString>) -> Self {
        self.description = Some(description.into());
        self
    }

    pub fn glyph(mut self, glyph: Glyph) -> Self {
        self.glyph = Some(glyph);
        self
    }

    pub fn shortcut(mut self, keys: impl Into<SharedString>) -> Self {
        self.shortcut = Some(keys.into());
        self
    }

    /// Marks the one that holds now, in a menu of alternatives.
    pub fn chosen(mut self, is_chosen: bool) -> Self {
        self.is_chosen = is_chosen;
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

/// What a menu shows: actions, and lines between groups of them.
pub enum Entry {
    Item(Item),
    Line,
}

impl From<Item> for Entry {
    fn from(item: Item) -> Self {
        Self::Item(item)
    }
}

/// A button with a menu. `menu("more", "More", icon_button("more", Glyph::More, "More"), [item(…).into(), …])`.
#[derive(IntoElement)]
pub struct Menu<T: Selectable + IntoElement + 'static> {
    id: SharedString,
    label: SharedString,
    trigger: T,
    entries: Vec<Entry>,
    opens_left: bool,
    on_open: Option<OnOpen>,
}

type OnOpen = Box<dyn Fn(&mut App)>;

pub fn menu<T: Selectable + IntoElement + 'static>(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    trigger: T,
    entries: impl IntoIterator<Item = Entry>,
) -> Menu<T> {
    let entries = entries.into_iter().collect();
    Menu { id: id.into(), label: label.into(), trigger, entries, opens_left: false, on_open: None }
}

impl<T: Selectable + IntoElement + 'static> Menu<T> {
    /// Lines the menu up with the button's left edge instead of its right one.
    pub fn to_the_right(mut self) -> Self {
        self.opens_left = true;
        self
    }

    /// What happens whenever the menu is opened, for example to look for newer entries.
    pub fn on_open(mut self, act: impl Fn(&mut App) + 'static) -> Self {
        self.on_open = Some(Box::new(act));
        self
    }
}

impl<T: Selectable + IntoElement + 'static> RenderOnce for Menu<T> {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let count = self.entries.iter().filter(|entry| matches!(entry, Entry::Item(_))).count();
        let places = window.use_keyed_state(ElementId::Name(format!("{} places", self.id).into()), cx, |_, cx| {
            (0..count).map(|_| cx.focus_handle()).collect::<Vec<_>>()
        });
        places.update(cx, |places, cx| places.resize_with(count, || cx.focus_handle()));
        let places = Rc::new(places.read(cx).clone());
        let scroll = window
            .use_keyed_state(ElementId::Name(format!("{} scroll", self.id).into()), cx, |_, _| ScrollHandle::new())
            .read(cx)
            .clone();
        // The keyboard begins at the alternative that holds now.
        let items = self.entries.iter().enumerate().filter_map(|(row, entry)| match entry {
            Entry::Item(item) => Some((row, item.is_chosen)),
            Entry::Line => None,
        });
        let start = items.enumerate().find(|(_, (_, is_chosen))| *is_chosen).map(|(place, (row, _))| (place, row));
        let (start, start_row) = start.unwrap_or_default();
        let (entries, label, first) = (Rc::new(self.entries), self.label, places.get(start).cloned());
        let scrolled = scroll.clone();
        base::Popover::new(self.id)
            .anchor(if self.opens_left { gpui::Anchor::TopLeft } else { gpui::Anchor::TopRight })
            .offset(px(4.0))
            .trigger(self.trigger)
            .on_open_change(move |is_open, window, cx| {
                if *is_open && let Some(act) = &self.on_open {
                    act(cx);
                }
                if *is_open && let Some(first) = first.clone() {
                    scrolled.scroll_to_item(start_row);
                    window.defer(cx, move |window, cx| window.focus(&first, cx));
                }
            })
            .content(move |_, _, cx| list(&label, &entries, &places, &scroll, cx))
    }
}

fn list(
    label: &SharedString,
    entries: &[Entry],
    places: &Rc<Vec<FocusHandle>>,
    scroll: &ScrollHandle,
    cx: &mut Context<PopoverState>,
) -> AnyElement {
    let of = cx.colours();
    let mut free = places.iter();
    let rows: Vec<AnyElement> = entries
        .iter()
        .enumerate()
        .map(|(index, entry)| match entry {
            Entry::Line => div().h(px(1.0)).my(px(2.0)).bg(of.line_soft).into_any_element(),
            Entry::Item(item) => {
                let place = free.next().expect("every item has its place");
                row(index, item, place, cx).into_any_element()
            }
        })
        .collect();
    let (places, scroll) = (places.clone(), scroll.clone());
    // The row of each item among all the rows, and its first letter.
    let items = entries.iter().enumerate().filter_map(|(row, entry)| match entry {
        Entry::Item(item) => Some((row, item.label.chars().next().map(|first| first.to_lowercase().to_string()))),
        Entry::Line => None,
    });
    let items: Vec<_> = items.collect();
    named("menu", Role::Menu, label.clone())
        .flex()
        .flex_col()
        .min_w(rem(8.6538))
        .max_h(rem(15.0))
        .overflow_y_scroll()
        .track_scroll(&scroll)
        .p(px(2.0))
        .border(px(1.5))
        .border_color(of.line_strong)
        .rounded(rem(0.2404))
        .bg(of.card)
        .text_color(of.ink)
        .raised(cx)
        .on_key_down(move |event: &KeyDownEvent, window, cx| {
            let now = places.iter().position(|place| place.is_focused(window));
            let count = places.len();
            let next = match event.keystroke.key.as_str() {
                "down" => now.map_or(0, |now| (now + 1) % count),
                "up" => now.map_or(count - 1, |now| (now + count - 1) % count),
                "home" => 0,
                "end" => count - 1,
                // A letter leads to the next item that begins with it.
                letter => {
                    let after = now.map_or(0, |now| now + 1);
                    let begins = |place: &usize| items[*place].1.as_deref() == Some(letter);
                    match (after..count).chain(0..after.min(count)).find(begins) {
                        Some(next) if !event.keystroke.modifiers.modified() => next,
                        _ => return,
                    }
                }
            };
            cx.stop_propagation();
            scroll.scroll_to_item(items[next].0);
            window.focus(&places[next], cx);
        })
        .children(rows)
        .into_any_element()
}

fn row(index: usize, item: &Item, place: &FocusHandle, cx: &mut Context<PopoverState>) -> impl IntoElement {
    let of = cx.colours();
    let act = item.act.clone();
    base::Button::new(("item", index))
        .role(Role::MenuItem)
        .accessibility_label(item.label.clone())
        .disabled(item.is_disabled)
        .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
        .track_focus(place)
        .group(HOST)
        .justify_start()
        .items_start()
        .gap(rem(0.4327))
        .py(rem(0.4327))
        .px(rem(0.4808))
        .rounded(rem(0.12))
        .ui(0.601, cx)
        .line_height(relative(1.45))
        .cursor_pointer()
        .hover(|style| style.bg(of.wash))
        .focus(|style| style.bg(of.wash))
        .focus_visible(|style| style.bg(of.wash).inner_focus_line(of.green_deep))
        .on_click(cx.listener(move |state, _, window, cx| {
            state.dismiss(window, cx);
            let act = act.clone();
            // The menu has to be gone before the action opens a dialog or moves the keyboard.
            window.defer(cx, move |window, cx| act(window, cx));
        }))
        .children(item.glyph.map(|glyph| div().flex_none().mt(px(2.0)).child(icon(glyph).lit(item.is_chosen))))
        .child(
            div().flex_1().min_w_0().child(div().font_weight(SEMIBOLD).child(item.label.clone())).children(
                item.description.clone().map(|text| div().ui(0.5288, cx).text_color(of.ink_faint).child(text)),
            ),
        )
        .children(item.is_chosen.then(|| div().flex_none().mt(px(2.0)).child(icon(Glyph::Check).lit(true))))
        .children(item.shortcut.clone().map(|keys| crate::key(keys, cx)))
}
