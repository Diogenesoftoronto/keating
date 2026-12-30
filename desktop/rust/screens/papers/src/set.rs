//! The words of one paragraph as they stand on the screen. They differ from the paper's own in three ways: small raised
//! and lowered letters have signs of their own, the letters of formulas are plain ones in italics, since few typefaces
//! have the signs that Unicode keeps for them, and the mark before an item of a list stands in the margin.

use std::ops::Range;

use gpui::{FontStyle, HighlightStyle, SharedString};

use crate::paper::{Block, BlockKind};

/// No list numbers its items with a longer mark.
const LONGEST_MARK: usize = 8;

const RAISED: [(&str, &str); 2] =
    [("0123456789+-−–=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁻⁼⁽⁾ⁿⁱ"), ("abcdefghjklmoprstuvwxyz", "ᵃᵇᶜᵈᵉᶠᵍʰʲᵏˡᵐᵒᵖʳˢᵗᵘᵛʷˣʸᶻ")];
const LOWERED: [(&str, &str); 2] =
    [("0123456789+-−–=()", "₀₁₂₃₄₅₆₇₈₉₊₋₋₋₌₍₎"), ("aehijklmnoprstuvx", "ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ")];
/// Stand between small numbers as they are.
const BETWEEN: &str = ",.;:*†‡§ ";

fn small(letter: char, table: &[(&str, &str)]) -> Option<char> {
    if BETWEEN.contains(letter) {
        return Some(letter);
    }
    table.iter().find_map(|(plain, small)| small.chars().nth(plain.chars().position(|other| other == letter)?))
}

/// The plain letter for a sign of mathematics such as 𝑠 or 𝜎, and whether it is one that slants.
fn plain(sign: char) -> Option<(char, bool)> {
    let of = |first: char, at: u32| char::from_u32(first as u32 + at);
    let code = sign as u32;
    let slants = |style: u32, slanted: &[u32]| slanted.contains(&style);
    match code {
        0x210E => Some(('h', true)),
        0x1D400..=0x1D6A3 => {
            let (style, at) = ((code - 0x1D400) / 52, (code - 0x1D400) % 52);
            let letter = if at < 26 { of('A', at)? } else { of('a', at - 26)? };
            // Italic, script, and sans-serif italic, each also in bold.
            Some((letter, slants(style, &[1, 2, 3, 4, 10, 11])))
        }
        0x1D6A4 => Some(('ı', true)),
        0x1D6A5 => Some(('ȷ', true)),
        0x1D6A8..=0x1D7CB => {
            let (style, at) = ((code - 0x1D6A8) / 58, (code - 0x1D6A8) % 58);
            let letter = match at {
                17 => 'ϴ',
                0..=24 => of('Α', at)?,
                25 => '∇',
                26..=50 => of('α', at - 26)?,
                _ => ['∂', 'ϵ', 'ϑ', 'ϰ', 'ϕ', 'ϱ', 'ϖ'][at as usize - 51],
            };
            Some((letter, slants(style, &[1, 2, 4])))
        }
        0x1D7CE..=0x1D7FF => Some((of('0', (code - 0x1D7CE) % 10)?, false)),
        _ => None,
    }
}

/// Words of a paper for a place where they have no styles of their own.
pub(crate) fn readable(text: &SharedString) -> SharedString {
    if text.chars().all(|sign| plain(sign).is_none()) {
        return text.clone();
    }
    text.chars().map(|sign| plain(sign).map_or(sign, |(letter, _)| letter)).collect::<String>().into()
}

pub(crate) struct Set {
    /// What is shown, without the mark.
    pub text: SharedString,
    /// "•", "3." or "[12]", for an item.
    pub mark: Option<SharedString>,
    /// Where the shown text and the paper's own run apart: a place in the one, and the same place in the other.
    steps: Vec<(usize, usize)>,
    /// Letters of a formula, in the shown text.
    slanted: Vec<Range<usize>>,
}

/// The shown text while it grows.
struct Setting<'a> {
    own: &'a str,
    set: Set,
    text: String,
}

