//! Keating's lesson engine. A learner asks, a model answers piece by piece,
//! tools run, and the lesson can go on tomorrow.
//!
//! It knows no window: it takes and gives plain data, so that every part can be
//! tested without one. What a model is told and what it answers follows Pi, the
//! library behind the web app, and is held to exchanges recorded from it.

pub mod answer;
pub mod ask;
mod hash;
pub mod history;
mod json;
pub mod provider;
mod size;
mod sse;
