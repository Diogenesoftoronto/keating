//! Keating's lesson engine. A learner asks, a model answers piece by piece,
//! tools run, and the lesson can go on tomorrow.
//!
//! It knows no window: it takes and gives plain data, so that every part can be
//! tested without one. What a model is told and what it answers follows Pi, the
//! library behind the web app, and is held to exchanges recorded from it.

pub mod answer;
pub mod answers;
mod arguments;
pub mod ask;
pub mod clock;
pub mod conversation;
#[cfg(feature = "fake")]
pub mod fake;
mod frames;
mod hash;
pub mod history;
mod json;
pub mod models;
mod names;
pub mod network;
pub mod notorganic;
pub mod offline;
pub mod plans;
mod profile;
pub mod prompt;
pub mod provider;
pub mod records;
pub mod search;
mod size;
mod sse;
pub mod titles;
pub mod tool;
pub mod tools;
pub mod trouble;
