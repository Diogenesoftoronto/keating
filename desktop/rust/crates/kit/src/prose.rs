//! Text that the tutor writes: Markdown with code, tables, lists, formulas and maps,
//! which can be selected and copied, and may still be arriving.
//!
//! A text shows at once only the pictures that stand in it. One from the web is
//! loaded when the learner asks for it: see [`crate::picture`].

use std::sync::Arc;

use gpui::{
    App, Context, Entity, HighlightStyle, ImageCacheError, ImageSource, SharedString, SharedUri, StyleRefinement,
    Styled as _,
    base::{TextView, TextViewState, TextViewStyle},
    px, relative,
};

use crate::{
    ActiveLook as _, chart,
    dress::SEMIBOLD,
    look::{Typeface, rem},
    maths::{self, with_dollars},
    picture::Alone,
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
    // The three look equally large at these sizes.
    let size = match look.choices.reply_typeface {
        Typeface::Serif => 0.7692,
        Typeface::Sans => 0.7212,
        Typeface::Mono => 0.65,
    };
    let refine = StyleRefinement::default;
    let heading = move |level: u8| {
        StyleRefinement::default()
            .text_size(rem(match level {
                1 => 0.95,
                2 => 0.82,
                _ => size,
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
        .image_source(inside)
        .plugin(maths::Inline)
        .plugin(maths::Block)
        .plugin(chart::Fence)
        .plugin(Alone)
        .font_family(look.fonts.reading.clone())
        .text_size(rem(size))
        .line_height(relative(1.62))
}

/// The kinds of pictures that can stand in a text itself.
const PICTURES: [&str; 5] =
    ["data:image/png;", "data:image/jpeg;", "data:image/jpg;", "data:image/webp;", "data:image/gif;"];

/// A picture in the middle of a sentence. One from the web is described there.
fn inside(address: &SharedUri) -> ImageSource {
    if PICTURES.iter().any(|kind| address.starts_with(kind)) {
        return ImageSource::from(address.clone());
    }
    ImageSource::Custom(Arc::new(|_, _| {
        Some(Err(ImageCacheError::Asset("Keating does not load this picture by itself.".into())))
    }))
}

/// A text in one line without its marks, for a list and for a screen reader. Of a picture its description is left,
/// of a link its words.
pub fn one_line(markdown: &str) -> String {
    let mut line = String::with_capacity(markdown.len());
    let mut rest = markdown;
    while let Some(start) = rest.find('[') {
        let (before, link) = rest.split_at(start);
        let ends = link.find("](").and_then(|middle| Some((middle, middle + link[middle..].find(')')? + 1)));
        let ends = ends.filter(|(middle, _)| !link[1..*middle].contains(['[', '\n']));
        if let Some((middle, end)) = ends {
            line.push_str(before.strip_suffix('!').unwrap_or(before));
            line.push_str(&link[1..middle]);
            rest = &link[end..];
        } else {
            line.push_str(&rest[..=start]);
            rest = &link[1..];
        }
    }
    line.push_str(rest);
    let line = line.replace("```", " ").replace(['`', '*', '#'], "").replace(r"\(", "").replace(r"\)", "");
    let line = line.replace(r"\[", " ").replace(r"\]", " ");
    line.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::one_line;

    #[test]
    fn a_text_in_one_line() {
        for (markdown, line) in [
            ("**What** is\n\n`this`? ![A tide](data:image/png;base64,AA==) End", "What is this? A tide End"),
            ("Read [the first page](https://a.example/x) again", "Read the first page again"),
            ("![broken", "![broken"),
            ("a[0] and b[1](2)", "a[0] and b1"),
            (r"It is \(d^3\), so \[x\] ends", "It is d^3, so x ends"),
            ("## Two\n- tides", "Two - tides"),
        ] {
            assert_eq!(one_line(markdown), line, "{markdown}");
        }
    }
}
