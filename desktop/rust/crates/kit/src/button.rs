//! Buttons.

use gpui::{
    App, ClickEvent, ElementId, FocusHandle, Hsla, IntoElement, RenderOnce, SharedString, Window, base, div,
    prelude::*, px,
};

use crate::{
    ActiveLook as _,
    dress::{Dress as _, MEDIUM},
    glyph::{Glyph, HOST, icon},
    look::rem,
    pattern,
    tip::Tip as _,
};

type OnClick = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Kind {
    #[default]
    Outline,
    Primary,
    Accent,
    Ghost,
    Line,
}

/// A button with words. `button("save", "Save").glyph(Glyph::Save).primary().on_click(…)`.
#[derive(IntoElement)]
pub struct Button {
    id: ElementId,
    label: SharedString,
    name: Option<SharedString>,
    kind: Kind,
    glyph: Option<Glyph>,
    after: Option<Glyph>,
    is_small: bool,
    is_wide: bool,
    is_disabled: bool,
    is_open: bool,
    /// Whether what it shows is open. Nothing for a button that shows nothing.
    expanded: Option<bool>,
    focus: Option<FocusHandle>,
    on_click: Option<OnClick>,
}

pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button {
        id: id.into(),
        label: label.into(),
        name: None,
        kind: Kind::Outline,
        glyph: None,
        after: None,
        is_small: false,
        is_wide: false,
        is_disabled: false,
        is_open: false,
        expanded: None,
        focus: None,
        on_click: None,
    }
}

impl Button {
    /// The one thing most people come to do on this page. Filled with ink.
    pub fn primary(mut self) -> Self {
        self.kind = Kind::Primary;
        self
    }

    /// Filled with green: send, start, continue.
    pub fn accent(mut self) -> Self {
        self.kind = Kind::Accent;
        self
    }

    /// Words only, for what is seldom needed.
    pub fn ghost(mut self) -> Self {
        self.kind = Kind::Ghost;
        self
    }

    /// A quiet frame, for one of several equal choices.
    pub fn line(mut self) -> Self {
        self.kind = Kind::Line;
        self
    }

    /// What a screen reader says, when the words alone do not tell which of several such buttons this is.
    pub fn named(mut self, name: impl Into<SharedString>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn small(mut self) -> Self {
        self.is_small = true;
        self
    }

    /// As wide as its place, with the words in the middle.
    pub fn wide(mut self) -> Self {
        self.is_wide = true;
        self
    }

    pub fn glyph(mut self, glyph: Glyph) -> Self {
        self.glyph = Some(glyph);
        self
    }

    /// An icon behind the words, such as the arrow of a menu.
    pub fn after(mut self, glyph: Glyph) -> Self {
        self.after = Some(glyph);
        self
    }

    /// Shows and hides something that stands below it. An arrow says which.
    pub fn expanded(mut self, is_open: bool) -> Self {
        self.expanded = Some(is_open);
        self.glyph = Some(if is_open { Glyph::Chev } else { Glyph::Chevr });
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }

    pub fn track_focus(mut self, focus: &FocusHandle) -> Self {
        self.focus = Some(focus.clone());
        self
    }

    pub fn on_click(mut self, act: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Box::new(act));
        self
    }
}

impl base::Selectable for Button {
    /// A menu's button stays marked while its menu is open.
    fn selected(mut self, is_open: bool) -> Self {
        self.is_open = is_open;
        self
    }

    fn is_selected(&self) -> bool {
        self.is_open
    }
}

