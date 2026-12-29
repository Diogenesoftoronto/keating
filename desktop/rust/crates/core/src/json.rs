//! Text and JSON as the JavaScript of the web app means them. What it stored must read the same here.

use std::borrow::Cow;

/// The length of a text as JavaScript counts it, in UTF-16 units.
pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whether JavaScript's `trim()` leaves nothing of the text. It also takes away
/// the byte order mark, and leaves U+0085 alone.
pub fn is_blank(text: &str) -> bool {
    text.chars().all(|letter| letter == '\u{feff}' || (letter.is_whitespace() && letter != '\u{85}'))
}

/// Replaces halves of surrogate pairs by U+FFFD, as Node does when it turns text
/// into bytes. JavaScript can cut a text inside an emoji, and JSON writes the
/// half that is left as `\ud83c`; Rust's text cannot hold it.
pub fn whole_letters(json: &str) -> Cow<'_, str> {
    let bytes = json.as_bytes();
    let unit = |at: usize| -> Option<u32> {
        let digits = bytes.get(at..at + 6)?;
        if &digits[..2] != b"\\u" {
            return None;
        }
        std::str::from_utf8(&digits[2..]).ok().and_then(|digits| u32::from_str_radix(digits, 16).ok())
    };
    let mut repaired = String::new();
    let (mut copied, mut at) = (0, 0);
    while let Some(found) = bytes[at..].iter().position(|byte| *byte == b'\\') {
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
        if at >= bytes.len() {
            break;
        }
    }
    if copied == 0 {
        return Cow::Borrowed(json);
    }
    repaired.push_str(&json[copied..]);
    Cow::Owned(repaired)
}

#[cfg(test)]
mod tests {
    use super::*;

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
            ("\\", "\\"),
            ("\"\\ué\"", "\"\\ué\""),
        ] {
            assert_eq!(whole_letters(json), whole, "{json}");
        }
    }

    #[test]
    fn measures_like_javascript() {
        assert_eq!(units("a😀é"), 4);
        assert!(is_blank(" \n\t\u{a0}\u{feff}\u{2028}"));
        assert!(!is_blank("\u{85}"));
        assert!(is_blank(""));
    }
}
