//! JSON as JavaScript reads and writes it. What Keating names, compares and
//! signs is made from such texts, so every letter counts.

use std::cmp::Ordering;

use serde_json::{Map, Number, Value};

use crate::{
    number::{self, MAX_SAFE},
    text::{self, whole_letters},
};

/// `JSON.parse`. JavaScript has one kind of number, so `5.0` is read as 5. Half
/// of an emoji, which no Rust text can hold, becomes the sign for a letter that
/// cannot be shown. That is also how a browser draws it.
pub fn parse(text: &str) -> serde_json::Result<Value> {
    serde_json::from_str(&whole_letters(text)).map(plain)
}

/// `JSON.stringify`.
pub fn text(value: &Value) -> String {
    written(value, in_javascript_order)
}

/// Like `text`, with the fields in the order of their names.
pub fn canonical(value: &Value) -> String {
    written(value, |fields| in_javascript_order(by_name(fields)))
}

/// Like `canonical`, except that names which are numbers have no place of their own.
pub fn stable(value: &Value) -> String {
    written(value, by_name)
}

type Fields<'a> = Vec<(&'a String, &'a Value)>;

fn by_name(mut fields: Fields) -> Fields {
    fields.sort_by(|(left, _), (right, _)| text::compare(left, right));
    fields
}

/// JavaScript puts names such as `7` before all others, in the order of their size.
fn in_javascript_order(mut fields: Fields) -> Fields {
    let index = |name: &str| name.parse::<u32>().ok().filter(|index| *index != u32::MAX && index.to_string() == name);
    fields.sort_by(|(left, _), (right, _)| match (index(left), index(right)) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    });
    fields
}

fn written(value: &Value, order: fn(Fields) -> Fields) -> String {
    match value {
        Value::Number(number) => number::text(number.as_f64().unwrap_or(f64::NAN)),
        Value::Array(items) => {
            format!("[{}]", items.iter().map(|item| written(item, order)).collect::<Vec<_>>().join(","))
        }
        Value::Object(fields) => {
            let field = |(name, item)| format!("{}:{}", Value::from(name), written(item, order));
            let fields = order(fields.iter().collect()).into_iter();
            format!("{{{}}}", fields.map(|(name, item)| field((name.as_str(), item))).collect::<Vec<_>>().join(","))
        }
        _ => value.to_string(),
    }
}

/// A number as JSON holds it, without a fraction where there is none.
pub fn number(number: f64) -> Value {
    if number.fract() == 0.0 && number.abs() <= MAX_SAFE as f64 {
        return (number as i64).into();
    }
    Number::from_f64(number).map_or(Value::Null, Value::Number)
}

/// The same value with every number as JavaScript has it.
pub(crate) fn plain(value: Value) -> Value {
    match value {
        Value::Number(ref written) => written.as_f64().map_or(value, number),
        Value::Array(items) => items.into_iter().map(plain).collect(),
        Value::Object(fields) => {
            Value::Object(fields.into_iter().map(|(name, item)| (name, plain(item))).collect::<Map<_, _>>())
        }
        _ => value,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn writes_what_javascript_writes() {
        let value = json!({"b": [1.0, 0.1, 1e21, null, true], "10": "\u{1f}é😀\"\\/", "9": {}, "a": -0.0});
        assert_eq!(text(&value), r#"{"9":{},"10":"\u001fé😀\"\\/","b":[1,0.1,1e+21,null,true],"a":0}"#);
        assert_eq!(canonical(&value), r#"{"9":{},"10":"\u001fé😀\"\\/","a":0,"b":[1,0.1,1e+21,null,true]}"#);
        assert_eq!(stable(&value), r#"{"10":"\u001fé😀\"\\/","9":{},"a":0,"b":[1,0.1,1e+21,null,true]}"#);
    }

    #[test]
    fn reads_numbers_as_one_kind() {
        let value = parse("[5.0, 1e3, -0.0, 0.5, 9007199254740993, 18446744073709551615]").unwrap();
        assert_eq!(value, json!([5, 1000, 0, 0.5, 9_007_199_254_740_992.0, 18_446_744_073_709_551_615.0]));
        assert!(parse("[1e999]").is_err());
    }

    #[test]
    fn keeps_a_text_with_half_an_emoji() {
        assert_eq!(parse(r#""a\ud83db""#).unwrap(), "a\u{fffd}b");
        assert_eq!(parse(r#""\uDE00\ud83d\uDE00\ud83d""#).unwrap(), "\u{fffd}😀\u{fffd}");
        assert_eq!(parse(r#""\\ud83d é\n""#).unwrap(), "\\ud83d é\n");
        assert!(parse(r#""\ud8""#).is_err() && parse("\"\\ud83d\\").is_err() && parse(r#""\u+d83""#).is_err());
    }
}