impl Setting<'_> {
    /// Puts down one sign for a part of the paper's own text.
    fn sign(&mut self, sign: char, own: Range<usize>, slants: bool) {
        let from = self.text.len();
        self.set.steps.push((from, own.start));
        self.text.push(sign);
        self.set.steps.push((self.text.len(), own.end));
        match self.set.slanted.last_mut().filter(|last| last.end == from) {
            Some(last) if slants => last.end = self.text.len(),
            _ if slants => self.set.slanted.push(from..self.text.len()),
            _ => {}
        }
    }

    fn words(&mut self, span: Range<usize>) {
        let own = self.own;
        for (at, letter) in own[span.clone()].char_indices() {
            match plain(letter) {
                Some((sign, slants)) => {
                    let from = span.start + at;
                    self.sign(sign, from..from + letter.len_utf8(), slants);
                }
                None => self.text.push(letter),
            }
        }
    }
}

impl Set {
    pub(crate) fn new(block: &Block) -> Self {
        let own = block.text.as_ref();
        let mark = match block.kind {
            BlockKind::Item | BlockKind::Reference => mark_of(own),
            _ => None,
        };
        let begins = mark.as_ref().map_or(0, |mark| mark.end);
        let steps = vec![(0, begins)];
        let set = Self { text: SharedString::default(), mark: None, steps, slanted: Vec::new() };
        let mut setting = Setting { own, set, text: String::with_capacity(own.len()) };
        let raised = block.raised.iter().map(|span| (span, &RAISED));
        let mut spans: Vec<_> = raised.chain(block.lowered.iter().map(|span| (span, &LOWERED))).collect();
        spans.sort_by_key(|(span, _)| span[0]);
        let mut at = begins;
        for (&[start, end], table) in spans {
            let Some(words) = own.get(start..end).filter(|_| start >= at) else { continue };
            let sign = |letter: char| small(plain(letter).map_or(letter, |(letter, _)| letter), table);
            // A word of which one letter has no small sign stays as it is.
            let Some(signs) = words.chars().map(sign).collect::<Option<Vec<_>>>() else { continue };
            setting.words(at..start);
            for ((from, letter), sign) in words.char_indices().zip(signs) {
                setting.sign(sign, start + from..start + from + letter.len_utf8(), false);
            }
            at = end;
        }
        setting.words(at..own.len());
        let Setting { set, text, .. } = setting;
        Self { text: text.into(), mark: mark.map(|mark| own[mark].to_owned().into()), ..set }
    }

    /// Where a place in the paper's own text is shown.
    pub(crate) fn shown(&self, own: usize) -> usize {
        let after = self.steps.partition_point(|(_, place)| *place <= own);
        let Some((shown, place)) = after.checked_sub(1).map(|at| self.steps[at]) else { return 0 };
        let next = self.steps.get(after).map_or(self.text.len(), |(shown, _)| *shown);
        (shown + own - place).min(next)
    }

    /// The place in the paper's own text that is shown here.
    pub(crate) fn own(&self, shown: usize) -> usize {
        let after = self.steps.partition_point(|(place, _)| *place <= shown);
        let Some((place, own)) = after.checked_sub(1).map(|at| self.steps[at]) else { return 0 };
        let next = self.steps.get(after).map_or(usize::MAX, |(_, own)| *own);
        (own + shown - place).min(next)
    }

    /// Lays styles over parts of the paper's text. Where they overlap, the later one is put on top of the earlier.
    pub(crate) fn dressed(&self, marks: &[(Range<usize>, HighlightStyle)]) -> Vec<(Range<usize>, HighlightStyle)> {
        let italic = HighlightStyle { font_style: Some(FontStyle::Italic), ..HighlightStyle::default() };
        let marks = marks.iter().map(|(span, style)| (self.shown(span.start)..self.shown(span.end), *style));
        let marks: Vec<_> = self
            .slanted
            .iter()
            .map(|span| (span.clone(), italic))
            .chain(marks)
            .filter(|(span, _)| span.start < span.end)
            .collect();
        let mut edges: Vec<usize> = marks.iter().flat_map(|(span, _)| [span.start, span.end]).collect();
        edges.sort_unstable();
        edges.dedup();
        let piece = |edge: &[usize]| {
            let over = marks.iter().filter(|(span, _)| span.start <= edge[0] && edge[1] <= span.end);
            let style = over.map(|(_, style)| *style).reduce(HighlightStyle::highlight)?;
            Some((edge[0]..edge[1], style))
        };
        edges.windows(2).filter_map(piece).collect()
    }

    /// The word at this place of the shown text.
    pub(crate) fn word_at(&self, shown: usize) -> Range<usize> {
        let text = self.text.as_ref();
        let is_word = |letter: char| letter.is_alphanumeric() || "-'’‐".contains(letter);
        let start = text[..shown].char_indices().rev().take_while(|(_, letter)| is_word(*letter)).last();
        let end = text[shown..].char_indices().find(|(_, letter)| !is_word(*letter));
        start.map_or(shown, |(at, _)| at)..end.map_or(text.len(), |(at, _)| shown + at)
    }
}

