//! Controls for choosing: chips, a row of alternatives, tabs, switches.

use std::rc::Rc;

use gpui::{
    AnyElement, App, Axis, ElementId, Hsla, IntoElement, RenderOnce, SharedString, Window, base, div, prelude::*, px,
    relative,
};

use crate::{
    ActiveLook as _,
    button::button,
    dress::{BOLD, Dress as _, MEDIUM, SEMIBOLD},
    glyph::{Glyph, HOST, icon},
    look::rem,
    menu::{Entry, item, menu},
    words::{hint, named},
};

type OnChange<T> = Rc<dyn Fn(T, &mut Window, &mut App)>;

/// A small frame around a word: a fact, or something that can be switched on and off.
#[derive(IntoElement)]
pub struct Chip {
    id: ElementId,
    label: SharedString,
    glyph: Option<Glyph>,
    count: Option<SharedString>,
    is_chosen: bool,
    on_change: Option<OnChange<bool>>,
}

pub fn chip(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Chip {
    Chip { id: id.into(), label: label.into(), glyph: None, count: None, is_chosen: false, on_change: None }
}

impl Chip {
    pub fn glyph(mut self, glyph: Glyph) -> Self {
        self.glyph = Some(glyph);
        self
    }

    pub fn count(mut self, count: impl ToString) -> Self {
        self.count = Some(count.to_string().into());
        self
    }

    pub fn chosen(mut self, is_chosen: bool) -> Self {
        self.is_chosen = is_chosen;
        self
    }

    /// Makes the chip a button that is on or off, and says what it became.
    pub fn on_change(mut self, act: impl Fn(bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_change = Some(Rc::new(act));
        self
    }
}

impl RenderOnce for Chip {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let (fill, ink, edge) =
            if self.is_chosen { (of.ink, of.paper, of.ink) } else { (Hsla::transparent_black(), of.ink_soft, of.line) };
        let content: Vec<AnyElement> = self
            .glyph
            .map(|glyph| icon(glyph).size(13.0).inverse(self.is_chosen).into_any_element())
            .into_iter()
            .chain([div().child(self.label.clone()).into_any_element()])
            .chain(self.count.map(|count| div().opacity(0.75).child(count).into_any_element()))
            .collect();
        let dress = |this: base::Toggle| {
            this.flex()
                .items_center()
                .justify_center()
                .flex_none()
                .gap(rem(0.2404))
                .min_h(rem(1.0577))
                .px(rem(0.3846))
                .framed(edge)
                .bg(fill)
                .text_color(ink)
                .mono(0.5048, cx)
                .whitespace_nowrap()
        };
        match self.on_change {
            Some(act) => dress(base::Toggle::new(self.id).accessibility_label(self.label).pressed(self.is_chosen))
                .group(HOST)
                .cursor_pointer()
                .when(self.is_chosen, |this| this.font_weight(BOLD))
                .focus_visible(|style| style.focus_line(cx))
                .on_change(move |is_chosen, _, window, cx| act(is_chosen, window, cx))
                .children(content)
                .into_any_element(),
            None => named(self.id, gpui::Role::Label, self.label)
                .flex()
                .items_center()
                .flex_none()
                .gap(rem(0.2404))
                .min_h(rem(1.0577))
                .px(rem(0.3846))
                .framed(edge)
                .bg(fill)
                .text_color(ink)
                .mono(0.5048, cx)
                .whitespace_nowrap()
                .children(content)
                .into_any_element(),
        }
    }
}

/// One of the alternatives in a row, or one of the tabs.
pub struct Choice<T> {
    value: T,
    label: SharedString,
    hint: Option<SharedString>,
    glyph: Option<Glyph>,
    count: Option<SharedString>,
}

pub fn choice<T>(value: T, label: impl Into<SharedString>) -> Choice<T> {
    Choice { value, label: label.into(), hint: None, glyph: None, count: None }
}

impl<T> Choice<T> {
    /// Says below the row what this alternative means, while it is the chosen one.
    pub fn hint(mut self, hint: impl Into<SharedString>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn glyph(mut self, glyph: Glyph) -> Self {
        self.glyph = Some(glyph);
        self
    }

    pub fn count(mut self, count: impl ToString) -> Self {
        self.count = Some(count.to_string().into());
        self
    }
}

/// A row of alternatives of which exactly one holds, such as Guide me and Just answer.
#[derive(IntoElement)]
pub struct Segmented<T: Clone + PartialEq + 'static> {
    id: SharedString,
    label: SharedString,
    choices: Vec<Choice<T>>,
    value: T,
    is_wide: bool,
    is_small: bool,
    wraps: bool,
    is_disabled: bool,
    on_change: OnChange<T>,
}

pub fn segmented<T: Clone + PartialEq + 'static>(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    choices: impl IntoIterator<Item = Choice<T>>,
    value: T,
    on_change: impl Fn(T, &mut Window, &mut App) + 'static,
) -> Segmented<T> {
    Segmented {
        id: id.into(),
        label: label.into(),
        choices: choices.into_iter().collect(),
        value,
        is_wide: false,
        is_small: false,
        wraps: false,
        is_disabled: false,
        on_change: Rc::new(on_change),
    }
}

