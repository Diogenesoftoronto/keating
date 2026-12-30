//! The Markdown of one line, as the reader writes it: words, code, strong and emphasised words, and links. Whole
//! paragraphs are drawn by the kit. This is for rows, titles and names, which are one control or one label.

use gpui::{App, Font, FontStyle, FontWeight, IntoElement, Pixels, StyledText, TextRun, Window, WrappedLine, font};
use keating_kit::ActiveLook as _;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Piece {
    pub text: String,
    pub is_code: bool,
    pub is_strong: bool,
    pub is_slanted: bool,
    /// Where it leads.
    pub go: Option<String>,
}

/// Takes the line apart. What is no mark is text.
pub fn pieces(markdown: &str) -> Vec<Piece> {
    let mut found = Vec::new();
    read(markdown, &Piece::default(), &mut found);
    found
}

/// The words alone, for a screen reader or for a field that knows no Markdown.
pub fn plain(markdown: &str) -> String {
    pieces(markdown).into_iter().map(|piece| piece.text).collect()
}

/// The first place that the line leads to.
pub fn first_link(markdown: &str) -> Option<String> {
    pieces(markdown).into_iter().find_map(|piece| piece.go)
}

fn read(markdown: &str, style: &Piece, found: &mut Vec<Piece>) {
    let mut text = String::new();
    let mut rest = markdown;
    let say = |text: &mut String, found: &mut Vec<Piece>| {
        if !text.is_empty() {
            found.push(Piece { text: std::mem::take(text), ..style.clone() });
        }
    };
    while let Some(letter) = rest.chars().next() {
        let after = &rest[letter.len_utf8()..];
        match letter {
            '\\' => {
                let Some(next) = after.chars().next() else { break };
                if next == '\n' || next.is_ascii_punctuation() {
                    text.push(next);
                } else {
                    text.extend(['\\', next]);
                }
                rest = &after[next.len_utf8()..];
                continue;
            }
            '`' => {
                let length = rest.len() - rest.trim_start_matches('`').len();
                let (fence, inside) = rest.split_at(length);
                if let Some((code, behind)) = closing(inside, fence) {
                    say(&mut text, found);
                    let bare = code.strip_prefix(' ').and_then(|code| code.strip_suffix(' ')).unwrap_or(code);
                    found.push(Piece { text: bare.to_owned(), is_code: true, ..style.clone() });
                    rest = behind;
                    continue;
                }
            }
            '*' => {
                let is_strong = after.starts_with('*');
                let mark = if is_strong { "**" } else { "*" };
                if let Some((inside, behind)) = until(&rest[mark.len()..], mark) {
                    say(&mut text, found);
                    let mut style = style.clone();
                    if is_strong {
                        style.is_strong = true;
                    } else {
                        style.is_slanted = true;
                    }
                    read(inside, &style, found);
                    rest = behind;
                    continue;
                }
            }
            '[' => {
                let link = until(after, "](").and_then(|(words, behind)| Some((words, behind.split_once(')')?)));
                if let Some((words, (go, behind))) = link {
                    say(&mut text, found);
                    read(words, &Piece { go: Some(go.to_owned()), ..style.clone() }, found);
                    rest = behind;
                    continue;
                }
            }
            _ => {}
        }
        text.push(letter);
        rest = after;
    }
    say(&mut text, found);
}

/// What stands before exactly this many backticks, and what behind them.
fn closing<'a>(text: &'a str, fence: &str) -> Option<(&'a str, &'a str)> {
    let mut from = 0;
    while let Some(at) = text[from..].find('`') {
        let start = from + at;
        let run = text[start..].len() - text[start..].trim_start_matches('`').len();
        if run == fence.len() {
            return Some((&text[..start], &text[start + run..]));
        }
        from = start + run;
    }
    None
}

/// What stands before the next mark that is neither escaped nor in code, and what behind it.
fn until<'a>(text: &'a str, mark: &str) -> Option<(&'a str, &'a str)> {
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        if let Some(after) = rest.strip_prefix(mark) {
            return Some((&text[..at], after));
        }
        let letter = rest.chars().next()?;
        at += match letter {
            '\\' => 1 + rest[1..].chars().next().map_or(0, char::len_utf8),
            '`' => {
                let run = rest.len() - rest.trim_start_matches('`').len();
                match closing(&rest[run..], &rest[..run]) {
                    Some((code, _)) => 2 * run + code.len(),
                    None => run,
                }
            }
            '*' if rest.starts_with("**") => 2,
            letter => letter.len_utf8(),
        };
    }
    None
}

/// Draws the line in the text style around it, with code in the typeface for code. Links are only words here.
pub fn line(markdown: &str, window: &Window, cx: &App) -> impl IntoElement + use<> {
    let (shown, runs) = dressed(markdown, window, cx);
    StyledText::new(shown).with_runs(runs)
}