/// The number or the dot before an item, with the space behind it.
fn mark_of(text: &str) -> Option<Range<usize>> {
    let (mark, _) = text.split_once(' ')?;
    let inner = mark.trim_start_matches(['(', '[']).trim_end_matches([')', ']', '.', ':']);
    let is_number = inner.len() <= 4 && !inner.is_empty() && inner.chars().all(|letter| letter.is_ascii_alphanumeric());
    let is_dot = matches!(mark, "•" | "–" | "—" | "-" | "◦" | "▪" | "■" | "●" | "○" | "*" | "·" | "‣" | "➢" | "✓");
    // "In 2019" is not a mark, but "2019." could be. A letter alone needs its dot.
    let is_marked = mark.len() > inner.len() && mark.len() <= LONGEST_MARK;
    let is_short =
        inner.chars().count() <= 1 || inner.chars().all(|letter| letter.is_ascii_digit() || "ivxIVX".contains(letter));
    (is_dot || (is_number && is_marked && is_short)).then(|| 0..mark.len() + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn block(kind: &str, text: &str, raised: &[[usize; 2]]) -> Block {
        serde_json::from_value(json!({ "kind": kind, "text": text, "box": [0, 0, 1, 1], "raised": raised }))
            .expect("this is a block")
    }

    #[test]
    fn small_numbers_have_signs_of_their_own() {
        let set = Set::new(&block("paragraph", "as shown12 before", &[[8, 10]]));
        assert_eq!(set.text, "as shown¹² before");
        for own in [0, 8, 9, 10, 17] {
            assert_eq!(set.own(set.shown(own)), own, "{own}");
        }
        assert_eq!(set.shown(10), 8 + "¹²".len());
    }

    #[test]
    fn letters_of_formulas_are_plain_ones_in_italics() {
        let set = Set::new(&block("paragraph", "Let 𝑠 be 𝜎𝑖 of 𝟏𝔼", &[]));
        assert_eq!(set.text, "Let s be σi of 1E");
        let pieces = set.dressed(&[]);
        assert_eq!(pieces.iter().map(|(span, _)| span.clone()).collect::<Vec<_>>(), [4..5, 9..12]);
        for own in [0, 4, 8, 12, 16, 20] {
            assert_eq!(set.own(set.shown(own)), own, "{own}");
        }
        assert_eq!(readable(&"𝑎 𝛼 ℎ".into()), "a α h");
    }

    #[test]
    fn a_raised_word_without_small_letters_stays_as_it_is() {
        assert_eq!(Set::new(&block("paragraph", "May 3RD, 2020", &[[5, 7]])).text, "May 3RD, 2020");
    }

    #[test]
    fn the_mark_of_an_item_stands_apart() {
        for (text, mark, rest) in [
            ("• the first", Some("• "), "the first"),
            ("[12] A. Author", Some("[12] "), "A. Author"),
            ("3. Rest", Some("3. "), "Rest"),
            ("Baddeley, A. (1992)", None, "Baddeley, A. (1992)"),
            ("In 2019", None, "In 2019"),
        ] {
            let set = Set::new(&block("item", text, &[]));
            assert_eq!((set.mark.as_deref(), set.text.as_ref()), (mark, rest));
            assert_eq!(set.own(0), mark.map_or(0, str::len));
        }
    }

    #[test]
    fn styles_that_overlap_are_cut_into_pieces() {
        let set = Set::new(&block("paragraph", "one two three", &[]));
        let (bold, thin) = (
            HighlightStyle { font_weight: Some(gpui::FontWeight::BOLD), ..Default::default() },
            HighlightStyle { fade_out: Some(0.5), ..Default::default() },
        );
        let pieces = set.dressed(&[(0..7, bold), (4..13, thin)]);
        assert_eq!(pieces.iter().map(|(span, _)| span.clone()).collect::<Vec<_>>(), [0..4, 4..7, 7..13]);
        assert_eq!((pieces[1].1.font_weight, pieces[1].1.fade_out), (bold.font_weight, thin.fade_out));
    }

    #[test]
    fn a_word_is_found_around_a_place() {
        let set = Set::new(&block("paragraph", "a well-known effect", &[]));
        assert_eq!(set.word_at(5), 2..12);
        assert_eq!(set.word_at(19), 13..19);
    }
}
