//! Texts as JavaScript measures, trims and compares them. The shared data has
//! JavaScript's limits, and they count UTF-16 units: most letters are one unit,
//! an emoji is two.

use std::{borrow::Cow, cmp::Ordering};

use unicode_normalization::UnicodeNormalization as _;

use crate::number;

/// `text.length`.
pub fn length(text: &str) -> usize {
    if text.is_ascii() { text.len() } else { text.chars().map(char::len_utf16).sum() }
}

/// `text.slice(0, limit)`. A letter that JavaScript would cut in half is left out.
pub fn cut(text: &str, limit: usize) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, letter)| {
        units += letter.len_utf16();
        units > limit
    });
    end.map_or(text, |(end, _)| &text[..end])
}

/// What `\s` matches and `trim` takes away.
pub fn is_space(letter: char) -> bool {
    letter == '\u{feff}' || (letter.is_whitespace() && letter != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub fn is_blank(text: &str) -> bool {
    text.chars().all(is_space)
}

/// The words of a text, `text.trim().split(/\s+/)` without an empty one.
pub fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_space).filter(|word| !word.is_empty())
}

/// The text on one line: every run of white space as one space, and none at its ends.
pub fn collapse(text: &str) -> String {
    words(text).collect::<Vec<_>>().join(" ")
}

/// A number that Keating makes out of a text in many places: FNV-1a over its UTF-16 units.
pub fn mixed(text: &str) -> u32 {
    let mix = |hash: u32, unit: u16| (hash ^ u32::from(unit)).wrapping_mul(16_777_619);
    text.encode_utf16().fold(2_166_136_261, mix)
}

/// The same as a short name, in base 36.
pub fn hash(text: &str) -> String {
    number::base36(mixed(text))
}

/// How many letters have to be added, taken away or changed to make one text out of the other, in UTF-16 units.
pub fn distance(left: &str, right: &str) -> usize {
    let right: Vec<_> = right.encode_utf16().collect();
    let mut row: Vec<_> = (0..=right.len()).collect();
    for (count, letter) in left.encode_utf16().enumerate() {
        let mut before = row[0];
        row[0] = count + 1;
        for (place, other) in right.iter().enumerate() {
            let changed = before + usize::from(letter != *other);
            before = row[place + 1];
            row[place + 1] = changed.min(before + 1).min(row[place] + 1);
        }
    }
    row[right.len()]
}