impl RenderOnce for Button {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let none = Hsla::transparent_black();
        let (fill, ink, edge, lift) = match self.kind {
            Kind::Outline => (of.card, of.ink, of.ink, None),
            Kind::Primary => (of.ink, of.paper, of.ink, Some(of.green_deep)),
            Kind::Accent => (of.accent, of.on_accent, of.accent, Some(of.line_strong)),
            Kind::Ghost => (none, of.ink_soft, none, None),
            Kind::Line => (none, of.ink, of.line, None),
        };
        let (height, inset, gap, size) =
            if self.is_small { (1.1538, 0.3846, 0.2404, 0.5048) } else { (1.3462, 0.4808, 0.2885, 0.5529) };
        let picture = |glyph| icon(glyph).inverse(self.kind == Kind::Primary);
        let hover = if self.is_open { of.wash } else { fill };
        base::Button::new(self.id)
            .accessibility_label(self.name.unwrap_or_else(|| self.label.clone()))
            .disabled(self.is_disabled)
            .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
            .group(HOST)
            .flex_none()
            .when(self.is_wide, |this| this.w_full())
            .min_h(rem(height))
            .px(rem(inset))
            .gap(rem(gap))
            .framed(edge)
            .bg(hover)
            .mono(size, cx)
            .font_weight(MEDIUM)
            .text_color(ink)
            .whitespace_nowrap()
            .cursor_pointer()
            .when_some(lift, |this, lift| this.hover(|style| style.lifted(lift)).active(|style| style.shadow_none()))
            .focus_visible(|style| style.focus_line(cx))
            .when_some(self.focus, |this, focus| this.track_focus(&focus))
            .when_some(self.expanded, |this, is_open| this.aria_expanded(is_open))
            .when_some(self.on_click, |this, act| this.on_click(act))
            .children(self.glyph.map(picture))
            .child(self.label)
            .children(self.after.map(picture))
    }
}

/// A button with an icon only. Its label is read out and shown when the pointer rests on it.
#[derive(IntoElement)]
pub struct IconButton {
    id: ElementId,
    label: SharedString,
    glyph: Glyph,
    is_small: bool,
    is_bordered: bool,
    is_pressed: bool,
    is_disabled: bool,
    focus: Option<FocusHandle>,
    on_click: Option<OnClick>,
}

pub fn icon_button(id: impl Into<ElementId>, glyph: Glyph, label: impl Into<SharedString>) -> IconButton {
    IconButton {
        id: id.into(),
        label: label.into(),
        glyph,
        is_small: false,
        is_bordered: false,
        is_pressed: false,
        is_disabled: false,
        focus: None,
        on_click: None,
    }
}

impl IconButton {
    pub fn small(mut self) -> Self {
        self.is_small = true;
        self
    }

    pub fn bordered(mut self) -> Self {
        self.is_bordered = true;
        self
    }

    /// For a button that stays down: pinned, saved, shown.
    pub fn pressed(mut self, is_pressed: bool) -> Self {
        self.is_pressed = is_pressed;
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }

    pub fn track_focus(mut self, focus: &FocusHandle) -> Self {
        self.focus = Some(focus.clone());
        self
    }

    pub fn on_click(mut self, act: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Box::new(act));
        self
    }
}

impl base::Selectable for IconButton {
    fn selected(self, is_open: bool) -> Self {
        self.pressed(is_open)
    }

    fn is_selected(&self) -> bool {
        self.is_pressed
    }
}

impl RenderOnce for IconButton {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let edge = match () {
            () if self.is_pressed => of.green_deep,
            () if self.is_bordered => of.line,
            () => Hsla::transparent_black(),
        };
        base::Button::new(self.id)
            .accessibility_label(self.label.clone())
            .disabled(self.is_disabled)
            .styles(|styles| styles.disabled(|style| style.opacity(0.45)))
            .group(HOST)
            .relative()
            .flex_none()
            .size(rem(if self.is_small { 1.0577 } else { 1.3462 }))
            .framed(edge)
            .when(self.is_pressed, |this| this.bg(of.wash).border_b(px(3.0)))
            .text_color(of.ink_soft)
            .cursor_pointer()
            .focus_visible(|style| style.focus_line(cx))
            .when_some(self.focus, |this, focus| this.track_focus(&focus))
            .when_some(self.on_click, |this, act| this.on_click(act))
            .tip(self.label)
            .when(!self.is_disabled, |this| {
                this.child(
                    pattern::bloom(of.green_deep.opacity(0.0))
                        .group_hover(HOST, |style| style.text_color(of.green_deep.opacity(0.55))),
                )
            })
            .child(div().relative().child(icon(self.glyph).lit(self.is_pressed)))
    }
}
