//! JSON as the page's JavaScript means it.

use std::borrow::Cow;

use serde::de::{self, DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};

use crate::failure::{Result, told};

const MAX_BYTES: usize = 64 * 1024;
const MAX_DEPTH: usize = 12;
const MAX_VALUES: usize = 1_000;

const TOO_LARGE: &str = "RPC payload is too large.";
const TOO_DEEP: &str = "RPC payload is too deeply nested.";
const TOO_MANY: &str = "RPC payload has too many values.";
const NOT_JSON: &str = "RPC payload must be JSON-compatible.";

/// The length of a text as JavaScript counts it, in UTF-16 units.
pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whether JavaScript's `trim()` leaves nothing of the text. It also takes away
/// the byte order mark, and leaves U+0085 alone.
pub fn is_blank(text: &str) -> bool {
    text.chars().all(|letter| letter == '\u{feff}' || (letter.is_whitespace() && letter != '\u{85}'))
}

/// The text as a JSON string.
pub(crate) fn quoted(text: &str) -> String {
    serde_json::to_string(text).expect("a text is JSON")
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

/// Refuses a store or credential request that is too large, too deep or too
/// full, in the order in which the Electron app looks at them.
pub fn check_bounds(json: &str) -> Result<()> {
    let json = whole_letters(json);
    let mut measure = Measure { values: 0, bytes: 0, refusal: None };
    let mut reader = serde_json::Deserializer::from_str(&json);
    let read = Level { measure: &mut measure, depth: 0 }.deserialize(&mut reader).and_then(|()| reader.end());
    if let Some(refusal) = measure.refusal {
        return Err(told(refusal));
    }
    read.map_err(|_| told(NOT_JSON))?;
    // Quotes, escapes and commas count too.
    if json.len() > MAX_BYTES { Err(told(TOO_LARGE)) } else { Ok(()) }
}

struct Measure {
    values: usize,
    bytes: usize,
    refusal: Option<&'static str>,
}

impl Measure {
    fn refuse<E: de::Error>(&mut self, refusal: &'static str) -> E {
        self.refusal = Some(refusal);
        E::custom(refusal)
    }

    fn text<E: de::Error>(&mut self, text: &str) -> Result<(), E> {
        self.bytes += text.len();
        if self.bytes > MAX_BYTES { Err(self.refuse(TOO_LARGE)) } else { Ok(()) }
    }
}

struct Level<'a> {
    measure: &'a mut Measure,
    depth: usize,
}

impl<'de> DeserializeSeed<'de> for Level<'_> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, reader: D) -> Result<(), D::Error> {
        if self.depth > MAX_DEPTH {
            return Err(self.measure.refuse(TOO_DEEP));
        }
        self.measure.values += 1;
        if self.measure.values > MAX_VALUES {
            return Err(self.measure.refuse(TOO_MANY));
        }
        reader.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Level<'_> {
    type Value = ();

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a JSON value")
    }

    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }

    fn visit_bool<E>(self, _: bool) -> Result<(), E> {
        Ok(())
    }

    fn visit_i64<E>(self, _: i64) -> Result<(), E> {
        Ok(())
    }

    fn visit_u64<E>(self, _: u64) -> Result<(), E> {
        Ok(())
    }

    fn visit_f64<E>(self, _: f64) -> Result<(), E> {
        Ok(())
    }

    fn visit_str<E: de::Error>(self, text: &str) -> Result<(), E> {
        self.measure.text(text)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<(), A::Error> {
        while items.next_element_seed(Level { measure: self.measure, depth: self.depth + 1 })?.is_some() {}
        Ok(())
    }

    fn visit_map<A: MapAccess<'de>>(self, mut fields: A) -> Result<(), A::Error> {
        while let Some(name) = fields.next_key::<Cow<'de, str>>()? {
            self.measure.text(&name)?;
            fields.next_value_seed(Level { measure: self.measure, depth: self.depth + 1 })?;
        }
        Ok(())
    }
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

    #[test]
    fn refuses_what_is_not_json() {
        for text in ["", "{", "[1,]", "{} {}", "nul", "\"\\x\"", "1e999"] {
            assert_eq!(check_bounds(text), Err(told(NOT_JSON)), "{text}");
        }
    }
}
