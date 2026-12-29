//! What the store and the credential requests of the page have in common.

use std::collections::{HashSet, VecDeque};

use serde_json::{Map, Value, value::RawValue};

use crate::{
    failure::{Result, told},
    json::{units, whole_letters},
};

const REMEMBERED: usize = 1_024;

/// Request ids are good for one use. Only the last ones are remembered, so a
/// page cannot make the shell keep more and more.
pub struct RequestIds {
    limit: usize,
    known: HashSet<String>,
    order: VecDeque<String>,
}

impl RequestIds {
    pub fn new(limit: usize) -> Self {
        Self { limit, known: HashSet::new(), order: VecDeque::new() }
    }

    /// False when the id was used before.
    pub fn claim(&mut self, id: &str) -> bool {
        if !self.known.insert(id.to_owned()) {
            return false;
        }
        self.order.push_back(id.to_owned());
        if self.order.len() > self.limit
            && let Some(oldest) = self.order.pop_front()
        {
            self.known.remove(&oldest);
        }
        true
    }
}

impl Default for RequestIds {
    fn default() -> Self {
        Self::new(REMEMBERED)
    }
}

/// A name with at least one letter and at most `limit` UTF-16 units.
pub(crate) fn name<'a>(value: Option<&'a Value>, label: &str, limit: usize) -> Result<&'a str> {
    match value {
        Some(Value::String(name)) if !name.is_empty() && units(name) <= limit => Ok(name),
        _ => Err(told(format!("{label} is invalid."))),
    }
}

pub(crate) fn method(raw: &RawValue) -> Value {
    serde_json::from_str(&whole_letters(raw.get())).unwrap_or(Value::Null)
}

/// The fields of a request. The page may leave them out, but not send something else.
pub(crate) fn params(raw: Option<&RawValue>) -> Result<Map<String, Value>> {
    let Some(raw) = raw else { return Ok(Map::new()) };
    match serde_json::from_str(&whole_letters(raw.get())) {
        Ok(Value::Object(fields)) => Ok(fields),
        _ => Err(told("RPC params are invalid.")),
    }
}

pub(crate) fn only(fields: &Map<String, Value>, allowed: &[&str]) -> Result<()> {
    if fields.keys().all(|name| allowed.contains(&name.as_str())) {
        Ok(())
    } else {
        Err(told("RPC params contain an unsupported field."))
    }
}
