//! The arguments that a model gives a tool. Small mistakes in the kind of a
//! value are mended (`"3"` for a number), and what is still wrong is told to
//! the model, so that it can try again. The same rules and words as in Pi.

use keating_contracts::{json, text::trim};
use serde_json::{Map, Value};

use crate::ask::ToolText;

/// Gives the arguments in the form of the tool's schema, or what is wrong with them.
pub fn check(tool: &ToolText, arguments: &Value) -> Result<Value, String> {
    let schema = &tool.parameters;
    let mut mended = arguments.clone();
    drop_nulls(&mut mended, schema);
    mend(&mut mended, schema);
    let mut problems = Vec::new();
    find_problems(&mended, schema, "", &mut problems);
    if problems.is_empty() {
        return Ok(mended);
    }
    let problems: Vec<_> = problems.iter().map(|(path, problem)| format!("  - {}: {problem}", named(path))).collect();
    let received = serde_json::to_string_pretty(arguments).unwrap_or_default();
    let problems = problems.join("\n");
    Err(format!("Validation failed for tool \"{}\":\n{problems}\n\nReceived arguments:\n{received}", tool.name))
}

fn named(path: &str) -> &str {
    if path.is_empty() { "root" } else { path }
}

fn fits(value: &Value, schema: &Value) -> bool {
    let mut problems = Vec::new();
    find_problems(value, schema, "", &mut problems);
    problems.is_empty()
}

fn list<'a>(schema: &'a Value, field: &str) -> &'a [Value] {
    schema[field].as_array().map_or(&[], Vec::as_slice)
}

fn properties(schema: &Value) -> impl Iterator<Item = (&String, &Value)> {
    schema["properties"].as_object().into_iter().flatten()
}

fn is_required(schema: &Value, name: &str) -> bool {
    list(schema, "required").iter().any(|required| required == name)
}

/// Models write null for what they leave out.
fn drop_nulls(value: &mut Value, schema: &Value) {
    match value {
        Value::Array(items) if schema["items"].is_object() => {
            items.iter_mut().for_each(|item| drop_nulls(item, &schema["items"]));
        }
        Value::Object(fields) => {
            for (name, property) in properties(schema) {
                match fields.get_mut(name) {
                    Some(Value::Null) if !is_required(schema, name) && !fits(&Value::Null, property) => {
                        fields.shift_remove(name);
                    }
                    Some(field) => drop_nulls(field, property),
                    None => {}
                }
            }
        }
        _ => {}
    }
}

