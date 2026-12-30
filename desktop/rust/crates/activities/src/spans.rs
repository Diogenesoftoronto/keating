//! A short text in which `code` stands between backticks, as in a question.

use gpui::{
    App, Font, FontFeatures, FontWeight, IntoElement, RenderOnce, SharedString, StyledText, TextRun, Window, font,
};
use keating_kit::{ActiveLook as _, dress};

/// The text without its backticks, and with code in the typeface for code.
pub fn with_code(text: &str, weight: FontWeight, window: &Window, cx: &App) -> impl IntoElement + use<> {
    let look = cx.look();
    let style = window.text_style();
    let plain = Font { weight, ..style.font() };
    let code =
        Font { fallbacks: plain.fallbacks.clone(), features: FontFeatures::default(), ..font(look.fonts.code.clone()) };
    let (mut shown, mut runs) = (String::new(), Vec::new());
    for (index, piece) in pieces(text).into_iter().enumerate() {
        let is_code = index % 2 == 1;
        if piece.is_empty() {
            continue;
        }
        shown.push_str(piece);
        runs.push(TextRun {
            len: piece.len(),
            font: if is_code { code.clone() } else { plain.clone() },
            color: style.color,
            background_color: is_code.then_some(look.colours.paper_deep),
            underline: None,
            strikethrough: None,
        });
    }
    StyledText::new(shown).with_runs(runs)
}

/// The same in the text style of its place, which is only known when it is drawn.
#[derive(IntoElement)]
pub(crate) struct WithCode(pub SharedString);

impl RenderOnce for WithCode {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        with_code(&self.0, window.text_style().font_weight, window, cx)
    }
}

/// The words alone, for a screen reader or a control that shows plain text.
pub(crate) fn bare(text: &str) -> String {
    pieces(text).concat()
}

/// Text and code in turns, beginning with text. A backtick without a partner is a backtick.
fn pieces(text: &str) -> Vec<&str> {
    let pieces: Vec<_> = text.split('`').collect();
    if pieces.len() % 2 == 1 { pieces } else { vec![text] }
}

/// How bold the question itself is.
pub(crate) const PROMPT: FontWeight = dress::SEMIBOLD;

#[cfg(test)]
mod tests {
    use super::pieces;

    #[test]
    fn code_stands_between_two_backticks() {
        assert_eq!(pieces("What does `len()` give?"), ["What does ", "len()", " give?"]);
        assert_eq!(pieces("`a` and `b`"), ["", "a", " and ", "b", ""]);
        assert_eq!(pieces("It's 5` long"), ["It's 5` long"]);
        assert_eq!(pieces(""), [""]);
    }
}
