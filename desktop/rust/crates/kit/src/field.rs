//! Fields for text: one line, several lines, search.

use gpui::{
    App, Entity, Focusable as _, IntoElement, RenderOnce, SharedString, Window,
    component::{
        Sizable as _,
        input::{Input, InputState, Textarea, TextareaState},
    },
    div,
    prelude::*,
    px, relative,
};

use crate::{
    ActiveLook as _, AloudExt as _,
    dress::{Dress as _, SEMIBOLD},
    glyph::{Glyph, icon},
    look::rem,
    words::hint,
};

enum Text {
    Line(Entity<InputState>),
    Lines(Entity<TextareaState>),
}

/// A field with its label above and, when needed, a hint or what is wrong below.
///
/// The text lives in the state you keep: `cx.new(|cx| InputState::new(window, cx))`.
#[derive(IntoElement)]
pub struct Field {
    label: SharedString,
    text: Text,
    is_bare: bool,
    is_disabled: bool,
    glyph: Option<Glyph>,
    hint: Option<SharedString>,
    problem: Option<SharedString>,
}

fn new(label: impl Into<SharedString>, text: Text) -> Field {
    Field { label: label.into(), text, is_bare: false, is_disabled: false, glyph: None, hint: None, problem: None }
}

/// One line of text. For a password or a key, make the state with `.masked(true)`.
pub fn text_field(label: impl Into<SharedString>, state: &Entity<InputState>) -> Field {
    new(label, Text::Line(state.clone()))
}

/// Several lines. The state decides how many: `TextareaState::new(window, cx).auto_grow(2, 8)`.
pub fn text_area(label: impl Into<SharedString>, state: &Entity<TextareaState>) -> Field {
    new(label, Text::Lines(state.clone()))
}

/// A line to search with. Its label is only read out, so give the state a placeholder.
pub fn search_field(label: impl Into<SharedString>, state: &Entity<InputState>) -> Field {
    Field { is_bare: true, glyph: Some(Glyph::Search), ..new(label, Text::Line(state.clone())) }
}

impl Field {
    /// Leaves out the visible label, because the page already says what to write. It is still read out.
    pub fn bare(mut self) -> Self {
        self.is_bare = true;
        self
    }

    pub fn hint(mut self, hint: impl Into<SharedString>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    /// What is wrong with the text, in a full sentence. Nothing when it is right.
    pub fn problem(mut self, problem: Option<impl Into<SharedString>>) -> Self {
        self.problem = problem.map(Into::into);
        self
    }

    pub fn disabled(mut self, is_disabled: bool) -> Self {
        self.is_disabled = is_disabled;
        self
    }
}

impl RenderOnce for Field {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let has_keyboard = match &self.text {
            Text::Line(state) => state.focus_handle(cx),
            Text::Lines(state) => state.focus_handle(cx),
        }
        .is_focused(window);
        let edge = match () {
            () if self.problem.is_some() => of.red,
            () if self.glyph.is_some() => of.line,
            () => of.line_strong,
        };
        let text = match &self.text {
            Text::Line(state) => Input::new(state)
                .aria_label(self.label.clone())
                .disabled(self.is_disabled)
                .appearance(false)
                .xsmall()
                .px_0()
                .into_any_element(),
            // The toolkit keeps four pixels beside the lines for itself.
            Text::Lines(state) => div()
                .mx(px(-4.0))
                .py(rem(0.24))
                .child(
                    Textarea::new(state)
                        .aria_label(self.label.clone())
                        .disabled(self.is_disabled)
                        .appearance(false)
                        .xsmall(),
                )
                .into_any_element(),
        };
        let label = (!self.is_bare).then(|| {
            div()
                .mono(0.4808, cx)
                .font_weight(SEMIBOLD)
                .line_height(relative(1.45))
                .text_color(of.ink_soft)
                .child(self.label)
        });
        let frame = div()
            .flex()
            .items_center()
            .gap(rem(0.3365))
            .min_h(rem(1.4423))
            .px(rem(0.4327))
            .framed(edge)
            .bg(of.paper)
            .text_color(of.ink)
            .ui(0.601, cx)
            .when(has_keyboard, |this| this.focus_line(cx))
            .when(self.is_disabled, |this| this.opacity(0.45))
            .children(self.glyph.map(|glyph| div().text_color(of.ink_faint).child(icon(glyph))))
            .child(div().flex_1().min_w_0().child(text));
        div()
            .flex()
            .flex_col()
            .gap(rem(0.1923))
            .children(label)
            .child(frame)
            .children(self.hint.map(|note| hint(note, cx)))
            .children(self.problem.map(|problem| {
                let problem = hint(problem, cx).role(gpui::Role::Alert).text_color(of.red);
                problem.font_weight(SEMIBOLD).aloud_at_once()
            }))
    }
}