fn kinds(schema: &Value) -> Vec<&str> {
    match &schema["type"] {
        Value::String(kind) => vec![kind],
        Value::Array(kinds) => kinds.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

fn is_whole(number: &Value) -> bool {
    number.as_f64().is_some_and(|number| number.fract() == 0.0)
}

fn is(value: &Value, kind: &str) -> bool {
    match kind {
        "number" => value.is_number(),
        "integer" => is_whole(value),
        "boolean" => value.is_boolean(),
        "string" => value.is_string(),
        "null" => value.is_null(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        _ => false,
    }
}

/// The same value as another kind, where that is beyond doubt.
fn as_kind(value: &Value, kind: &str) -> Option<Value> {
    let number = |text: &str| trim(text).parse::<f64>().ok().filter(|number| number.is_finite());
    Some(match (kind, value) {
        ("number" | "integer", Value::Null) => 0.into(),
        ("number" | "integer", Value::Bool(value)) => u8::from(*value).into(),
        ("number", Value::String(text)) => json::number(number(text)?),
        ("integer", Value::String(text)) => json::number(number(text).filter(|number| number.fract() == 0.0)?),
        ("boolean", Value::Null) => false.into(),
        ("boolean", Value::String(text)) if text == "true" || text == "false" => (text == "true").into(),
        ("boolean", Value::Number(number)) if [Some(0.0), Some(1.0)].contains(&number.as_f64()) => {
            (number.as_f64() == Some(1.0)).into()
        }
        ("string", Value::Null) => "".into(),
        ("string", Value::Number(_) | Value::Bool(_)) => json::text(value).into(),
        ("null", Value::Bool(false)) => Value::Null,
        ("null", Value::String(text)) if text.is_empty() => Value::Null,
        ("null", Value::Number(number)) if number.as_f64() == Some(0.0) => Value::Null,
        _ => return None,
    })
}

fn mend(value: &mut Value, schema: &Value) {
    for schema in list(schema, "allOf") {
        mend(value, schema);
    }
    for union in ["anyOf", "oneOf"] {
        let schemas = list(schema, union);
        if schemas.iter().any(|schema| fits(value, schema)) {
            continue;
        }
        let mended = |schema: &Value| {
            let mut candidate = value.clone();
            mend(&mut candidate, schema);
            fits(&candidate, schema).then_some(candidate)
        };
        if let Some(mended) = schemas.iter().find_map(mended) {
            *value = mended;
        }
    }
    let kinds = kinds(schema);
    let is_one_of_several = kinds.len() > 1 && kinds.iter().any(|kind| is(value, kind));
    if !is_one_of_several && let Some(mended) = kinds.iter().find_map(|kind| as_kind(value, kind)) {
        *value = mended;
    }
    match value {
        Value::Object(fields) if kinds.contains(&"object") => {
            for (name, property) in properties(schema) {
                if let Some(field) = fields.get_mut(name) {
                    mend(field, property);
                }
            }
            let others = &schema["additionalProperties"];
            if others.is_object() {
                let known = |name: &str| schema["properties"].get(name).is_some();
                fields.iter_mut().filter(|(name, _)| !known(name)).for_each(|(_, field)| mend(field, others));
            }
        }
        Value::Array(items) if kinds.contains(&"array") && schema["items"].is_object() => {
            items.iter_mut().for_each(|item| mend(item, &schema["items"]));
        }
        _ => {}
    }
}

/// Collects where a value does not fit, and why.
fn find_problems(value: &Value, schema: &Value, path: &str, problems: &mut Vec<(String, String)>) {
    let mut add = |problem: String| problems.push((path.to_owned(), problem));
    let kinds = kinds(schema);
    if !kinds.is_empty() && !kinds.iter().any(|kind| is(value, kind)) {
        let either = if kinds.len() == 1 { "" } else { "either " };
        return add(format!("must be {either}{}", kinds.join(" or ")));
    }
    if schema.get("const").is_some_and(|constant| constant != value) {
        add("must be equal to constant".to_owned());
    }
    if schema["enum"].is_array() && !list(schema, "enum").contains(value) {
        add("must be equal to one of the allowed values".to_owned());
    }
    let limit = |name: &str| schema[name].as_f64();
    let shown = |limit: f64| json::text(&json::number(limit));
    if let Some(number) = value.as_f64() {
        if let Some(least) = limit("minimum").filter(|least| number < *least) {
            add(format!("must be >= {}", shown(least)));
        }
        if let Some(most) = limit("maximum").filter(|most| number > *most) {
            add(format!("must be <= {}", shown(most)));
        }
    }
    let count = value.as_str().map(|text| (text.chars().count(), "Length", "characters"));
    let count = count.or_else(|| value.as_array().map(|items| (items.len(), "Items", "items")));
    if let Some((count, name, unit)) = count {
        if let Some(least) = limit(&format!("min{name}")).filter(|least| (count as f64) < *least) {
            add(format!("must not have fewer than {} {unit}", shown(least)));
        }
        if let Some(most) = limit(&format!("max{name}")).filter(|most| count as f64 > *most) {
            add(format!("must not have more than {} {unit}", shown(most)));
        }
    }
    let inside = |name: &str| if path.is_empty() { name.to_owned() } else { format!("{path}.{name}") };
    match value {
        Value::Array(items) if schema["items"].is_object() => {
            for (index, item) in items.iter().enumerate() {
                find_problems(item, &schema["items"], &inside(&index.to_string()), problems);
            }
        }
        Value::Object(fields) => find_in_object(fields, schema, path, inside, problems),
        _ => {}
    }
    for schema in list(schema, "allOf") {
        find_problems(value, schema, path, problems);
    }
    let any = list(schema, "anyOf");
    if !any.is_empty() && !any.iter().any(|schema| fits(value, schema)) {
        any.iter().for_each(|schema| find_problems(value, schema, path, problems));
        problems.push((path.to_owned(), "must match a schema in anyOf".to_owned()));
    }
    let one = list(schema, "oneOf");
    if !one.is_empty() && one.iter().filter(|schema| fits(value, schema)).count() != 1 {
        problems.push((path.to_owned(), "must match exactly one schema in oneOf".to_owned()));
    }
}

fn find_in_object(
    fields: &Map<String, Value>,
    schema: &Value,
    path: &str,
    inside: impl Fn(&str) -> String,
    problems: &mut Vec<(String, String)>,
) {
    let missing = list(schema, "required").iter().filter_map(Value::as_str).filter(|name| !fields.contains_key(*name));
    let missing: Vec<_> = missing.collect();
    if let Some(first) = missing.first() {
        problems.push((inside(first), format!("must have required properties {}", missing.join(", "))));
    }
    for (name, property) in properties(schema) {
        if let Some(field) = fields.get(name) {
            find_problems(field, property, &inside(name), problems);
        }
    }
    let others = &schema["additionalProperties"];
    let is_welcome = |(name, field): (&String, &Value)| {
        schema["properties"].get(name).is_some() || (*others != false && (!others.is_object() || fits(field, others)))
    };
    if !fields.iter().all(is_welcome) {
        problems.push((path.to_owned(), "must not have additional properties".to_owned()));
    }
}

#[cfg(test)]
mod tests {
    use keating_cases::{hold, tries};
    use serde_json::json;

    use super::*;

    #[test]
    fn mends_and_refuses_what_pi_mends_and_refuses() {
        hold("tool-arguments", |call, args, _| match call {
            "validateToolArguments" => {
                let tool: Value = args.get(0);
                let tool = ToolText {
                    name: tool["name"].as_str().unwrap_or_default().to_owned(),
                    description: String::new(),
                    parameters: tool["parameters"].clone(),
                };
                tries(check(&tool, &args.get::<Value>(1)["arguments"]))
            }
            _ => panic!("{call} is not written in Rust"),
        });
    }

    #[test]
    fn survives_nesting_without_end() {
        let tool = ToolText {
            name: "t".to_owned(),
            description: String::new(),
            parameters: json!({ "type": "object", "properties": { "a": { "type": "array", "items": {} } } }),
        };
        let deep = (0..100).fold(json!(1), |inner, _| json!([inner]));
        assert!(check(&tool, &json!({ "a": deep })).is_ok());
    }
}