/// The same in at most so many rows of this width. What is left over becomes an ellipsis.
pub fn cut(markdown: &str, rows: usize, width: Pixels, window: &Window, cx: &App) -> impl IntoElement + use<> {
    let (mut shown, mut runs) = dressed(markdown, window, cx);
    let size = window.text_style().font_size.to_pixels(window.rem_size());
    let laid = window.text_system().shape_text(shown.clone().into(), size, &runs, Some(width), None);
    if let Some(end) = laid.ok().and_then(|lines| end_of_row(&lines, rows)) {
        // The ellipsis takes the room of the last letters. After a word it stands alone.
        let end = shown[..end].trim_end().char_indices().rev().nth(1).map_or(0, |(at, _)| at);
        let kept = shown[..end].trim_end_matches(|letter: char| !letter.is_alphanumeric()).len();
        shown.truncate(kept);
        let mut left = kept;
        runs.retain_mut(|run| {
            run.len = run.len.min(left);
            left -= run.len;
            run.len > 0
        });
        if let Some(last) = runs.last_mut() {
            last.len += '…'.len_utf8();
            shown.push('…');
        }
    }
    StyledText::new(shown).with_runs(runs)
}

/// Where the text goes past its last row, in bytes. Nothing when it fits.
fn end_of_row(lines: &[WrappedLine], rows: usize) -> Option<usize> {
    let (mut row, mut start) = (0, 0);
    for line in lines {
        let breaks = line.wrap_boundaries();
        if row + breaks.len() >= rows {
            let at = breaks.get(rows - row - 1)?;
            return Some(start + line.runs()[at.run_ix].glyphs[at.glyph_ix].index);
        }
        row += breaks.len() + 1;
        start += line.len() + 1;
        if row == rows && start < lines.iter().map(|line| line.len() + 1).sum::<usize>() {
            return Some(start - 1);
        }
    }
    None
}

fn dressed(markdown: &str, window: &Window, cx: &App) -> (String, Vec<TextRun>) {
    let style = window.text_style();
    let around = style.font();
    let code = font(cx.look().fonts.code.clone());
    let (mut shown, mut runs) = (String::new(), Vec::new());
    for piece in pieces(markdown) {
        let weight = if piece.is_strong { FontWeight::SEMIBOLD } else { around.weight };
        let slant = if piece.is_slanted { FontStyle::Italic } else { around.style };
        let font = if piece.is_code {
            Font { fallbacks: around.fallbacks.clone(), weight, ..code.clone() }
        } else {
            Font { weight, style: slant, ..around.clone() }
        };
        shown.push_str(&piece.text);
        runs.push(TextRun {
            len: piece.text.len(),
            font,
            color: style.color,
            background_color: None,
            underline: style.underline,
            strikethrough: None,
        });
    }
    (shown, runs)
}

/// A title in which code stands between backticks, as Markdown of one line.
pub fn spans(title: &str) -> String {
    let text = |part: &str| {
        part.chars().fold(String::new(), |mut line, letter| {
            if letter.is_ascii_punctuation() {
                line.push('\\');
            }
            line.push(letter);
            line
        })
    };
    let parts: Vec<_> = title.split('`').collect();
    if parts.len().is_multiple_of(2) {
        return text(title);
    }
    let part = |(index, part): (usize, &&str)| if index % 2 == 1 { format!("`{part}`") } else { text(part) };
    parts.iter().enumerate().map(part).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(markdown: &str) -> Vec<(String, &'static str)> {
        let kind = |piece: &Piece| match piece {
            Piece { go: Some(_), is_code: true, .. } => "linked code",
            Piece { go: Some(_), .. } => "link",
            Piece { is_code: true, .. } => "code",
            Piece { is_strong: true, .. } => "strong",
            Piece { is_slanted: true, .. } => "slanted",
            _ => "",
        };
        pieces(markdown).iter().map(|piece| (piece.text.clone(), kind(piece))).collect()
    }

    #[test]
    fn takes_a_line_apart() {
        let word = |text: &str, kind| (text.to_owned(), kind);
        assert_eq!(words(r"a \*b\* \`c\`"), [word("a *b* `c`", "")]);
        assert_eq!(words("say `` a`b `` now"), [word("say ", ""), word("a`b", "code"), word(" now", "")]);
        assert_eq!(
            words("**bold `x`**, *soft*"),
            [word("bold ", "strong"), word("x", "code"), word(", ", ""), word("soft", "slanted")]
        );
        assert_eq!(
            words(r"in [`a*b`](code:a) and [x\]y](part:b)"),
            [word("in ", ""), word("a*b", "linked code"), word(" and ", ""), word("x]y", "link")]
        );
        assert_eq!(plain("5` long, * and [ stay"), "5` long, * and [ stay");
        assert_eq!(first_link("[a](code:b)").as_deref(), Some("code:b"));
    }
}
