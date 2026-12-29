//! What the page may ask of the learner's store. The store itself runs in the
//! host process; every request is checked here before it leaves.

use std::borrow::Cow;

use serde_json::{Map, Value, value::RawValue};

use crate::{
    credentials::PROVIDER_KEYS_STORE,
    failure::{Result, told},
    json,
    requests::{method, name, only, params},
};

/// The page's sentence for every failure of the store itself.
pub const FAILED: &str = "P2P request could not be completed.";
pub const REPLAYED: &str = "RPC id has already been used.";

const MAX_METHOD: usize = 64;
const MAX_STORE_NAME: usize = 128;
const MAX_KEY: usize = 512;
const MAX_INDEX_NAME: usize = 128;
const MAX_MUTATIONS: usize = 100;

const METHODS: [&str; 11] = [
    "get",
    "set",
    "delete",
    "keys",
    "getAllFromIndex",
    "clear",
    "has",
    "batch",
    "stats",
    "quota",
    "requestPersistence",
];

/// A request that passed every check, ready for the host.
#[derive(Debug, PartialEq, Eq)]
pub struct StoreCall<'a> {
    /// The operation's name in the host, without `store.`.
    pub operation: &'static str,
    /// Its parameters as JSON, exactly as the page wrote them.
    pub params: Cow<'a, str>,
}

/// The part of the checks that comes before the request's id counts as used.
pub struct Checked<'a> {
    method: &'static str,
    fields: Map<String, Value>,
    raw: Option<&'a RawValue>,
}

impl<'a> Checked<'a> {
    pub fn new(id: &str, raw_method: &RawValue, raw: Option<&'a RawValue>) -> Result<Self> {
        let method = method(raw_method);
        let wanted = name(Some(&method), "RPC method", MAX_METHOD)?;
        let method =
            METHODS.into_iter().find(|known| *known == wanted).ok_or_else(|| told("RPC method is not supported."))?;
        let fields = raw.map_or("null", RawValue::get);
        let whole = format!(r#"{{"id":{},"method":"{method}","params":{fields}}}"#, json::quoted(id));
        if raw.is_some() && !fields.starts_with('{') {
            return Err(told("RPC params are invalid."));
        }
        json::check_bounds(&whole)?;
        Ok(Self { method, fields: params(raw)?, raw })
    }

    pub fn call(self) -> Result<StoreCall<'a>> {
        let fields = &self.fields;
        match self.method {
            "get" | "has" | "delete" => {
                only(fields, &["storeName", "key"])?;
                store_name(fields)?;
                name(fields.get("key"), "RPC key", MAX_KEY)?;
            }
            "set" => {
                only(fields, &["storeName", "key", "value"])?;
                store_name(fields)?;
                name(fields.get("key"), "RPC key", MAX_KEY)?;
                fields.get("value").ok_or_else(|| told("RPC value is required."))?;
            }
            "keys" => {
                only(fields, &["storeName", "prefix"])?;
                store_name(fields)?;
                if !matches!(fields.get("prefix"), None | Some(Value::Null)) {
                    name(fields.get("prefix"), "RPC prefix", MAX_KEY)?;
                }
            }
            "getAllFromIndex" => {
                only(fields, &["storeName", "indexName", "direction"])?;
                let direction = match fields.get("direction") {
                    None => "asc",
                    Some(Value::String(direction)) if direction == "asc" || direction == "desc" => direction,
                    Some(_) => return Err(told("RPC direction is invalid.")),
                };
                let store = store_name(fields)?;
                let index = name(fields.get("indexName"), "RPC indexName", MAX_INDEX_NAME)?;
                let params = serde_json::json!({ "storeName": store, "indexName": index, "direction": direction });
                return Ok(StoreCall { operation: "getAllFromIndex", params: params.to_string().into() });
            }
            "clear" => {
                only(fields, &["storeName"])?;
                store_name(fields)?;
            }
            "batch" => {
                only(fields, &["mutations"])?;
                check_mutations(fields.get("mutations"))?;
            }
            _ => only(fields, &[])?,
        }
        Ok(StoreCall { operation: self.method, params: self.raw.map_or("{}", RawValue::get).into() })
    }
}

/// The store is shared between the learner's devices. A provider key may never enter it.
fn replicated(store: &str) -> Result<&str> {
    if store == PROVIDER_KEYS_STORE {
        return Err(told("Provider credentials require secure credential storage."));
    }
    Ok(store)
}

fn store_name(fields: &Map<String, Value>) -> Result<&str> {
    replicated(name(fields.get("storeName"), "RPC storeName", MAX_STORE_NAME)?)
}

fn check_mutations(mutations: Option<&Value>) -> Result<()> {
    let Some(Value::Array(mutations)) = mutations else { return Err(told("RPC mutations are invalid.")) };
    if mutations.len() > MAX_MUTATIONS {
        return Err(told("RPC mutations are invalid."));
    }
    for (index, mutation) in mutations.iter().enumerate() {
        let Value::Object(fields) = mutation else {
            return Err(told(format!("RPC mutation {index} is invalid.")));
        };
        match fields.get("type").and_then(Value::as_str) {
            Some("put") => {
                only(fields, &["type", "store", "key", "value"])?;
                fields.get("value").ok_or_else(|| told(format!("RPC mutation {index} needs a value.")))?;
            }
            Some("del") => only(fields, &["type", "store", "key"])?,
            _ => return Err(told(format!("RPC mutation {index} has an invalid type."))),
        }
        replicated(name(fields.get("store"), "RPC store", MAX_STORE_NAME)?)?;
        name(fields.get("key"), "RPC key", MAX_KEY)?;
    }
    Ok(())
}
