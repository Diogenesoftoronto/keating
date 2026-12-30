//! Reads records that strangers wrote: every field is known and within its
//! limits, or there is no record at all. The checks are those of
//! `packages/learner-contracts/src/validation.ts`; limits count UTF-16 units.

use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    hash::Hash,
};

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::{number::MAX_SAFE, openui::segments, text, time};

pub(crate) struct Fields<'a> {
    fields: &'a Map<String, Value>,
    found: Cell<usize>,
}

/// Reads a record whose fields are all asked for, each of them once.
pub(crate) fn record<'a, T>(value: &'a Value, read: impl FnOnce(&Fields<'a>) -> Option<T>) -> Option<T> {
    Fields::of(value.as_object()?).closed(read)
}

/// Reads a record that may have other fields too.
pub(crate) fn open<'a, T>(value: &'a Value, read: impl FnOnce(&Fields<'a>) -> Option<T>) -> Option<T> {
    read(&Fields::of(value.as_object()?))
}

impl<'a> Fields<'a> {
    pub fn of(fields: &'a Map<String, Value>) -> Self {
        Self { fields, found: Cell::new(0) }
    }

    /// Reads all of them, each of them once.
    pub fn closed<T>(self, read: impl FnOnce(&Self) -> Option<T>) -> Option<T> {
        let record = read(&self)?;
        (self.found.get() == self.fields.len()).then_some(record)
    }

    /// The field as it is, or nothing when it is missing.
    pub fn raw(&self, name: &str) -> Option<&'a Value> {
        let value = self.fields.get(name)?;
        self.found.set(self.found.get() + 1);
        Some(value)
    }

    pub fn get<T>(&self, name: &str, read: impl FnOnce(&'a Value) -> Option<T>) -> Option<T> {
        read(self.raw(name)?)
    }

    /// A field that may be missing. `null` is not missing.
    pub fn maybe<T>(&self, name: &str, read: impl FnOnce(&'a Value) -> Option<T>) -> Option<Option<T>> {
        match self.raw(name) {
            Some(value) => read(value).map(Some),
            None => Some(None),
        }
    }

    /// A field with one possible value.
    pub fn is(&self, name: &str, value: &str) -> Option<()> {
        self.get(name, |found| (found == value).then_some(()))
    }
}

/// A text that is not blank.
pub(crate) fn text(limit: usize) -> impl Fn(&Value) -> Option<String> {
    move |value| any_text(limit)(value).filter(|text| !text::is_blank(text))
}

pub(crate) fn any_text(limit: usize) -> impl Fn(&Value) -> Option<String> {
    move |value| value.as_str().filter(|text| text::length(text) <= limit).map(ToOwned::to_owned)
}

/// A text that is not blank, without the space around it.
pub(crate) fn trimmed(limit: usize) -> impl Fn(&Value) -> Option<String> {
    move |value| text(limit)(value).map(|text| text::trim(&text).to_owned())
}

/// The name of a document, an activity or a part of it.
pub(crate) fn id(value: &Value) -> Option<String> {
    value.as_str().filter(|id| segments::is_id(id)).map(ToOwned::to_owned)
}

pub(crate) fn flag(value: &Value) -> Option<bool> {
    value.as_bool()
}

pub(crate) fn number(value: &Value) -> Option<f64> {
    value.as_f64()
}

/// A number from zero up to `limit`.
pub(crate) fn amount(limit: f64) -> impl Fn(&Value) -> Option<f64> {
    move |value| number(value).filter(|number| (0.0..=limit).contains(number))
}

/// A whole number that JavaScript holds exactly.
pub(crate) fn whole(value: &Value) -> Option<u64> {
    number(value).filter(|number| number.fract() == 0.0 && (0.0..=MAX_SAFE as f64).contains(number)).map(|n| n as u64)
}

pub(crate) fn within(least: u64, most: u64) -> impl Fn(&Value) -> Option<u64> {
    move |value| whole(value).filter(|number| (least..=most).contains(number))
}

/// A moment as the shared data writes it.
pub(crate) fn moment(value: &Value) -> Option<String> {
    value.as_str().filter(|moment| time::parse(moment).is_some()).map(ToOwned::to_owned)
}

/// One of the names that a type lists.
pub(crate) fn one_of<T: DeserializeOwned>(value: &Value) -> Option<T> {
    value.is_string().then(|| T::deserialize(value).ok())?
}

pub(crate) fn list<T>(limit: usize, read: impl Fn(&Value) -> Option<T>) -> impl Fn(&Value) -> Option<Vec<T>> {
    move |value| value.as_array().filter(|items| items.len() <= limit)?.iter().map(&read).collect()
}

/// A list that is not empty.
pub(crate) fn some<T>(limit: usize, read: impl Fn(&Value) -> Option<T>) -> impl Fn(&Value) -> Option<Vec<T>> {
    let list = list(limit, read);
    move |value| list(value).filter(|items| !items.is_empty())
}

/// A record that has the same under every name.
pub(crate) fn by_name<T>(read: impl Fn(&Value) -> Option<T>) -> impl Fn(&Value) -> Option<HashMap<String, T>> {
    move |value| value.as_object()?.iter().map(|(name, value)| Some((name.clone(), read(value)?))).collect()
}

/// Whether no item is there twice.
pub(crate) fn are_distinct<T: Hash + Eq>(items: impl IntoIterator<Item = T>) -> bool {
    let mut seen = HashSet::new();
    items.into_iter().all(|item| seen.insert(item))
}