impl<T: Clone + PartialEq + 'static> Segmented<T> {
    /// As wide as its place, every part the same.
    pub fn wide(mut self) -> Self {
        self.is_wide = true;
        self
    }

    pub fn small(mut self) -> Self {
        self.is_small = true;
        self
    }

    /// For alternatives of several words: as wide as its place, on as many lines as they need.
    pub fn wrapping(mut self) -> Self {
        (self.is_wide, self.wraps) = (true, true);
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

impl<T: Clone + PartialEq + 'static> RenderOnce for Segmented<T> {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let count = self.choices.len();
        let note = self.choices.iter().find(|choice| choice.value == self.value).and_then(|choice| choice.hint.clone());
        let parts = self.choices.into_iter().enumerate().map(|(index, choice)| {
            let is_chosen = choice.value == self.value;
            let (value, act) = (choice.value, self.on_change.clone());
            base::Radio::new(ElementId::NamedInteger(self.id.clone(), index as u64))
                .accessibility_label(choice.label.clone())
                .checked(is_chosen)
                .disabled(self.is_disabled)
                .set_position(index + 1, count)
                .group(HOST)
                .flex()
                .items_center()
                .justify_center()
                .gap(rem(0.2404))
                .px(rem(if self.is_small { 0.2885 } else { 0.4327 }))
                .py(rem(if self.is_small { 0.1442 } else { 0.2404 }))
                .when(self.is_wide && !self.wraps, |this| this.flex_1())
                // A line around each, half of it under the frame, whatever ends up below what.
                .when(self.wraps, |this| {
                    this.flex_auto().min_w_0().border_1().border_color(of.line).mr(px(-1.0)).mb(px(-1.0)).text_center()
                })
                .when(index > 0 && !self.wraps, |this| this.border_l_1().border_color(of.line))
                .when(!self.is_disabled, |this| this.cursor_pointer())
                .text_color(if is_chosen { of.paper } else { of.ink_soft })
                .when(is_chosen, |this| this.bg(of.ink).font_weight(BOLD))
                .focus_visible(|style| style.inner_focus_line(if is_chosen { of.phosphor } else { of.green_deep }))
                .on_change(move |_, _, window, cx| act(value.clone(), window, cx))
                .children(choice.glyph.map(|glyph| icon(glyph).size(13.0).inverse(is_chosen)))
                .child(choice.label)
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.1923))
            .when(self.is_wide, |this| this.w_full())
            .when(self.is_disabled, |this| this.opacity(0.45))
            .child(
                base::RadioGroup::new(self.id.clone())
                    .axis(Axis::Horizontal)
                    .aria_label(self.label)
                    .flex()
                    .when(self.is_wide, |this| this.w_full())
                    .overflow_hidden()
                    .framed(of.ink)
                    .mono(0.5048, cx)
                    .when(self.wraps, |this| this.flex_wrap().line_height(relative(1.3)))
                    .when(!self.wraps, |this| this.whitespace_nowrap())
                    .children(parts),
            )
            .children(note.map(|note| hint(note, cx)))
    }
}

