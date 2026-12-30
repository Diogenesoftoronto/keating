//! The one bordered thing around an activity: what it is, its content, and what can be done.

use gpui::{
    AnyElement, App, IntoElement, ParentElement, RenderOnce, SharedString, Styled as _, Window, div, prelude::*,
    relative,
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, glyph, heading, icon, rem};

#[derive(IntoElement)]
pub struct Frame {
    glyph: Glyph,
    kind: SharedString,
    title: Option<SharedString>,
    tools: Vec<AnyElement>,
    stage: Option<AnyElement>,
    footer: Vec<AnyElement>,
    children: Vec<AnyElement>,
}

/// `frame(Glyph::Quiz, "Quiz").title("Tides").child(…)`
pub fn frame(glyph: Glyph, kind: impl Into<SharedString>) -> Frame {
    Frame {
        glyph,
        kind: kind.into(),
        title: None,
        tools: Vec::new(),
        stage: None,
        footer: Vec::new(),
        children: Vec::new(),
    }
}

impl Frame {
    pub fn title(mut self, title: impl Into<SharedString>) -> Self {
        self.title = Some(title.into());
        self
    }

    /// Something small at the right of the head, such as a clock.
    pub fn tool(mut self, tool: impl IntoElement) -> Self {
        self.tools.push(tool.into_any_element());
        self
    }

    /// A drawing right under the head. It reaches the edges of the frame.
    pub fn stage(mut self, stage: impl IntoElement) -> Self {
        self.stage = Some(stage.into_any_element());
        self
    }

    /// A button in the row at the bottom.
    pub fn footer(mut self, element: impl IntoElement) -> Self {
        self.footer.push(element.into_any_element());
        self
    }
}

impl ParentElement for Frame {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(children);
    }
}

impl RenderOnce for Frame {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let title =
            self.title.map(|title| heading(3, title, cx).text_size(rem(0.673)).line_height(relative(1.4)).min_w_0());
        div()
            .flex()
            .flex_col()
            .min_w_0()
            .framed(of.line)
            .bg(of.paper)
            .text_color(of.ink)
            .ui(0.625, cx)
            .line_height(relative(1.48))
            .child(
                div()
                    .group(glyph::HOST)
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.34))
                    .py(rem(0.34))
                    .px(rem(0.58))
                    .border_b_1()
                    .border_color(of.line_soft)
                    .child(icon(self.glyph).size(16.0))
                    .children(title)
                    .child(div().mono(0.5, cx).text_color(of.ink_soft).child(self.kind))
                    .child(div().flex_1())
                    .children(self.tools),
            )
            .children(self.stage)
            .children(
                (!self.children.is_empty()).then(|| {
                    div().flex().flex_col().gap(rem(0.48)).py(rem(0.48)).px(rem(0.58)).children(self.children)
                }),
            )
            .children((!self.footer.is_empty()).then(|| {
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.34))
                    .py(rem(0.34))
                    .px(rem(0.58))
                    .border_t_1()
                    .border_color(of.line_soft)
                    .children(self.footer)
            }))
    }
}
