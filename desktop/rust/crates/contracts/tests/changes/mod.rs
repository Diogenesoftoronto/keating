//! Changes to a valid record. `desktop/test/support/lessons.ts` says what a change is.

use keating_cases::Args;
use serde_json::Value;

pub fn changed(whole: &Value, change: &[Value]) -> Value {
    let mut copy = whole.clone();
    let path = format!("/{}", change[0].as_str().unwrap().replace('.', "/"));
    if let [count, _] = &change[1..] {
        let items = copy.pointer_mut(&path).unwrap().as_array_mut().unwrap();
        for index in items.len()..count.as_u64().unwrap() as usize {
            let mut item = items.last().unwrap().clone();
            for name in ["id", "planId"] {
                if let Some(name) = item.get_mut(name) {
                    *name = format!("n{index}").into();
                }
            }
            items.push(item);
        }
        return copy;
    }
    let (parent, last) = path.rsplit_once('/').unwrap();
    match (copy.pointer_mut(parent).unwrap(), &change[1..]) {
        (Value::Object(fields), [value]) => drop(fields.insert(last.to_owned(), value.clone())),
        (Value::Object(fields), _) => drop(fields.shift_remove(last)),
        (Value::Array(items), [value]) => items[last.parse::<usize>().unwrap()] = value.clone(),
        (Value::Array(items), _) => drop(items.remove(last.parse().unwrap())),
        _ => panic!("there is no {path}"),
    }
    copy
}

/// The numbers of the changes that leave the first argument valid.
pub fn accepted(args: &Args, is_valid: impl Fn(Value) -> bool) -> Vec<usize> {
    let (whole, changes) = (args.get::<Value>(0), args.get::<Vec<Vec<Value>>>(1));
    let numbers = changes.iter().enumerate().filter(|(_, change)| is_valid(changed(&whole, change)));
    numbers.map(|(number, _)| number).collect()
}