/// The order in which JavaScript sorts texts.
pub fn compare(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

/// The order in which a learner looks for names, as `localeCompare` has it: signs, digits, then letters. An accent
/// counts only between names that are the same without it, and a capital only after that. Within a script the letters
/// have the order of Unicode.
pub fn compare_names(left: &str, right: &str) -> Ordering {
    const SIGNS: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let is_accent = |letter: char| matches!(letter, '\u{300}'..='\u{36f}' | '\u{3099}' | '\u{309a}');
    let place = |letter: char| match (SIGNS.find(letter), letter) {
        (Some(place), _) => (0, place),
        (_, letter) if letter.is_alphabetic() => (3, 0),
        (_, letter) if letter.is_numeric() => (2, 0),
        // An emoji, and every sign that is not in ASCII.
        _ => (1, 0),
    };
    let letters = |text: &str| -> Vec<_> {
        let letters = text.nfd().filter(|letter| !is_accent(*letter)).flat_map(char::to_lowercase);
        letters.map(|letter| (place(letter), letter)).collect()
    };
    let accents =
        |text: &str| -> String { text.nfd().map(|letter| if is_accent(letter) { letter } else { '\0' }).collect() };
    let order = letters(left).cmp(&letters(right)).then_with(|| accents(left).cmp(&accents(right)));
    // The same name in other letters: a small one comes before the capital.
    order.then_with(|| right.cmp(left))
}

/// Replaces halves of surrogate pairs in a JSON text by U+FFFD, as Node does
/// when it turns text into bytes. JavaScript can cut an emoji in two, JSON then
/// writes the half as `\ud83c`, and Rust's text cannot hold it.
pub fn whole_letters(json: &str) -> Cow<'_, str> {
    let bytes = json.as_bytes();
    let unit = |at: usize| -> Option<u32> {
        let digits = bytes.get(at..at + 6)?.strip_prefix(b"\\u")?;
        // `from_str_radix` would take a sign for a number.
        let is_hex = digits.iter().all(u8::is_ascii_hexdigit);
        is_hex.then(|| u32::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()).flatten()
    };
    let mut repaired = String::new();
    let (mut copied, mut at) = (0, 0);
    while let Some(found) = bytes.get(at..).and_then(|rest| rest.iter().position(|byte| *byte == b'\\')) {
        at += found;
        at += match unit(at) {
            Some(0xd800..=0xdbff) if matches!(unit(at + 6), Some(0xdc00..=0xdfff)) => 12,
            Some(0xd800..=0xdfff) => {
                repaired.push_str(&json[copied..at]);
                repaired.push_str("\\ufffd");
                copied = at + 6;
                6
            }
            Some(_) => 6,
            // Any other escape is a backslash and one letter, which may be a backslash itself.
            None => 2,
        };
    }
    if copied == 0 {
        return json.into();
    }
    repaired.push_str(&json[copied..]);
    repaired.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_and_cuts_in_utf16_units() {
        assert_eq!(length("naïve 😀"), 8);
        assert_eq!(cut("ab😀c", 5), "ab😀c");
        assert_eq!(cut("ab😀c", 4), "ab😀");
        assert_eq!(cut("ab😀c", 3), "ab");
        assert_eq!(cut("", 0), "");
    }

    #[test]
    fn knows_the_spaces_of_javascript() {
        assert_eq!(trim("\u{feff}\u{a0}\n a b \u{2029}\u{3000}"), "a b");
        assert_eq!(trim("\u{85}a\u{200b}"), "\u{85}a\u{200b}");
        assert_eq!(words(" a\u{a0}b\n\nc ").collect::<Vec<_>>(), ["a", "b", "c"]);
        assert!(is_blank(" \u{feff}") && !is_blank("\u{85}"));
    }

    #[test]
    fn counts_the_letters_between_two_texts() {
        for (left, right, count) in [
            ("", "", 0),
            ("", "abc", 3),
            ("abc", "", 3),
            ("kitten", "sitting", 3),
            ("flaw", "lawn", 2),
            ("a😀", "a", 2),
        ] {
            assert_eq!(distance(left, right), count, "{left} {right}");
        }
    }

    #[test]
    fn sorts_an_emoji_before_the_end_of_the_first_plane() {
        assert_eq!(compare("😀", "\u{ff5e}"), Ordering::Less);
        assert_eq!("😀".cmp("\u{ff5e}"), Ordering::Greater);
    }

    #[test]
    fn puts_a_text_on_one_line() {
        assert_eq!(collapse("\n one\u{a0}\u{a0}two\r\n\tthree "), "one two three");
        assert_eq!(collapse(" \n "), "");
    }

    #[test]
    fn replaces_only_halves_of_letters() {
        for (json, whole) in [
            (r#""tides""#, r#""tides""#),
            (r#""\ud83c\udf31""#, r#""\ud83c\udf31""#),
            (r#""\ud83c""#, r#""\ufffd""#),
            (r#""\uDF31 x""#, r#""\ufffd x""#),
            (r#""\ud83c\ud83c\udf31""#, r#""\ufffd\ud83c\udf31""#),
            (r#""\ud83c\n\udf31""#, r#""\ufffd\n\ufffd""#),
            // An escaped backslash before the letter u is not an escape of a letter.
            (r#""\\ud83c""#, r#""\\ud83c""#),
            (r#""\\\ud83c""#, r#""\\\ufffd""#),
            (r#""\u00e9é""#, r#""\u00e9é""#),
            // Broken JSON goes through; the parser refuses it afterwards.
            (r#""\ud8"#, r#""\ud8"#),
            (r#""\u+d83""#, r#""\u+d83""#),
            ("\\", "\\"),
            ("\"\\ué\"", "\"\\ué\""),
        ] {
            assert_eq!(whole_letters(json), whole, "{json}");
        }
    }
}
