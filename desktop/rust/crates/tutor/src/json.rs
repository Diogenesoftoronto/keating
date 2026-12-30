//! JSON as models write it: unfinished, or with small mistakes.

use std::borrow::Cow;

use keating_contracts::text::whole_letters;
use serde_json::{Map, Value};

/// Deeper nesting than any tool asks for, and shallow enough for the stack.
const MAX_DEPTH: usize = 128;

pub fn parse(text: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&whole_letters(text))
}

/// Reads JSON whose texts hold raw line breaks or backslashes that belong to nothing.
pub fn parse_repaired(text: &str) -> serde_json::Result<Value> {
    parse(text).or_else(|error| match repair(text) {
        Cow::Owned(repaired) => parse(&repaired),
        Cow::Borrowed(_) => Err(error),
    })
}

/// The arguments of a tool call, also while they still arrive. What cannot be read is an empty object.
pub fn arguments(text: &str) -> Value {
    let partial = |text: &str| Partial { text, at: 0, depth: 0 }.value();
    parse_repaired(text)
        .ok()
        .or_else(|| {
            let begun = partial(text.trim()).or_else(|| partial(repair(text).trim()));
            begun.filter(|value| !value.is_null())
        })
        .unwrap_or_else(|| Map::new().into())
}

fn repair(text: &str) -> Cow<'_, str> {
    let mut repaired = String::with_capacity(text.len());
    let mut in_text = false;
    let mut rest = text.char_indices();
    while let Some((at, letter)) = rest.next() {
        match letter {
            '"' => {
                in_text = !in_text;
                repaired.push('"');
            }
            '\\' if in_text => {
                let after = &text[at + 1..];
                let is_escape = match after.bytes().next() {
                    Some(b'u') => after.as_bytes().get(1..5).is_some_and(|code| code.iter().all(u8::is_ascii_hexdigit)),
                    Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => true,
                    _ => false,
                };
                repaired.push('\\');
                if is_escape {
                    repaired.extend(rest.next().map(|(_, letter)| letter));
                } else if !after.starts_with('u') {
                    repaired.push('\\');
                }
            }
            '\0'..='\x1f' if in_text => repaired.push_str(&format!("\\u{:04x}", letter as u32)),
            _ => repaired.push(letter),
        }
    }
    if repaired == text { Cow::Borrowed(text) } else { Cow::Owned(repaired) }
}

/// Reads as much of a JSON text as there is, as the JavaScript library
/// `partial-json` does. A list or an object ends at the first thing in it that
/// cannot be read; nothing means that not even its beginning could be.
struct Partial<'a> {
    text: &'a str,
    /// Always between two letters.
    at: usize,
    depth: usize,
}