/// One of several alternatives, in a menu. For a few short ones a [`segmented`] row shows them all at once.
/// The hint of an alternative stands below it in the menu.
#[derive(IntoElement)]
pub struct Select<T: Clone + PartialEq + 'static> {
    id: SharedString,
    label: SharedString,
    choices: Vec<Choice<T>>,
    value: T,
    is_disabled: bool,
    on_change: OnChange<T>,
}

pub fn select<T: Clone + PartialEq + 'static>(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    choices: impl IntoIterator<Item = Choice<T>>,
    value: T,
    on_change: impl Fn(T, &mut Window, &mut App) + 'static,
) -> Select<T> {
    Select {
        id: id.into(),
        label: label.into(),
        choices: choices.into_iter().collect(),
        value,
        is_disabled: false,
        on_change: Rc::new(on_change),
    }
}

impl<T: Clone + PartialEq + 'static> Select<T> {
    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

impl<T: Clone + PartialEq + 'static> RenderOnce for Select<T> {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let chosen = self.choices.iter().find(|choice| choice.value == self.value);
        let words = chosen.map_or_else(|| "Choose".into(), |choice| choice.label.clone());
        let trigger = button(ElementId::Name(format!("{} button", self.id).into()), words.clone())
            .line()
            .named(format!("{}: {words}", self.label))
            .after(Glyph::Chev)
            .disabled(self.is_disabled);
        let entries = self.choices.into_iter().map(|choice| {
            let (is_chosen, value, act) = (choice.value == self.value, choice.value, self.on_change.clone());
            let mut entry = item(choice.label, move |window, cx| act(value.clone(), window, cx)).chosen(is_chosen);
            if let Some(hint) = choice.hint {
                entry = entry.description(hint);
            }
            if let Some(glyph) = choice.glyph {
                entry = entry.glyph(glyph);
            }
            Entry::from(entry)
        });
        // It lines up with its button as a field in a form does, and not over what stands left of the form.
        menu(self.id, self.label, trigger, entries.collect::<Vec<_>>()).to_the_right()
    }
}

/// One of a few ways to go on that need a sentence each.
pub struct Door<T> {
    value: T,
    title: SharedString,
    says: SharedString,
    room: Option<AnyElement>,
}

pub fn door<T>(value: T, title: impl Into<SharedString>, says: impl Into<SharedString>) -> Door<T> {
    Door { value, title: title.into(), says: says.into(), room: None }
}

impl<T> Door<T> {
    /// What the learner finds behind it. It shows while this door is the chosen one.
    pub fn room(mut self, room: impl IntoElement) -> Self {
        self.room = Some(room.into_any_element());
        self
    }
}

/// A few ways to go on, of which exactly one is chosen.
#[derive(IntoElement)]
pub struct Doors<T: Clone + PartialEq + 'static> {
    id: SharedString,
    label: SharedString,
    doors: Vec<Door<T>>,
    value: T,
    is_beside: bool,
    on_change: OnChange<T>,
}

pub fn doors<T: Clone + PartialEq + 'static>(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    doors: impl IntoIterator<Item = Door<T>>,
    value: T,
    on_change: impl Fn(T, &mut Window, &mut App) + 'static,
) -> Doors<T> {
    Doors {
        id: id.into(),
        label: label.into(),
        doors: doors.into_iter().collect(),
        value,
        is_beside: false,
        on_change: Rc::new(on_change),
    }
}

impl<T: Clone + PartialEq + 'static> Doors<T> {
    /// Side by side, not one below the other.
    pub fn beside(mut self) -> Self {
        self.is_beside = true;
        self
    }
}

