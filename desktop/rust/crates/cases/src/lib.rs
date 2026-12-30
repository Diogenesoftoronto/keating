//! Reads the shared cases in `desktop/contract`. The recipes for long values are
//! explained in `desktop/contract/README.md`.
//!
//! `cases` are written by hand for what a desktop app does with the computer.
//! `rules` are calls to pure TypeScript functions with their recorded results;
//! `hold` runs them against the Rust version.

use std::{
    env, fs,
    path::{Path, PathBuf},
};

use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

pub fn contract(file: &str) -> Value {
    // A shared Cargo target can contain this helper built in a different checkout.
    // Cargo runs every test in a member under rust/crates or rust/screens.
    let member = env::var_os("CARGO_MANIFEST_DIR").unwrap_or_else(|| env!("CARGO_MANIFEST_DIR").into());
    let path = PathBuf::from(member).join("../../../contract").join(file);
    let bytes = fs::read(&path).unwrap_or_else(|error| panic!("Cannot read {}: {error}", path.display()));
    serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("Cannot parse {}: {error}", path.display()))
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

/// The arguments of one recorded call.
pub struct Args(Vec<Value>);

impl Args {
    /// The argument at this place. One that was left out reads as null.
    #[track_caller]
    pub fn get<T: DeserializeOwned>(&self, index: usize) -> T {
        let value = self.0.get(index).cloned().unwrap_or_default();
        serde_json::from_value(value.clone())
            .unwrap_or_else(|error| panic!("argument {index}, {}: {error}", short(&value)))
    }
}

/// What a rule gave: its result as JSON, or the message of its error.
pub type Answer = Result<Value, String>;

pub fn gives(result: impl Serialize) -> Answer {
    Ok(serde_json::to_value(result).expect("a result is JSON"))
}

pub fn tries<T: Serialize, E: std::fmt::Display>(result: Result<T, E>) -> Answer {
    result.map_err(|error| error.to_string()).and_then(gives)
}

/// Holds this language to `desktop/contract/rules/<name>.json`. `run` gets the
/// name of the TypeScript function, its arguments and the time on the clock, in
/// milliseconds, when the case sets one. Every case that went wrong is named.
#[track_caller]
pub fn hold(name: &str, run: impl Fn(&str, &Args, Option<i64>) -> Answer) {
    let file = contract(&format!("rules/{name}.json"));
    let cases = list(&file["cases"]);
    assert!(!cases.is_empty(), "{name} has no cases");
    let problem = |item: &Value| {
        let found = run(text(&item["call"]), &Args(list(&expand(&item["args"])).to_vec()), item["now"].as_i64());
        let is_right = match (&found, item.get("result"), item.get("error")) {
            (Ok(found), Some(expected), None) => is_close(found, expected),
            (Err(found), None, Some(expected)) => found == expected,
            _ => false,
        };
        let expected = item.get("result").or(item.get("error")).unwrap_or(&Value::Null);
        (!is_right).then(|| format!("{}{} gave {found:?}, not {expected}", text(&item["call"]), short(&item["args"])))
    };
    let problems: Vec<_> = cases.iter().filter_map(problem).collect();
    assert!(problems.is_empty(), "{} of {} cases went wrong:\n{}", problems.len(), cases.len(), problems.join("\n"));
}

/// Whole answers must be equal. Only the last digits of a fraction may differ,
/// because the two languages calculate powers and logarithms with other code.
fn is_close(found: &Value, expected: &Value) -> bool {
    match (found, expected) {
        (Value::Object(found), Value::Object(expected)) => {
            found.len() == expected.len()
                && expected.iter().all(|(name, item)| found.get(name).is_some_and(|found| is_close(found, item)))
        }
        (Value::Array(found), Value::Array(expected)) => {
            found.len() == expected.len()
                && found.iter().zip(expected).all(|(found, expected)| is_close(found, expected))
        }
        (Value::Number(found), Value::Number(expected)) => {
            let (Some(found), Some(expected)) = (found.as_f64(), expected.as_f64()) else { return false };
            found == expected || (found - expected).abs() <= 1e-12 * expected.abs().max(1.0)
        }
        _ => found == expected,
    }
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
