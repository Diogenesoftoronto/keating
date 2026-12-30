//! Text that the tutor writes: Markdown with code, tables and lists, which can be
//! selected and copied, and may still be arriving.

use gpui::{
    App, Context, Entity, HighlightStyle, SharedString, StyleRefinement, Styled as _,
    base::{TextView, TextViewState, TextViewStyle},
    px, relative,
};

use crate::{
    ActiveLook as _,
    dress::SEMIBOLD,
    look::rem,
    maths::{self, with_dollars},
};

/// Keeps one text. While it arrives, give the whole of it to [`set_prose`] each time.
pub fn prose_state(markdown: &str, cx: &mut Context<TextViewState>) -> TextViewState {
    TextViewState::markdown(&with_dollars(markdown), cx).selectable(true)
}

/// Changes the text. What was there before stays as it is, with what the learner selected in it.
pub fn set_prose(state: &mut TextViewState, markdown: &str, cx: &mut Context<TextViewState>) {
    state.set_text(&with_dollars(markdown), cx);
}

/// Shows a text that may change. For one that never does, `still_prose` needs no state.
pub fn prose(text: &Entity<TextViewState>, cx: &App) -> TextView {
    dress(TextView::new(text), cx)
}

/// Shows a finished text. The id must be its own, for the selection.
pub fn still_prose(id: impl Into<gpui::ElementId>, markdown: impl Into<SharedString>, cx: &App) -> TextView {
    let markdown = markdown.into();
    let markdown = match with_dollars(&markdown) {
        std::borrow::Cow::Borrowed(_) => markdown.clone(),
        std::borrow::Cow::Owned(changed) => changed.into(),
    };
    dress(TextView::markdown(id, markdown).selectable(true), cx)
}

/// Shows a finished text that is Markdown to the letter. In what a tutor writes, `\(` begins a formula; here it is a
/// bracket. For words of strangers, in which every sign with a meaning has a backslash.
pub fn exact_prose(id: impl Into<gpui::ElementId>, markdown: impl Into<SharedString>, cx: &App) -> TextView {
    dress(TextView::markdown(id, markdown).selectable(true), cx)
}

fn dress(view: TextView, cx: &App) -> TextView {
    let look = cx.look();
    let of = look.colours;
    let refine = StyleRefinement::default;
    let heading = |level: u8| {
        StyleRefinement::default()
            .text_size(rem(match level {
                1 => 0.95,
                2 => 0.82,
                _ => 0.7212,
            }))
            .font_weight(SEMIBOLD)
            .line_height(relative(1.3))
    };
    let style = TextViewStyle::default()
        .with_foreground(of.ink)
        .with_muted_foreground(of.ink_soft)
        .with_link(of.green_deep)
        .with_selection(of.green.opacity(0.28))
        .with_border(of.line)
        .with_code_background(of.paper_deep)
        .with_paragraph_gap(rem(0.5288))
        .with_heading(heading)
        .with_code_block(refine().bg(of.paper_deep).border_1().border_color(of.line).rounded(rem(0.1923)))
        .with_inline_code(HighlightStyle { background_color: Some(of.paper_deep), ..HighlightStyle::default() })
        // The toolkit measures columns with 12 pixels beside the text unless it is told what is really there.
        .with_table(refine().border_1().border_color(of.line).rounded(rem(0.1923)).bg(of.card))
        .with_table_head(refine().bg(of.paper_deep).text_color(of.ink_soft).font_weight(SEMIBOLD))
        .with_table_cell(refine().px(px(12.0)).py(rem(0.2885)))
        .with_table_row_hover(of.wash)
        .with_blockquote_style(refine().border_l_2().border_color(of.green).text_color(of.ink_soft).italic())
        .with_dark(look.is_dark());
    view.style(style)
        .plugin(maths::Inline)
        .plugin(maths::Block)
        .font_family(look.fonts.ui.clone())
        .text_size(rem(0.7212))
        .line_height(relative(1.62))
}