impl<T: Clone + PartialEq + 'static> RenderOnce for Doors<T> {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let count = self.doors.len();
        let doors = self.doors.into_iter().enumerate().map(|(index, door)| {
            let is_chosen = door.value == self.value;
            let (value, act) = (door.value, self.on_change.clone());
            let mark = div()
                .flex_none()
                .size(rem(0.62))
                .mt(rem(0.12))
                .rounded_full()
                .border_1()
                .border_color(of.ink)
                .p(px(2.0))
                .when(is_chosen, |this| this.child(div().size_full().rounded_full().bg(of.ink)));
            let words = div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(rem(0.14))
                .child(div().mono(0.65, cx).font_weight(BOLD).child(door.title.clone()))
                .child(div().mono(0.565, cx).text_color(of.ink_soft).child(door.says.clone()));
            div()
                .when(self.is_beside, |this| this.flex_1().min_w_0())
                .border_l(px(3.0))
                .border_color(if is_chosen { of.green_deep } else { Hsla::transparent_black() })
                .when(is_chosen, |this| this.bg(of.wash))
                .child(
                    base::Radio::new(ElementId::NamedInteger(self.id.clone(), index as u64))
                        .accessibility_label(door.title)
                        .aria_description(door.says)
                        .checked(is_chosen)
                        .set_position(index + 1, count)
                        .w_full()
                        .flex()
                        .items_start()
                        .gap(rem(0.45))
                        .p(rem(0.52))
                        .cursor_pointer()
                        .focus_visible(|style| style.inner_focus_line(of.green_deep))
                        .on_change(move |_, _, window, cx| act(value.clone(), window, cx))
                        .child(mark)
                        .child(words),
                )
                .children(
                    door.room
                        .filter(|_| is_chosen)
                        .map(|room| div().pl(rem(1.6)).pr(rem(0.52)).pb(rem(0.52)).child(room)),
                )
        });
        base::RadioGroup::new(self.id.clone())
            .axis(if self.is_beside { Axis::Horizontal } else { Axis::Vertical })
            .aria_label(self.label)
            .w_full()
            .flex()
            .when(!self.is_beside, |this| this.flex_col())
            .gap(rem(if self.is_beside { 0.48 } else { 0.2 }))
            .children(doors)
    }
}

/// Tabs over a part of the page. Draw the chosen part yourself, below.
#[derive(IntoElement)]
pub struct Tabs<T: Clone + PartialEq + 'static> {
    id: SharedString,
    label: SharedString,
    choices: Vec<Choice<T>>,
    value: T,
    on_change: OnChange<T>,
}

pub fn tabs<T: Clone + PartialEq + 'static>(
    id: impl Into<SharedString>,
    label: impl Into<SharedString>,
    choices: impl IntoIterator<Item = Choice<T>>,
    value: T,
    on_change: impl Fn(T, &mut Window, &mut App) + 'static,
) -> Tabs<T> {
    Tabs {
        id: id.into(),
        label: label.into(),
        choices: choices.into_iter().collect(),
        value,
        on_change: Rc::new(on_change),
    }
}

impl<T: Clone + PartialEq + 'static> RenderOnce for Tabs<T> {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let count = self.choices.len();
        let parts = self.choices.into_iter().enumerate().map(|(index, choice)| {
            let is_chosen = choice.value == self.value;
            let (value, act) = (choice.value, self.on_change.clone());
            base::Tab::new(ElementId::NamedInteger(self.id.clone(), index as u64))
                .accessibility_label(choice.label.clone())
                .selected(is_chosen)
                .set_position(index + 1, count)
                .group(HOST)
                .relative()
                .flex()
                .flex_none()
                .items_center()
                .gap(rem(0.2885))
                .px(rem(0.4327))
                .pt(rem(0.4327))
                .pb(rem(0.4808))
                .cursor_pointer()
                .text_color(if is_chosen { of.ink } else { of.ink_soft })
                .when(is_chosen, |this| this.font_weight(SEMIBOLD))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .on_click(move |_, window, cx| act(value.clone(), window, cx))
                .children(choice.glyph.map(|glyph| icon(glyph).lit(is_chosen)))
                .child(choice.label)
                .children(
                    choice.count.map(|count| div().mono(0.4808, cx).font_weight(MEDIUM).opacity(0.75).child(count)),
                )
                .when(is_chosen, |this| {
                    this.child(div().absolute().left_0().right_0().bottom(px(-1.0)).h(px(2.0)).bg(of.green))
                })
        });
        base::Tabs::new(self.id.clone())
            .aria_label(self.label)
            .flex()
            .gap(px(2.0))
            .px(rem(0.4808))
            .border_b_1()
            .border_color(of.line)
            .mono(0.5288, cx)
            .whitespace_nowrap()
            .children(parts)
    }
}