impl<'a> Partial<'a> {
    fn rest(&self) -> &'a str {
        &self.text[self.at..]
    }

    fn next_is(&self, letter: char) -> bool {
        self.rest().starts_with(letter)
    }

    fn step(&mut self) {
        self.at += self.rest().chars().next().map_or(0, char::len_utf8);
    }

    fn step_over(&mut self, letter: char) {
        if self.next_is(letter) {
            self.step();
        }
    }

    fn skip_blank(&mut self) {
        self.at = self.text.len() - self.rest().trim_start_matches([' ', '\n', '\r', '\t']).len();
    }

    fn value(&mut self) -> Option<Value> {
        self.skip_blank();
        match self.rest().chars().next()? {
            '"' => self.string().map(Value::String),
            '{' => self.nested(Self::object),
            '[' => self.nested(Self::list),
            _ => self.word().or_else(|| self.number()),
        }
    }

    fn nested(&mut self, read: fn(&mut Self) -> Value) -> Option<Value> {
        if self.depth == MAX_DEPTH {
            return None;
        }
        self.depth += 1;
        self.step();
        let value = read(self);
        self.depth -= 1;
        Some(value)
    }

    fn object(&mut self) -> Value {
        let mut fields = Map::new();
        self.skip_blank();
        while !self.rest().is_empty() && !self.next_is('}') {
            let Some(name) = self.string() else { return fields.into() };
            self.skip_blank();
            self.step();
            let Some(value) = self.value() else { return fields.into() };
            fields.insert(name, value);
            self.skip_blank();
            self.step_over(',');
            self.skip_blank();
        }
        self.step();
        fields.into()
    }

    fn list(&mut self) -> Value {
        let mut items = Vec::new();
        self.skip_blank();
        while !self.next_is(']') {
            let Some(item) = self.value() else { return items.into() };
            items.push(item);
            self.skip_blank();
            self.step_over(',');
            self.skip_blank();
        }
        self.step();
        items.into()
    }

    /// A word, or the beginning of one at the end of the text. JSON has no
    /// numbers that are infinite or none, but models write them.
    fn word(&mut self) -> Option<Value> {
        const WORDS: [(&str, Value); 6] = [
            ("null", Value::Null),
            ("true", Value::Bool(true)),
            ("false", Value::Bool(false)),
            ("Infinity", Value::Null),
            ("-Infinity", Value::Null),
            ("NaN", Value::Null),
        ];
        let rest = self.rest();
        let is_here = |word: &str| rest.starts_with(word) || (word.starts_with(rest) && rest != "-");
        let (word, value) = WORDS.into_iter().find(|(word, _)| is_here(word))?;
        self.at += word.len().min(rest.len());
        Some(value)
    }

    fn string(&mut self) -> Option<String> {
        let begun = self.rest();
        self.step();
        let mut is_escaped = false;
        let end = self.rest().bytes().position(|byte| {
            let is_end = byte == b'"' && !is_escaped;
            is_escaped = byte == b'\\' && !is_escaped;
            is_end
        });
        let read = |text: &str| parse(text).ok().and_then(|value| value.as_str().map(str::to_owned));
        if let Some(end) = end {
            self.at += end + 1;
            return read(&begun[..begun.len() - self.rest().len()]);
        }
        self.at = self.text.len();
        let begun = &begun[..begun.len() - usize::from(is_escaped)];
        // It can also end inside an escape such as `\u00`.
        read(&format!("{begun}\"")).or_else(|| read(&format!("{}\"", &begun[..begun.rfind('\\')?])))
    }

    fn number(&mut self) -> Option<Value> {
        let rest = self.rest();
        let number = &rest[..rest.find([',', ']', '}']).unwrap_or(rest.len())];
        self.at += number.len();
        // `1.5e-` is a number whose exponent is still to come.
        parse(number).or_else(|error| parse(&number[..number.rfind('e').ok_or(error)?])).ok()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_same_as_javascript() {
        keating_cases::hold("streaming-json", |call, args, _| match call {
            "parseStreamingJson" => keating_cases::gives(arguments(&args.get::<String>(0))),
            _ => panic!("{call} is not written in Rust"),
        });
    }

    #[test]
    fn survives_every_cut_and_every_kind_of_nonsense() {
        let hostile = [
            r#"{"é":[1,-2.5e-3,"\ud83c\udf0a\u00e9\\",{"☕":null}],"b":tru"#,
            r#"{☕☕:☕,"a"☕"b",[☕]☕}"#,
            "{\"a\":\"\\",
            r#"[[[{"a":[}]}]"#,
            r#"{"a"é1}"#,
            "\"é",
            "é",
            "-",
        ];
        for text in hostile {
            for (at, _) in text.char_indices().chain([(text.len(), ' ')]) {
                assert!(!arguments(&text[..at]).is_null());
                assert!(!arguments(&text[at..]).is_null());
            }
        }
        for bracket in ["[", "{\"a\":"] {
            assert!(!arguments(&bracket.repeat(100_000)).is_null());
        }
    }

    #[test]
    fn shows_half_a_letter_as_one_that_cannot_be_read() {
        assert_eq!(arguments(r#"{"a":"Tides \ud83c\udf"#), json!({ "a": "Tides \u{fffd}" }));
    }

    #[test]
    fn forgives_a_comma_before_the_end() {
        assert_eq!(arguments(r#"{"a":{"b":[1, ], }, "c":2, }"#), json!({ "a": { "b": [1] }, "c": 2 }));
    }
}
