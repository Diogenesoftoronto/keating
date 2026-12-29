//! Reads the shared cases in `desktop/contract/cases`. The recipes for long
//! values are explained in `desktop/contract/README.md`.

use std::{fs, path::Path};

use serde_json::{Map, Value};

pub fn contract(file: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../contract").join(file);
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

pub fn cases(name: &str) -> Value {
    contract(&format!("cases/{name}.json"))
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_else(|| panic!("{value} is not a text"))
}

/// Makes the long value that a recipe describes.
pub fn expand(value: &Value) -> Value {
    let recipe = match value {
        Value::Array(items) => return items.iter().map(expand).collect(),
        Value::Object(fields) => fields.iter().next().filter(|(name, _)| fields.len() == 1 && name.starts_with('$')),
        _ => return value.clone(),
    };
    match recipe.map(|(name, argument)| (name.as_str(), argument)) {
        Some(("$repeat", argument)) => text(&argument[0]).repeat(count(&argument[1])).into(),
        Some(("$join", argument)) => {
            list(argument).iter().map(|part| text(&expand(part)).to_owned()).collect::<String>().into()
        }
        Some(("$fill", argument)) => vec![expand(&argument[0]); count(&argument[1])].into(),
        Some(("$fields", argument)) => {
            let (name, item) = (expand(&argument[1]), expand(&argument[2]));
            let fields = (0..count(&argument[0])).map(|index| (format!("{}{index}", text(&name)), item.clone()));
            Value::Object(fields.collect())
        }
        Some(("$nest", argument)) => {
            (0..count(&argument[0])).fold(expand(&argument[1]), |nested, _| Value::Array(vec![nested]))
        }
        Some(("$any", _)) => value.clone(),
        _ => value.as_object().unwrap().iter().map(|(name, item)| (name.clone(), expand(item))).collect(),
    }
}

fn count(value: &Value) -> usize {
    value.as_u64().unwrap() as usize
}

/// Whether an answer is what a case expects: all of it, or a part when `whole` is false.
pub fn matches(actual: &Value, expected: &Value, whole: bool) -> bool {
    match (actual, expected) {
        (_, Value::Object(fields)) if fields.len() == 1 && fields.contains_key("$any") => true,
        (Value::Object(actual), Value::Object(expected)) => {
            (!whole || actual.len() == expected.len())
                && expected
                    .iter()
                    .all(|(name, item)| actual.get(name).is_some_and(|actual| matches(actual, item, whole)))
        }
        (Value::Array(actual), Value::Array(expected)) => {
            actual.len() == expected.len()
                && actual.iter().zip(expected).all(|(actual, expected)| matches(actual, expected, whole))
        }
        (Value::Number(actual), Value::Number(expected)) => actual.as_f64() == expected.as_f64(),
        _ => actual == expected,
    }
}

/// A case for a message, without its longest parts.
pub fn short(value: &Value) -> String {
    let text = value.to_string();
    if text.chars().count() > 160 { format!("{}…", text.chars().take(160).collect::<String>()) } else { text }
}

/// Makes a case's workspace, and beside it a folder that no request may reach.
#[cfg(unix)]
pub fn plant(root: &Path, outside: &Path, tree: &Map<String, Value>) {
    fs::create_dir_all(root).unwrap();
    fs::create_dir_all(outside).unwrap();
    fs::write(outside.join("secret.txt"), "secret").unwrap();
    for (name, content) in tree {
        let path = root.join(name);
        match content {
            Value::Null => fs::create_dir_all(path).unwrap(),
            Value::String(content) => fs::write(path, content).unwrap(),
            link => {
                let target = text(&link["link"]).replace("{outside}", outside.to_str().unwrap());
                std::os::unix::fs::symlink(target, path).unwrap();
            }
        }
    }
}