/// On or off, at once. The label stands in front of it, or in the row of settings it belongs to.
#[derive(IntoElement)]
pub struct Switch {
    id: ElementId,
    label: SharedString,
    is_on: bool,
    is_bare: bool,
    is_disabled: bool,
    on_change: OnChange<bool>,
}

pub fn switch(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    is_on: bool,
    on_change: impl Fn(bool, &mut Window, &mut App) + 'static,
) -> Switch {
    Switch {
        id: id.into(),
        label: label.into(),
        is_on,
        is_bare: false,
        is_disabled: false,
        on_change: Rc::new(on_change),
    }
}

impl Switch {
    /// Leaves out the words, because they stand beside it already. They are still read out.
    pub fn bare(mut self) -> Self {
        self.is_bare = true;
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

impl RenderOnce for Switch {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let act = self.on_change;
        base::Switch::new(self.id)
            .accessibility_label(self.label.clone())
            .checked(self.is_on)
            .disabled(self.is_disabled)
            .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
            .flex()
            .items_center()
            .gap(rem(0.4))
            .rounded(rem(0.1923))
            .ui(0.625, cx)
            .cursor_pointer()
            .focus_visible(|style| style.focus_line(cx))
            .on_change(move |is_on, _, window, cx| act(is_on, window, cx))
            .children((!self.is_bare).then_some(self.label))
            .child(
                div()
                    .flex()
                    .items_center()
                    .when(self.is_on, |this| this.justify_end().bg(of.ink))
                    .w(rem(1.45))
                    .h(rem(0.8))
                    .p(rem(0.1))
                    .border_1()
                    .border_color(of.ink)
                    .rounded(rem(0.14))
                    .child(div().size(rem(0.48)).bg(if self.is_on { of.paper } else { of.ink })),
            )
    }
}

/// A box to tick, with its words. For agreeing, or for several choices at once.
#[derive(IntoElement)]
pub struct Checkbox {
    id: ElementId,
    label: SharedString,
    is_ticked: bool,
    is_disabled: bool,
    on_change: OnChange<bool>,
}

pub fn checkbox(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    is_ticked: bool,
    on_change: impl Fn(bool, &mut Window, &mut App) + 'static,
) -> Checkbox {
    Checkbox { id: id.into(), label: label.into(), is_ticked, is_disabled: false, on_change: Rc::new(on_change) }
}

impl Checkbox {
    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

impl RenderOnce for Checkbox {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let act = self.on_change;
        base::Checkbox::new(self.id)
            .accessibility_label(self.label.clone())
            .checked(self.is_ticked)
            .disabled(self.is_disabled)
            .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
            .flex()
            .items_start()
            .gap(rem(0.3365))
            .rounded(rem(0.1923))
            .ui(0.601, cx)
            .cursor_pointer()
            .focus_visible(|style| style.focus_line(cx))
            .on_change(move |state, _, window, cx| act(state == base::CheckboxState::Checked, window, cx))
            .child(
                div()
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .mt(rem(0.09))
                    .size(rem(0.6731))
                    .border_1()
                    .border_color(of.line_strong)
                    .rounded(rem(0.12))
                    .bg(if self.is_ticked { of.ink } else { of.paper })
                    .text_color(of.paper)
                    .when(self.is_ticked, |this| this.child(icon(Glyph::Check).size(11.0).inverse(true))),
            )
            .child(div().flex_1().min_w_0().child(self.label))
    }
}
